![Nginx TLS 1.3、HTTP/2 与 HTTP/3 QUIC 握手对比](/manual-assets/diagrams/nginx-tls-quic.svg)

HTTPS 已不再是安全加分项，而是全站标配与 HTTP/2、HTTP/3 (QUIC) 的前置基础。一套生产级 TLS 配置需要同时拿捏 **A+ 安全基线（禁用弱协议/弱套件、开启 HSTS 与 OCSP Stapling）**、**握手性能（TLS 1.3 1-RTT、Session 复用、ECDSA+RSA 双证书）** 以及 **零中断证书自动化续期**。

---

## 一、TLS 1.2 / 1.3 安全基线配置（Mozilla Intermediate 标准）

现代浏览器与移动端均已完整支持 TLS 1.3，**必须彻底关闭 SSLv3、TLS 1.0 和 TLS 1.1**，并剔除 CBC、RC4、3DES、RSA 非前向保密（无 ECDHE）套件。以下基线在 SSL Labs 测试中可直接获得 **A+** 评级：

```nginx
server {
    listen 443 ssl;
    listen [::]:443 ssl;
    http2 on;                          # Nginx 1.25.1+ 推荐独立指令；1.24 使用 listen 443 ssl http2;
    server_name api.example.com;

    # 1. 双证书部署（ECDSA 性能高 2~3 倍，RSA 兜底极老客户端；Nginx 1.11+ 原生支持）
    ssl_certificate      /etc/nginx/certs/api.example.com/fullchain-ecdsa.pem;
    ssl_certificate_key  /etc/nginx/certs/api.example.com/privkey-ecdsa.pem;
    ssl_certificate      /etc/nginx/certs/api.example.com/fullchain-rsa.pem;
    ssl_certificate_key  /etc/nginx/certs/api.example.com/privkey-rsa.pem;

    # 2. 协议与前向保密加密套件（TLS 1.3 套件由 OpenSSL 1.1.1+ 自动协商 AEAD 强套件）
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_ciphers ECDHE-ECDSA-AES128-GCM-SHA256:ECDHE-RSA-AES128-GCM-SHA256:ECDHE-ECDSA-AES256-GCM-SHA384:ECDHE-RSA-AES256-GCM-SHA384:ECDHE-ECDSA-CHACHA20-POLY1305:ECDHE-RSA-CHACHA20-POLY1305;
    ssl_prefer_server_ciphers off;     # 允许客户端优先挑选硬件加速套件（如无 AES-NI 的手机优先 ChaCha20）
    ssl_ecdh_curve X25519:prime256v1:secp384r1;

    # 3. 会话复用（跨 Worker 共享，显著削减重复 TLS 完整握手 CPU 开销）
    ssl_session_cache   shared:SSL:50m; # 1MB 约存 4000 个会话，50MB 可承载 20 万活跃会话
    ssl_session_timeout 1d;
    ssl_session_tickets off;            # 关闭静态默认 Ticket Key 防破坏 PFS（如需开启，必须多机同步每小时轮换 ssl_session_ticket_key）

    # 4. OCSP Stapling：由 Nginx 主动缓存 CA 证书吊销证明并随握手下发，省去客户端查询 CA 的 100~300ms 耗时
    ssl_stapling        on;
    ssl_stapling_verify on;
    ssl_trusted_certificate /etc/nginx/certs/api.example.com/chain.pem;
    resolver 223.5.5.5 1.1.1.1 valid=300s;
    resolver_timeout 5s;

    # 5. HSTS 强制浏览器后续全走 HTTPS（确认全站含子域名均已启用 HTTPS 再加 includeSubDomains）
    add_header Strict-Transport-Security "max-age=63072000; includeSubDomains" always;

    # 6. TLS Record 分片优化：降低首包等待时间（默认 16k，弱网下调为 4k 可加快 TTFB）
    ssl_buffer_size 4k;
}

# 80 端口统一 301 强制跳转 HTTPS（同时保留 ACME HTTP-01 验证路径）
server {
    listen 80;
    listen [::]:80;
    server_name api.example.com;

    location ^~ /.well-known/acme-challenge/ {
        root /var/www/certbot;
    }
    location / {
        return 301 https://$host$request_uri;
    }
}
```

> **多机集群 `ssl_session_tickets` 隐藏大坑**：若集群前面是四层负载均衡（LVS/NLB），且每台 Nginx 各自开启了默认的 `ssl_session_tickets on` 却没有同步 `ssl_session_ticket_key`，每台机器随机生成不同的密钥，会导致客户端复用 Ticket 落到另一台 Nginx 时解密失败并退回完整握手！因此多节点要么统一关闭 `ssl_session_tickets off;`，要么通过自动化任务定时向所有节点同步轮转同一个 Ticket Key 文件。

---

## 二、TLS 1.3 0-RTT（Early Data）收益与防重放攻击

TLS 1.3 允许曾经建过连接的客户端在首个握手中直接携带业务数据（0-RTT），大幅降低移动端弱网延迟。但 **0-RTT 数据不具备天然抗重放保护**——中间人截获首包并重复发送，会导致非幂等接口被二次执行！

### 安全开启 0-RTT 的铁律

