Nginx 不仅是顶级七层 HTTP 反向代理，自 1.9.0 起内置的 **`ngx_stream_core_module`** 让它同样能胜任**高性能四层 TCP/UDP 负载均衡器**。由于工作在传输层，不需要解析 HTTP 报文，极适合代理 **MySQL / PostgreSQL / Redis / RabbitMQ / MQTT / UDP DNS**，并支持通过 **`ssl_preread` 在单个 443 端口上零解密按 SNI 分流多协议**，以及借助 **Proxy Protocol v1/v2** 解决四层代理丢失客户端真实 IP 的经典难题。

---

## 一、`stream {}` 四层模块与 `http {}` 的核心差异

`stream {}` 与 `http {}` 平级，必须直接定义在 `nginx.conf` 顶层（不能写在 `http {}` 里面！）。在 CentOS/Ubuntu 官方包中若为动态模块，需先在文件顶部加载 `load_module modules/ngx_stream_module.so;`。

| 维度 | `http {}` 七层代理 | `stream {}` 四层代理 |
| :--- | :--- | :--- |
| 工作层级 | 应用层（L7，完整解析 HTTP/1.1/2/3） | 传输层（L4，纯 TCP/UDP 字节流转发） |
| 协议支持 | HTTP / HTTPS / WebSocket / gRPC | 任意 TCP/UDP 协议（MySQL/Redis/SSH/DNS/TLS 透传） |
| TLS 处理 | 必须卸载 TLS（持有证书与私钥） | 可选：支持**纯透传（零解密）**，也支持在入口终止 TLS |
| 客户端真实 IP | 通过 `X-Forwarded-For` / `X-Real-IP` HTTP 头透传 | 无 HTTP 头，必须靠 **Proxy Protocol** 或 **Transparent Proxy (`proxy_bind transparent`)** 透传 |
| 日志与变量 | `$uri`、`$status`、`$http_host` | `$protocol`、`$status`（200/502/503）、`$bytes_sent`、`$session_time`、`$ssl_preread_server_name` |

---

## 二、TCP 数据库（MySQL / Redis / PostgreSQL）与 UDP（DNS）四层代理实战

```nginx
# nginx.conf 顶层（与 http {} 平级）
stream {
    # 四层结构化访问日志（便于定位数据库慢连、断连与流量突增）
    log_format stream_json escape=json
        '{"ts":"$time_iso8601","client":"$remote_addr:$remote_port",'
        '"proto":"$protocol","status":"$status","upstream":"$upstream_addr",'
        '"bytes_in":$bytes_received,"bytes_out":$bytes_sent,'
        '"session_time":$session_time,"connect_time":"$upstream_connect_time"}';

    access_log /var/log/nginx/stream-access.log stream_json buffer=64k flush=5s;

    # 1. MySQL 只读从库负载均衡（least_conn 避免慢查拖死单台从库）
    upstream mysql_ro_pool {
        zone mysql_ro 64k;
        least_conn;
        server 10.0.10.21:3306 weight=5 max_fails=2 fail_timeout=10s;
        server 10.0.10.22:3306 weight=5 max_fails=2 fail_timeout=10s;
    }

    server {
        listen 3306;
        proxy_pass mysql_ro_pool;
        proxy_connect_timeout 3s;
        proxy_timeout         10m;   # 必须大于应用连接池的 maxIdleTime，防止 Nginx 误杀空闲数据库连接！
        proxy_socket_keepalive on;   # 开启内核 TCP Keepalive，及时清理僵死半开连接
    }

    # 2. Redis / PostgreSQL TCP 代理（支持按来源 IP 限流与访问控制）
    upstream pg_pool {
        zone pg_zone 64k;
        hash $remote_addr consistent;
        server 10.0.10.31:5432 max_fails=3 fail_timeout=15s;
        server 10.0.10.32:5432 max_fails=3 fail_timeout=15s;
    }

    server {
        listen 5432;
        allow 10.0.0.0/8;            # 四层严格白名单隔离，禁止公网裸奔数据库端口
        deny  all;
        proxy_pass pg_pool;
        proxy_connect_timeout 3s;
        proxy_timeout         30m;
    }

    # 3. UDP DNS 负载均衡（关键：proxy_responses 必须精准匹配预期回包数！）
    upstream dns_servers {
        server 10.0.53.11:53 max_fails=2 fail_timeout=5s;
        server 10.0.53.12:53 max_fails=2 fail_timeout=5s;
    }

    server {
        listen 53 udp reuseport;
        proxy_pass dns_servers;
        proxy_timeout   3s;
        proxy_responses 1;           # DNS 一问一答固定 1 个回包；收到后立即释放 UDP 会话槽位，防止内存/端口打满！
    }
}
```

