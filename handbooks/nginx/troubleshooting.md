线上突发全站 502、偶发 504 超时、大量 499 断流或 Nginx 日志狂刷 `Too many open files` 时，最忌讳病急乱投医地盲目重启（重启不仅抹除现场，遇到连接耗尽或上游故障几秒后还会再次复发）。本手册按 **“看状态码与 `error.log` 精确报错 → 定位瓶颈层 → 止血与根治”** 的值班 SOP 编写，覆盖生产 95% 以上的高频故障。

---

## 一、生产高频状态码与报错急救速查矩阵

| 状态码 / 典型报错 | 第一责任层 | 最常见 Top 3 根因 | 一键核查切入点 |
| :--- | :--- | :--- | :--- |
| **502 Bad Gateway** | Nginx ↔ 上游之间 | ① 上游进程挂/端口错（`Connection refused`）② 上游响应头超限（`upstream sent too big header`）③ Docker/K8s 上游 IP 变更 DNS 缓存失效 | 查 `error.log` 具体报错文案 + `$upstream_addr` |
| **504 Gateway Timeout** | 上游处理过慢 | ① 后端慢 SQL/死锁超过 `proxy_read_timeout` ② 建连丢包超 `proxy_connect_timeout` ③ 上游队列满卡死 | 对比日志 `$upstream_connect_time` 与 `$upstream_header_time` |
| **499 Client Closed** | 客户端侧（或前置网关） | ① 后端耗时 > 前端/APP/SLB 自身超时阈值，调用方主动断连 ② 用户关闭页面或弱网切换 | 看 499 请求的 `$request_time`（常呈现精准的 `5.000s`/`10.000s` 整数倍） |
| **413 Content Too Large** | Nginx 请求体校验 | 上传文件/JSON 超过 `client_max_body_size`（默认仅 **1MB**！） | 检查 `http`/`server`/`location` 及前置 SLB/Ingress 限额 |
| **403 Forbidden** | 静态权限 / 访问控制 | ① 目录缺少 `index` 文件且关闭 `autoindex` ② Nginx 运行用户对上级目录缺 `x` 执行权限 ③ **CentOS/RHEL SELinux 拦截** | `namei -l /path/to/file` + `ausearch -m avc -ts recent` |
| **`Too many open files`** | OS / Systemd FD 上限 | `worker_rlimit_nofile` 或 systemd `LimitNOFILE` 未放开（默认仅 1024） | `grep 'Max open files' /proc/<worker_pid>/limits` |
| **`Cannot assign requested address`** | 本机临时端口耗尽 | 未开启上游 HTTP/1.1 Keepalive，海量短连接产生数万 `TIME_WAIT` 占满 `ip_local_port_range` | `ss -ant \| awk '{s[$1]++} END{for(k in s) print k,s[k]}'` |

---

## 二、502 Bad Gateway 四大细分场景逐一拆解

查看 `/var/log/nginx/error.log` 中 `502` 对应的原始日志，不同文案对应完全不同的根因与解法：

### 场景 1：`connect() failed (111: Connection refused) while connecting to upstream`
- **根因**：上游进程已崩溃 OOM、正在重启、或监听在了 `127.0.0.1` 而非内网 IP / `0.0.0.0`。
- **排查**：在 Nginx 机器执行 `curl -v http://<upstream_ip>:<port>/healthz`；在后端机器检查 `ss -lntp | grep <port>` 与 `dmesg -T | grep -i oom`。

### 场景 2：`upstream sent too big header while reading response header from upstream`
- **根因**：后端返回了超大响应头（典型如微服务塞入巨型 JWT Cookie、Spring Security 重定向携带多组 `Set-Cookie` 或调试 Header），超过 Nginx 默认的 `proxy_buffer_size`（Linux x86_64 默认仅 **4KB**！）。
- **根治**：调大代理响应头缓冲区并 `reload`（注意：`proxy_buffer_size` 必须放开，调 `client_header_buffer_size` 无效！）：

```nginx
proxy_buffer_size       16k;     # 专门容纳上游响应第一部分（状态行+所有 Response Header）
proxy_buffers           16 32k;
proxy_busy_buffers_size 64k;
```

### 场景 3：`upstream prematurely closed connection while reading response header`
- **根因**：高频“幽灵 502”两大元凶：
  1. **Keepalive 超时倒挂**：Nginx 的 `upstream keepalive_timeout` 大于后端服务空闲关闭时间，恰好在后端发 FIN 瞬间复用该连接。**解法**：Nginx `keepalive_timeout` 调小至比后端少 10~15 秒。
  2. **后端处理过程中进程崩溃或主动断连**（如 PHP-FPM `max_execution_time` 杀进程、Java 线程池溢出、Gunicorn worker timeout）。