Nginx 开启 `ssl_early_data on;` 时，**必须将 `$ssl_early_data` 透传给后端**，并仅放行幂等 `GET/HEAD` 请求，对带有 Early Data 的写请求返回 `425 Too Early` 要求客户端完成握手后重发：

```nginx
ssl_early_data on;

location /api/ {
    # 拦截 0-RTT 携带的非幂等写请求，返回 RFC 8470 标准 425 状态码
    if ($ssl_early_data = "1") {
        set $early_write "${request_method}";
    }
    if ($early_write ~* "^(POST|PUT|DELETE|PATCH)$") {
        return 425;
    }

    proxy_pass http://app_backend;
    proxy_set_header Early-Data $ssl_early_data;
}
```

---

## 三、HTTP/2 与 HTTP/3（QUIC）双栈生产部署

Nginx **1.25.0+** 正式将 `HTTP/3 (QUIC)` 并入主线（1.26 LTS 已稳定支持，需底层依赖 OpenSSL 3.2+ 或 BoringSSL/quictls）。HTTP/3 基于 UDP + 内置 TLS 1.3，彻底消除了 TCP 队头阻塞（HOL Blocking），并支持移动网络 Wi-Fi/5G 无缝切换（Connection Migration）。

| 协议特性 | HTTP/1.1 | HTTP/2 | HTTP/3 (QUIC) |
| :--- | :--- | :--- | :--- |
| 传输层协议 | TCP | TCP | **UDP** |
| 建连 + TLS 握手耗时 | 3 RTT (TCP 1 + TLS1.2 2) | 2 RTT (TCP 1 + TLS1.3 1) | **1 RTT**（复用 **0 RTT**） |
| 多路复用与队头阻塞 | 仅靠 6 条并发连接，应用层队头阻塞 | 单连接多路复用，但仍有 **TCP 丢包队头阻塞** | **流级独立丢包恢复，彻底消除队头阻塞** |
| 弱网/切网体验 | 差（切 IP 必断连） | 较差（2% 丢包即剧烈退化） | **极佳**（Connection ID 保持会话不中断） |

```nginx
server {
    # TCP 443：承接 HTTP/1.1 与 HTTP/2
    listen 443 ssl;
    listen [::]:443 ssl;
    http2 on;

    # UDP 443：承接 HTTP/3 QUIC（同一端口 reuseport 仅需在 default_server 声明一次）
    listen 443 quic reuseport;
    listen [::]:443 quic reuseport;

    server_name api.example.com;
    ssl_protocols TLSv1.3;            # QUIC 强制要求 TLS 1.3（若兼容老客户端保留 TLSv1.2 TLSv1.3）

    # QUIC 性能与安全参数
    quic_retry on;                    # 启用地址校验 Token，防御 UDP 放大反射攻击
    quic_gso   on;                    # 开启 Linux 内核 UDP GSO 批量发包，降低大流量下 CPU 占用
    ssl_early_data on;

    # 关键：通过 Alt-Svc 响应头通告浏览器下次升级至 HTTP/3（缓存 24 小时）
    add_header Alt-Svc 'h3=":443"; ma=86400' always;
    add_header X-Protocol $server_protocol always;
}
```

> **防火墙切记放行 UDP 443**：上线 HTTP/3 前，必须在云安全组、SLB 监听器及宿主机 `iptables/nftables` 放行 **UDP 443** 入站与出站。若运营商或企业防火墙拦截了 UDP 443，现代浏览器会自动在数百毫秒内回退到 TCP HTTP/2（Happy Eyeballs），不影响可用性。

---

## 四、acme.sh / Certbot 零中断证书自动续期

Let's Encrypt 免费证书有效期仅 90 天（未来还将缩短），手工续期是线上证书过期 P0 事故的首要元凶。推荐使用 **DNS-01 校验（支持泛域名 `*.example.com` 且无需暴露 80 端口）** + 自动部署平滑 `reload`：

```bash
# 1. 使用 acme.sh 配合 DNS API（以阿里云/Cloudflare 为例）签发 ECDSA 泛域名证书
export CF_Token="your_scoped_dns_edit_token"
acme.sh --issue --dns dns_cf -d example.com -d '*.example.com' --keylength ec-256 --server letsencrypt

# 2. 安装证书到 Nginx 规范目录，并绑定续期成功后的无损重载钩子（自动写入 crontab 每日检测）
mkdir -p /etc/nginx/certs/example.com
acme.sh --install-cert -d example.com --ecc \
  --fullchain-file /etc/nginx/certs/example.com/fullchain-ecdsa.pem \
  --key-file       /etc/nginx/certs/example.com/privkey-ecdsa.pem \
  --reloadcmd      "nginx -t && systemctl reload nginx"
```

### TLS、OCSP 与 HTTP/3 线上核验命令

```bash
# 1. 检查证书有效期、协议版本、套件与 OCSP Stapling 是否生效
openssl s_client -connect api.example.com:443 -servername api.example.com -tls1_3 -status </dev/null 2>/dev/null \
  | grep -E "Protocol|Cipher|OCSP Response Status|Not After"

# 2. 验证 HTTP/3 (QUIC) 连通性（需支持 http3 的 curl 8.x+）与 Alt-Svc 头
curl -sI --http3-only https://api.example.com/ | head -n 10
curl -sI https://api.example.com/ | grep -iE 'alt-svc|strict-transport-security'
```