> **UDP 代理必踩大坑**：代理单向日志协议（如 Syslog / StatsD，服务端**不会回包**）时，必须设置 `proxy_responses 0;`！否则 Nginx 会一直傻等 `proxy_timeout` 才释放每个 UDP 数据报会话，高并发下几秒内就会把 `worker_connections` 与临时端口彻底耗尽。

---

## 三、`ssl_preread` 单 443 端口零解密多协议 SNI 分流

在云安全组或企业防火墙只开放 **单一 443 端口**，或需要将不同域名的 TLS 流量直接**端到端加密透传**给各自后端集群（如内部 K8s Ingress、Git over TLS、VPN/Zero-Trust 网关、以及本机常规 Web HTTPS）时，`ngx_stream_ssl_preread_module` 无需配置任何私钥、不解密任何密文，直接嗅探 TLS ClientHello 报文中的 **SNI（`$ssl_preread_server_name`）** 和 **ALPN（`$ssl_preread_alpn_protocol`）** 完成四层精准路由！

```nginx
stream {
    # 根据 TLS ClientHello 中的 SNI 域名动态映射目标上游
    map $ssl_preread_server_name $sni_upstream {
        api.example.com         local_https_web;     # 转发给本机 http 块处理常规七层业务
        git.example.com         gitlab_tls_backend;  # 端到端 TLS 透传给 GitLab（Nginx 无需私钥）
        k8s.internal.example.com k8s_apiserver;      # 透传给 K8s API Server（保留 mTLS 双向认证！）
        default                 local_https_web;
    }

    upstream local_https_web    { server 127.0.0.1:8443; }
    upstream gitlab_tls_backend { server 10.0.20.11:443; }
    upstream k8s_apiserver      { server 10.0.30.10:6443; }

    server {
        listen 443 reuseport;
        listen [::]:443 reuseport;
        ssl_preread on;              # 开启 ClientHello SNI/ALPN 嗅探（不解密！）
        proxy_pass  $sni_upstream;
        proxy_protocol on;           # 向支持 Proxy Protocol 的下游（如本机 8443）透传真实客户端 IP
    }
}
```

> **核心价值**：对于要求客户端证书双向认证（**mTLS**）的服务（如 Kubernetes API Server、金融专线网关），在七层终止 TLS 会破坏端到端证书校验链；使用 `stream + ssl_preread` 纯透传既共享了 443 端口，又完美保留了原汁原味的端到端 mTLS 信任链。

---

## 四、Proxy Protocol v1/v2 端到端透传真实客户端 IP

当流量经由四层负载均衡（如 AWS NLB / HAProxy / Nginx `stream`）转发给后端七层 Nginx 时，后端看到的 TCP 源 IP 全都变成了前置四层代理的内网 IP，导致限流、审计日志与地理位置统计全部失效。

**Proxy Protocol**（由 HAProxy 定义，v2 为高性能二进制头）会在每个新建立的 TCP 连接最前面注入一小段包含原始客户端 `源 IP:端口` 的元数据头，且发送方与接收方**必须成对开启**（一端开一端不开会直接导致 TLS 握手或 HTTP 解析失败报错！）。

```nginx
# ========== 接收端（后端七层 Nginx，监听 8443 接收前置 stream/NLB 流量）==========
http {
    # 1. 仅信任前置四层代理网段，防止恶意客户端伪造 Proxy Protocol 头
    set_real_ip_from 127.0.0.1;
    set_real_ip_from 10.0.0.0/8;
    real_ip_header   proxy_protocol;   # 从 Proxy Protocol 提取真实源 IP 并覆写 $remote_addr

    server {
        listen 127.0.0.1:8443 ssl proxy_protocol;  # 必须显式声明 proxy_protocol 标志！
        http2 on;
        server_name api.example.com;

        ssl_certificate     /etc/nginx/certs/api.example.com/fullchain-ecdsa.pem;
        ssl_certificate_key /etc/nginx/certs/api.example.com/privkey-ecdsa.pem;

        location / {
            proxy_pass http://app_backend;
            proxy_set_header X-Real-IP       $proxy_protocol_addr;  # 此时 $remote_addr 也已等于真实 IP
            proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        }
    }
}
```

### 四层模块与 SNI/Proxy Protocol 校验命令

```bash
# 1. 确认当前 Nginx 已编译内置或加载了 stream 与 ssl_preread 模块
nginx -V 2>&1 | tr ' ' '\n' | grep -E 'stream|realip'

# 2. 使用 openssl s_client 指定不同 SNI 测试单 443 端口无解密分流是否命中对应后端证书
openssl s_client -connect <NGINX_IP>:443 -servername k8s.internal.example.com </dev/null 2>/dev/null | openssl x509 -noout -subject -issuer

# 3. 使用 curl --haproxy-protocol 本地模拟 Proxy Protocol 流量直连验证 8443 端口
curl -k --haproxy-protocol -sI https://127.0.0.1:8443/healthz
```
