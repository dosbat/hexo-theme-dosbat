默认安装的 Nginx 与 Linux 内核参数面向通用低负载桌面/小型站点设计（如默认 `worker_connections 512`、系统 `somaxconn 128`、本地临时端口仅 2.8 万），直接上高并发生产会在几千 QPS 下频繁出现 **SYN 队列溢出丢包、Too many open files、TIME_WAIT 端口耗尽与 CPU 软中断打满单核**。本章直接给出一套面向 **16C / 32G 生产边缘网关** 的完整 `nginx.conf` 模板、Systemd 与 Linux 内核 `sysctl.conf` 对齐基线，以及 `wrk`/`k6` 压测验证方法。

---

## 一、16C / 32G 高并发生产 `nginx.conf` 完整基线模板

```nginx
# /etc/nginx/nginx.conf — 16C / 32G 生产边缘网关基线（Nginx 1.26+）
user  nginx;
worker_processes         auto;        # 自动匹配 16 个逻辑核
worker_cpu_affinity      auto;        # 自动 1:1 绑核，最大化 CPU L1/L2 Cache 命中率
worker_rlimit_nofile     1048576;     # 单 Worker 最大打开 FD，与 systemd LimitNOFILE 对齐
worker_shutdown_timeout  30s;         # reload 平滑排空存量长连接超时上限
pcre_jit                 on;          # 开启正则 JIT 编译，提升 location/map 正则吞吐 30%+

pid        /run/nginx.pid;
error_log  /var/log/nginx/error.log warn;

events {
    use                 epoll;
    worker_connections  65535;        # 16 × 65535 ≈ 理论百万连接槽位（反代约 50 万并发）
    multi_accept        on;
    accept_mutex        off;
}

http {
    include       /etc/nginx/mime.types;
    default_type  application/octet-stream;
    server_tokens off;                # 隐藏 Nginx 版本号
    charset       utf-8;

    # 1. 零拷贝与 TCP 传输协同优化
    sendfile            on;
    sendfile_max_chunk  512k;
    tcp_nopush          on;
    tcp_nodelay         on;

    # 2. 客户端连接保活与超时防慢攻（Slowloris）
    keepalive_timeout      65s;
    keepalive_requests     10000;     # 单条客户端长连接支持复用 1 万次（HTTP/2 下极大省握手）
    client_header_timeout  10s;
    client_body_timeout    15s;
    send_timeout           15s;
    reset_timedout_connection on;     # 超时连接直接发 RST 强制释放内存，不等漫长 FIN_WAIT

    # 3. 请求头与请求体缓冲（防大 Cookie/JWT 触发 400 或频繁落盘临时文件）
    client_max_body_size         20m;
    client_body_buffer_size      128k;
    client_header_buffer_size    4k;
    large_client_header_buffers  4 16k;

    # 4. 代理响应缓冲（减少慢客户端拖住后端应用线程）
    proxy_buffering              on;
    proxy_buffer_size            16k;     # 存上游响应头（防大 Set-Cookie 报 502 upstream sent too big header）
    proxy_buffers                16 32k;  # 单连接 512KB 响应体内存缓冲
    proxy_busy_buffers_size      64k;
    proxy_temp_file_write_size   64k;

    # 5. 静态文件句柄元数据缓存与哈希表扩容
    open_file_cache              max=100000 inactive=60s;
    open_file_cache_valid        30s;
    open_file_cache_min_uses     2;
    open_file_cache_errors       on;
    types_hash_max_size          2048;
    server_names_hash_bucket_size 128;    # 防止多域名/长域名启动报 could not build server_names_hash

    # 6. 压缩基线
    gzip              on;
    gzip_static       on;
    gzip_vary         on;
    gzip_proxied      any;
    gzip_comp_level   5;
    gzip_min_length   1024;
    gzip_buffers      16 8k;
    gzip_types        text/plain text/css text/xml application/json application/javascript
                      application/xml+rss image/svg+xml font/woff2;

    # 7. 结构化 JSON 日志（异步 128KB 缓冲落盘）
    log_format json_access escape=json
        '{"ts":"$time_iso8601","req_id":"$request_id","ip":"$remote_addr",'
        '"host":"$host","method":"$request_method","uri":"$uri","status":$status,'
        '"bytes":$body_bytes_sent,"rt":$request_time,"up_addr":"$upstream_addr",'
        '"up_status":"$upstream_status","up_ct":"$upstream_connect_time",'
        '"up_ht":"$upstream_header_time","up_rt":"$upstream_response_time"}';
    access_log /var/log/nginx/access.log json_access buffer=128k flush=5s;

    include /etc/nginx/conf.d/*.conf;
}
```

---

## 二、Systemd `LimitNOFILE` 对齐（90% 运维漏掉的关键一步）

很多人在 `nginx.conf` 配了 `worker_rlimit_nofile 1048576;` 且改了 `/etc/security/limits.conf`，但线上照样报 `Too many open files`。原因是 **Systemd 托管的服务完全忽略 `/etc/security/limits.conf`**！必须通过 systemd drop-in 显式放开：

