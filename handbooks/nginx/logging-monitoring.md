没有结构化日志与分层指标的 Nginx 就是一个黑盒——线上出现“接口偶发变慢”或“502 暴涨”时，研发和运维往往陷入“到底是用户网络慢、Nginx 卡了、还是后端响应慢”的扯皮。建立 **JSON 结构化日志（精准拆解四段耗时）+ 异步落盘与 `USR1` 无损切割 + Prometheus 分级告警基线**，能让任何线上抖动在 60 秒内定责到具体环节。

---

## 一、生产级 JSON 结构化日志与上游耗时拆解

抛弃难以正则解析的默认 `combined` 文本格式，生产强制使用 `escape=json` 输出结构化 JSON（Nginx 1.11.8+ 原生支持自动转义引号与特殊字符，避免 Logstash/Vector/Loki 解析报错）：

```nginx
http {
    log_format json_access escape=json
        '{'
            '"ts":"$time_iso8601",'
            '"req_id":"$request_id",'
            '"client_ip":"$remote_addr",'
            '"xff":"$http_x_forwarded_for",'
            '"host":"$host",'
            '"method":"$request_method",'
            '"uri":"$uri",'
            '"args":"$args",'
            '"proto":"$server_protocol",'
            '"status":$status,'
            '"bytes_sent":$body_bytes_sent,'
            '"req_time":$request_time,'
            '"up_addr":"$upstream_addr",'
            '"up_status":"$upstream_status",'
            '"up_conn_time":"$upstream_connect_time",'
            '"up_hdr_time":"$upstream_header_time",'
            '"up_resp_time":"$upstream_response_time",'
            '"cache":"$upstream_cache_status",'
            '"ssl_proto":"$ssl_protocol",'
            '"ua":"$http_user_agent",'
            '"referer":"$http_referer"'
        '}';

    # 关键性能调优：异步内存缓冲写入，彻底避免高 QPS 下每条请求一次 write() 磁盘 I/O 阻塞 Worker
    access_log /var/log/nginx/access.log json_access buffer=128k flush=5s;
    error_log  /var/log/nginx/error.log  warn;

    # 仅对正常 2xx/3xx 可选采样或对高频健康检查关闭日志，防止 /healthz 撑爆磁盘与日志配额
    map $uri $loggable {
        /healthz     0;
        /nginx_status 0;
        default      1;
    }
}
```

### 一张表看懂耗时拆解定位责任方（SRE 黄金公式）

| 指标对比特征 | 精准定责结论 | 典型根因 |
| :--- | :--- | :--- |
| **`$request_time` 很大，`$upstream_response_time` 很小** | **客户端网络慢**（非后端问题！） | 移动端弱网上传大图/慢速接收大响应体、客户端断流 |
| **`$upstream_connect_time` 很大（如 `1.002` / `3.001`）** | **TCP 建连阶段卡顿** | 后端 `somaxconn` 满导致 SYN 丢包重传（1s/3s 阶梯）、未开上游 Keepalive |
| **`$upstream_header_time` 很大，`$upstream_response_time - $upstream_header_time` 很小** | **后端业务计算/查库慢** | 慢 SQL、锁等待、外部 RPC 超时、JVM Full GC |
| **`$upstream_header_time` 小，但 `$upstream_response_time` 很大** | **后端吐 Body 慢 / 流式输出** | 后端大列表未分页流式输出、SSE/大文件传输或内网带宽拥塞 |
| **`$upstream_addr` 出现逗号分隔多值**（如 `"10.0.1.11:8080, 10.0.1.12:8080"`） | **触发了 `proxy_next_upstream` 重试** | 首选节点 502/超时被切到了备节点（注意此时各 `up_*_time` 也是逗号分隔多值，所以日志模板中必须用双引号包裹为字符串！） |

---

## 二、`logrotate` + `USR1` 信号无损切割日志

严禁直接 `rm -f access.log` 或 `cp` 后截断而不通知 Nginx！Linux 文件删除后只要 Worker 仍持有打开的 FD，磁盘空间不会释放（经典“磁盘 100% 但 `du` 找不到大文件”事故）。必须通过 `logrotate` 配合 `kill -USR1`（或 `nginx -s reopen`）让所有 Worker 无损切换到新日志文件：

```ini
# /etc/logrotate.d/nginx
/var/log/nginx/*.log {
    daily
    rotate 14
    maxsize 2G
    missingok
    notifempty
    compress
    delaycompress
    dateext
    dateformat -%Y%m%d-%H
    create 0640 nginx adm
    sharedscripts
    postrotate
        [ -s /run/nginx.pid ] && kill -USR1 "$(cat /run/nginx.pid)"
    endscript
}
```