### 场景 4：`no live upstreams while connecting to upstream`
- **根因**：`upstream` 中所有节点在 `fail_timeout` 内均触及 `max_fails` 被临时熔断，或容器环境下上游 IP 变更而 Nginx 未配动态 `resolver`。

---

## 三、504 超时与 499 断连全链路定位 SOP

### 1. 精准拆解 504 发生在哪一跳

不要一看到 504 就盲目把 `proxy_read_timeout` 改成 300 秒（那会让慢接口瞬间占满所有 Worker 连接导致全站雪崩！）。先用 `jq` 查 JSON 日志：

```bash
# 提取最近 20 条 504 请求，观察 up_ct（建连耗时）与 up_ht（等首字节耗时）
grep '"status":504' /var/log/nginx/access.log | tail -n 20 | jq '{ts, req_id, uri, up_addr, rt, up_ct, up_ht, up_rt}'
```

- 若 `up_ct` 接近 `proxy_connect_timeout`（如 `3.001`）且 `up_ht` 为 `"-"`：说明 **TCP 建连卡死**（检查安全组、后端 `somaxconn` 全连接队列溢出、路由黑洞）。
- 若 `up_ct` 仅 `0.002` 但 `up_ht` 精确等于 `proxy_read_timeout`（如 `30.001`）：100% 是**后端应用自身卡死**，直接拿着 `req_id`（`X-Request-ID`）去查后端慢 SQL、死锁或外部下游超时。

### 2. 499（Client Closed Request）正确定责

Nginx 专属状态码 `499` 意味着 **Nginx 正在等后端返回期间，客户端已经先挂断了 TCP 连接**。
- 如果 `$request_time` 普遍集中在 `5.00x`、`10.00x` 秒：说明**前端/APP 或前置网关设置了 5s/10s 超时，而后端超过了这个时间**——本质仍是**后端慢**，不是客户端异常！
- 如果 `$request_time` 极短（如 `0.05s`）且零星出现：通常只是用户快速跳转页面取消了 AJAX 请求，属正常现象无需恐慌。

---

## 四、403 权限 / SELinux、FD 打满与端口耗尽处置

### 1. 403 Forbidden（文件明明存在且是 `chmod 644` 却依然 403！）

```bash
# 1. 逐级检查从根目录 / 到目标文件的每一层权限（Nginx 用户必须对所有父目录拥有 x 执行权限！）
namei -l /data/www/app/index.html

# 2. RHEL / Rocky / CentOS 极其隐蔽的坑：SELinux 阻止 httpd_t 进程读非标准目录或发起出站代理连接
getenforce
# 允许 Nginx 读取自定义静态目录（永久生效）
semanage fcontext -a -t httpd_sys_content_t "/data/www(/.*)?" && restorecon -Rv /data/www
# 允许 Nginx 反向代理访问上游网络端口（解决 SELinux 导致的 502 Permission denied！）
setsebool -P httpd_can_network_connect 1
```

### 2. `Cannot assign requested address` 临时端口耗尽紧急止血

```bash
# 1. 立即确认 TIME_WAIT 与临时端口范围
ss -ant | awk '{s[$1]++} END {for (k in s) print k, s[k]}' | sort -k2 -rn
sysctl net.ipv4.ip_local_port_range net.ipv4.tcp_tw_reuse

# 2. 应急止血（无需重启 Nginx，秒级缓解端口枯竭）
sysctl -w net.ipv4.ip_local_port_range="10240 65535"
sysctl -w net.ipv4.tcp_tw_reuse=1

# 3. 根治方案：为对应 upstream 配置 keepalive 128 + proxy_http_version 1.1 + proxy_set_header Connection "";
```

---

## 五、疑难网络抖动终极武器：`$upstream_addr` + `tcpdump` 联合抓包

当日志显示偶发 `Connection reset by peer` 或诡异丢包、研发与运维各执一词时，直接按 `$upstream_addr` 锁定的故障后端 IP 抓包，用 Wireshark 还原 TCP 挥手/RST 铁证：

```bash
# 1. 锁定频繁报错的上游 IP:Port（例如 10.0.1.12:8080），抓取完整报文（-s 0 不截断）并保存 pcap
tcpdump -i any -nn -s 0 'host 10.0.1.12 and port 8080' -w /tmp/ngx_502_capture.pcap

# 2. 仅快速实时捕捉异常 RST / FIN 重置包，瞬间看清是谁先发出的 RST（Nginx 还是上游后端？）
tcpdump -i any -nn 'host 10.0.1.12 and port 8080 and (tcp[tcpflags] & (tcp-rst|tcp-fin) != 0)'

# 3. 仅针对单个测试客户端 IP 开启 Nginx 内存级 debug 日志（绝不全局开 debug，防打爆磁盘与 CPU！）
# events {
#     debug_connection 203.0.113.88;
# }
```