```bash
mkdir -p /etc/systemd/system/nginx.service.d
cat <<'EOF' > /etc/systemd/system/nginx.service.d/limits.conf
[Service]
LimitNOFILE=1048576
LimitNPROC=65535
EOF

systemctl daemon-reload
systemctl restart nginx

# 必须核验实际运行中 Worker 进程的内核硬/软限制是否已生效
grep 'Max open files' /proc/$(pgrep -f 'nginx: worker' | head -n 1)/limits
```

---

## 三、Linux 内核 TCP/IP 网络栈调优（`/etc/sysctl.d/99-nginx.conf`）

Nginx 的监听队列（`listen ... backlog=32768`）受内核 `somaxconn` 截断；高并发反代建连受本地端口段与 `TIME_WAIT` 回收速率制约。生产内核基线如下：

```ini
# /etc/sysctl.d/99-nginx.conf — 执行 sysctl --system 立即生效

# 1. 全连接队列与半连接 SYN 队列（彻底消除高并发突发建连丢包）
net.core.somaxconn = 65535
net.core.netdev_max_backlog = 65535
net.ipv4.tcp_max_syn_backlog = 65535
net.ipv4.tcp_syncookies = 1                # 抵御 SYN Flood 半连接耗尽

# 2. 临时端口范围与 TIME_WAIT 治理（防止反代报 Cannot assign requested address）
net.ipv4.ip_local_port_range = 10240 65535 # 将可用出站临时端口从 2.8 万翻倍至 5.5 万
net.ipv4.tcp_tw_reuse = 1                  # 允许作为客户端（Nginx→上游）安全复用 TIME_WAIT 端口
net.ipv4.tcp_max_tw_buckets = 262144       # 注意：Linux 4.12+ 已移除 tcp_tw_recycle，绝对不要再配！
net.ipv4.tcp_fin_timeout = 15              # 加速释放 FIN_WAIT_2 孤儿连接

# 3. 文件句柄全局上限
fs.file-max = 2097152

# 4. 拥塞控制算法 BBR + FQ 队列调度（公网弱网吞吐提升 30%~200%，显著降低长尾延迟）
net.core.default_qdisc = fq
net.ipv4.tcp_congestion_control = bbr

# 5. Socket 读写缓冲区自适应调优（兼顾高带宽大吞吐与单连接低内存占用）
net.core.rmem_max = 16777216
net.core.wmem_max = 16777216
net.ipv4.tcp_rmem = 4096 87380 16777216
net.ipv4.tcp_wmem = 4096 65536 16777216
net.ipv4.tcp_slow_start_after_idle = 0     # 关闭空闲后拥塞窗口回落慢启动，大幅加速 Keepalive 长连接复用首包！
```

> **特别提醒**：
> 1. `listen 443 ssl reuseport backlog=32768;` 必须在 `nginx.conf` 同步提高 `backlog`（Nginx 在 Linux 上默认仅 `511`！），否则即便 `net.core.somaxconn = 65535`，全连接队列依然被 Nginx 自己卡死在 511！
> 2. 永远不要设置早已废弃的 `net.ipv4.tcp_tw_recycle = 1`，在 NAT 网络下会直接导致大量手机/办公网用户丢包失联。

---

## 四、`wrk` / `k6` 生产级梯度基准压测与拐点观测

调优必须用数据闭环验证，切忌“盲改参数”。压测时应从独立施压机发起，并同步观测 Nginx 的 CPU 软中断（`%si`）、全连接队列溢出计数与 P99 延迟：

```bash
# 1. 使用 wrk 进行 8 线程、400 并发连接、持续 60 秒的 Keepalive 延迟分布压测
wrk -t8 -c400 -d60s --latency https://api.example.com/api/v1/health

# 2. 压测期间在 Nginx 宿主机实时监测：是否出现全连接队列溢出（ListenOverflows/ListenDrops 必须为 0！）
watch -n 1 "netstat -s | grep -iE 'listen|overflow|retrans|time wait'"

# 3. 检查网卡队列与各 CPU 核心软中断（%soft）是否均衡，避免单核 100% 成为瓶颈
mpstat -P ALL 1 5
```

### 压测健康判据基线

| 观测维度 | 健康标准 | 异常信号与排查方向 |
| :--- | :--- | :--- |
| `ListenOverflows` / `ListenDrops` | **严格为 0**（无增量） | `listen ... backlog` 或 `somaxconn` 过小，或 Worker 阻塞无法及时 `accept()` |
| `mpstat` 各核 `%usr` / `%soft` | 16 核分布基本均匀 | 若仅 CPU0 `%soft` 打满，需开启网卡多队列 **RSS/RPS** 与 `listen ... reuseport` |
| TCP 状态分布（`ss -s`） | `TIME_WAIT < 5000` | 若反代场景 `TIME_WAIT` 破万，立即核查上游 `keepalive` 与 `proxy_http_version 1.1` |
| P99 延迟 vs 平均延迟 | `P99 / Avg < 3~5x` | 出现阶梯状 1s/3s 长尾毛刺，优先排查上游建连 SYN 丢包或同步刷日志磁盘 I/O |