> **为什么需要 `delaycompress`？** 通知 Worker `USR1` 切换文件描述符的过程存在几毫秒异步窗口，若立即 gzip 压缩刚重命名的旧日志，极可能截断最后几条正在刷盘的日志；`delaycompress` 延迟到下一个周期再压缩，彻底保证零丢日志。

---

## 三、Prometheus 监控搭建：`stub_status` vs VTS 模块

### 1. 轻量标准方案：`ngx_http_stub_status_module` + `nginx-prometheus-exporter`

几乎所有 Nginx 发行版均内置 `stub_status`，配合官方 `nginx-prometheus-exporter` 暴露标准 Prometheus 指标：

```nginx
# 仅监听回环地址 127.0.0.1，严禁暴露到公网！
server {
    listen 127.0.0.1:9113;
    server_name localhost;
    access_log off;

    location = /stub_status {
        stub_status;
    }
}
```

输出 7 个核心状态数解析：
- `Active connections`：当前活跃总连接数（含 Reading + Writing + Waiting）
- `accepts / handled / requests`：累计接收连接数 / 成功处理连接数 / 总请求数。**核心健康指标：`accepts - handled > 0` 说明出现丢连接（连接数或 FD 触顶）！**
- `Reading`：正在读取客户端请求头（突增说明遭 Slowloris 慢攻或弱网激增）
- `Writing`：正在向客户端写响应或等待上游返回（突增说明**后端变慢导致请求堆积**）
- `Waiting`：处于 Keepalive 空闲等待的连接数（正常值可很高，属于健康复用）

### 2. 细粒度增强方案：VTS（`nginx-module-vts`）或日志转指标（`mtail` / Vector）

`stub_status` 的短板是**无法按域名、Location、状态码（4xx/5xx）与上游 P95/P99 延迟分维度统计**。生产推荐二选一：
- **静态编译/动态加载 `nginx-module-vts`**：原生输出按 `server_name` 和 `upstream` 聚合的 QPS、2xx/4xx/5xx、流量字节与耗时直方图（`/status/format/prometheus`）。
- **零侵入方案（推荐容器与原生 Nginx）**：保留原生精简 Nginx，由侧车 **Vector / Fluent Bit / `prometheus-nginxlog-exporter`** 实时消费 `json_access` 日志生成按 `host/status/upstream` 切分的 Prometheus Histogram 指标。

---

## 四、面向 SRE 的 Nginx 分级告警阈值基线

| 告警级别 | 监控指标 / PromQL 含义 | 触发阈值（持续时间） | 对应风险与应急方向 |
| :--- | :--- | :--- | :--- |
| **P0 致命** | 进程存活 `nginx_up == 0` 或 端口探活失败 | 持续 30s | 节点宕机或进程崩溃，立即确认 Keepalived/SLB 摘流与重启 |
| **P0 致命** | `5xx` 错误率（`502/503/504` 占比） | `> 1%`（核心交易 `> 0.2%`）持续 1m | 上游全挂、端口耗尽或 DNS 解析失败，优先查 `$upstream_status` 与 `error.log` |
| **P1 严重** | 活跃连接数占比 `active / (workers * worker_connections)` | `> 75%` 持续 2m | 连接池逼近上限即将拒流，检查是否遭 CC 攻击或后端慢查堆积 |
| **P1 严重** | 丢连接增量 `rate(nginx_connections_accepted - nginx_connections_handled) > 0` | 任意非零持续 1m | 触及 `worker_connections` 或 `LimitNOFILE` 上限 |
| **P1 严重** | TLS 证书剩余有效期（`probe_ssl_earliest_cert_expiry - time()`） | `< 14 天`（Warning）、`< 5 天`（Critical） | ACME 自动续期任务失败，人工介入排查 DNS/Webhook 凭证 |
| **P2 警告** | 上游 P99 响应时间 `upstream_response_time` | `> 1.5s` 持续 3m | 后端服务性能退化或数据库连接池打满 |
| **P2 警告** | `429` 限流拒绝速率或 `499` 客户端主动断连率突增 | 同比飙升 `> 3 倍` 持续 3m | 突发 CC 攻击、爬虫异常或后端过慢导致前端超时断连 |

### 线上 JSON 日志实时快查一招鲜（`jq`）

```bash
# 1. 实时统计最近 5000 条请求中各状态码分布与 Top 10 慢接口（按 up_resp_time 倒序）
tail -n 5000 /var/log/nginx/access.log | jq -r '.status' | sort | uniq -c | sort -rn
tail -n 5000 /var/log/nginx/access.log | jq -r 'select(.req_time > 1.0) | [.req_time, .up_resp_time, .status, .up_addr, .uri] | @tsv' | sort -rn | head -n 10

# 2. 立即检测 stub_status 是否出现 accepts > handled 丢连接
curl -s http://127.0.0.1:9113/stub_status
```
