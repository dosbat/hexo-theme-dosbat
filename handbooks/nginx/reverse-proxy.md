![Nginx 七层反向代理 Keepalive 与四层 Stream 架构](/manual-assets/diagrams/nginx-proxy-loadbalance.svg)

在现代微服务与云原生架构中，Nginx 90% 的核心职责是七层反向代理（Reverse Proxy）。把 `proxy_pass` 写通只需 3 行配置，但要在高并发生产下避免 **路径拼接错位、客户端真实 IP 伪造、短连接打满本地临时端口（TIME_WAIT 耗尽）、以及大模型 SSE/WebSocket/gRPC 断流**，必须精准掌控以下五大核心细节。

---

## 一、`proxy_pass` 尾部斜杠 `/` 路径拼接规则表

`proxy_pass` 的目标地址**是否带有 URI 路径部分（哪怕只有一个 `/`）**，会彻底改变转发给后端的请求路径。请求 URI 假设为 `/api/v1/users?id=7`：

| `location` 写法 | `proxy_pass` 写法 | 是否含 URI 部分 | 转发给后端的实际路径 | 适用场景 |
| :--- | :--- | :---: | :--- | :--- |
| `location /api/` | `proxy_pass http://backend;` | **无** | `/api/v1/users?id=7`（完整保留原路径） | 后端服务自带 `/api/` 前缀 |
| `location /api/` | `proxy_pass http://backend/;` | **有（`/`）** | `/v1/users?id=7`（**剥离** `/api/` 前缀） | 网关统一剥离服务前缀（最常用） |
| `location /api/` | `proxy_pass http://backend/svc;` | **有（`/svc`）** | `/svcv1/users?id=7`（**缺少斜杠拼接灾难！**） | 错误示范：location 与目标尾部斜杠不对称 |
| `location /api/` | `proxy_pass http://backend/svc/;` | **有（`/svc/`）** | `/svc/v1/users?id=7`（前缀替换为 `/svc/`） | 路径重写映射 |
| `location ~ ^/api/` | `proxy_pass http://backend;` | **禁止带 URI** | 完整保留 `/api/v1/users?id=7` | 正则 `location` 下 `proxy_pass` 不能附带静态路径 |

> **铁律**：做前缀剥离或替换时，保持 `location /prefix/` 与 `proxy_pass http://upstream/target/;` **两端都带尾部 `/`**；若 `proxy_pass` 中使用了变量（如 `http://$svc_host`），Nginx 会将整个值视作完整目标 URI，必须显式拼接 `$request_uri` 或用 `rewrite ... break` 控制路径。

---

## 二、客户端真实 IP 透传与 `set_real_ip_from` 防伪造

多层代理链路（如 `Client → CDN/WAF → SLB → Nginx → App`）下，后端若直接信任客户端传来的 `X-Forwarded-For` 或 `X-Real-IP`，攻击者只需构造 `curl -H "X-Forwarded-For: 127.0.0.1"` 即可绕过限流与 IP 白名单。

### 安全透传黄金配置

1. **边缘入口 Nginx（直面公网）**：绝不信任外部传入的 `X-Real-IP`，强制用 `$remote_addr` 覆写；`X-Forwarded-For` 同样建议在最外层直接赋值为 `$remote_addr`（或依赖可信前置代理）。
2. **前置有 CDN / 云 SLB 时**：通过 `ngx_http_realip_module` **仅信任明确列出的 CDN/SLB 网段**，从右向左递归剥离可信代理 IP，把真正的公网客户端 IP 赋给 `$remote_addr`：

```nginx
http {
    # 仅信任公司 SLB 内网段与 CDN 回源 IP 段（切忌写成 0.0.0.0/0！）
    set_real_ip_from  10.0.0.0/8;
    set_real_ip_from  172.16.0.0/12;
    set_real_ip_from  192.168.0.0/16;
    real_ip_header    X-Forwarded-For;
    real_ip_recursive on;   # 从 XFF 右侧跳过所有受信任代理，提取首个非可信 IP 作为最终 $remote_addr
}

# 向下游应用透传标准化代理头（建议放入 snippets/proxy-headers.conf 供复用）
proxy_set_header Host              $http_host;
proxy_set_header X-Real-IP         $remote_addr;
proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
proxy_set_header X-Forwarded-Proto $scheme;
proxy_set_header X-Forwarded-Port  $server_port;
proxy_set_header X-Request-ID      $request_id;
```

---

## 三、上游 HTTP/1.1 Keepalive 长连接池（防 TIME_WAIT 耗尽）

**Nginx 反向代理最大的默认坑**：Nginx 默认使用 **HTTP/1.0** 连接上游，并发送 `Connection: close`。这意味着**每一个 HTTP 请求都要和后端做一次完整的 TCP 三次握手 + 四次挥手**！在 QPS 达到 2000+ 时，Nginx 节点会瞬间产生数万个 `TIME_WAIT` 连接，耗尽本地临时端口（默认仅 ~28000 个），报错 `Cannot assign requested address` 触发全站 502。

### 生产必配的上游长连接四件套

```nginx
upstream app_backend {
    server 10.0.1.11:8080 max_fails=3 fail_timeout=15s;
    server 10.0.1.12:8080 max_fails=3 fail_timeout=15s;

    keepalive 128;            # 每个 Worker 保留的空闲长连接上限（注意：总连接数 = worker_processes × 128）
    keepalive_requests 10000; # 单条上游长连接最多复用 10000 次后主动重建，防止后端内存缓慢泄漏
    keepalive_timeout 60s;    # 必须小于上游服务（如 Tomcat/Go/Gunicorn）自身的 KeepAliveTimeout，避免并发复用撞上后端主动 FIN 引发 502
}

server {
    location /api/ {
        proxy_pass http://app_backend;
        proxy_http_version 1.1;            # 必须 1：切换为 HTTP/1.1
        proxy_set_header Connection "";    # 必须 2：清空客户端可能带来的 Connection: close 头
        include snippets/proxy-headers.conf;

        # 生产级三段超时控制（严禁留默认 60s 拖垮高并发线程）
        proxy_connect_timeout 3s;          # 与上游建连超时（内网一般 <5ms，3s 足够覆盖单次 SYN 重传）
        proxy_send_timeout    15s;         # 向上游发送请求体两次写操作间隔超时
        proxy_read_timeout    30s;         # 等待上游返回响应两次读操作间隔超时
    }
}
```

> **血泪教训（TCP Half-Close 502 幽灵报错）**：如果后端 Go `http.Server` 的 `IdleTimeout` 是 `60s`，而 Nginx 的 `keepalive_timeout` 设为 `65s`，在第 60.001 秒后端发 FIN 关连接的瞬间，Nginx 恰好从池里取出该连接发 POST 请求，就会直接报 `upstream prematurely closed connection while reading response header from upstream`（502）。**黄金法则：Nginx `keepalive_timeout` 永远比上游服务空闲超时短 5~15 秒**（例如后端 75s，Nginx 设 60s）。

---

## 四、SSE / AI 大模型流式输出（关闭代理缓冲）

Nginx 默认开启 `proxy_buffering on;`（先在内存/磁盘攒满响应块再批量发给客户端），这在普通 API 能快速释放后端连接，但在 **Server-Sent Events (SSE) / LLM Token 逐字流式输出** 场景下会导致前端卡顿十几秒后整段吐出甚至超时断开。

```nginx
location /api/v1/chat/completions {
    proxy_pass http://llm_gateway;
    proxy_http_version 1.1;
    proxy_set_header Connection "";
    include snippets/proxy-headers.conf;

    proxy_buffering         off;    # 核心：关闭上游响应缓冲，收到首字节立即透传
    proxy_cache             off;    # 禁止缓存流式响应
    chunked_transfer_encoding on;   # 支持分块流式传输
    gzip                    off;    # 关闭 Gzip 压缩缓冲（防止压缩窗口攒包延迟首字输出 TTFT）
    add_header X-Accel-Buffering "no" always; # 同时通知前置多级 Nginx 禁用缓冲

    proxy_read_timeout      300s;   # 大模型深度思考/长生成场景适当放宽读超时
}
```

---

## 五、WebSocket 与 gRPC 原生代理配置

### 1. WebSocket 代理（兼容普通 HTTP 与 Upgrade 升级）

利用 `map` 动态控制 `Connection` 头，既支持 WebSocket 握手升级，又能在普通 HTTP 请求时保持上游 Keepalive：

```nginx
http {
    map $http_upgrade $connection_upgrade {
        default upgrade;
        ''      '';    # 非 Upgrade 请求清空 Connection，保留 HTTP/1.1 Keepalive
    }
}

server {
    location /ws/ {
        proxy_pass http://ws_backend;
        proxy_http_version 1.1;
        proxy_set_header Upgrade    $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        include snippets/proxy-headers.conf;

        proxy_read_timeout 3600s;  # 超过应用心跳周期（建议应用层每 30s 发 Ping/Pong，Nginx 设 120s~3600s）
        proxy_send_timeout 3600s;
    }
}
```

### 2. gRPC 原生 HTTP/2 代理（Nginx 1.13.10+）

Nginx 原生支持 `grpc_pass`（无需经由 HTTP/1.1 降级，直接保持 HTTP/2 帧多路复用、Trailer 元数据与双向流）：

```nginx
upstream grpc_order_svc {
    server 10.0.2.21:50051;
    server 10.0.2.22:50051;
    keepalive 64;
}

server {
    listen 443 ssl;
    http2 on;   # Nginx 1.25.1+ 推荐独立指令；1.24 及更早版本用 listen 443 ssl http2;
    server_name grpc.example.com;

    location /order.OrderService/ {
        grpc_pass grpc://grpc_order_svc;      # 上游也走 TLS 时改为 grpcs://
        grpc_set_header Host $http_host;
        grpc_set_header X-Real-IP $remote_addr;
        grpc_connect_timeout 3s;
        grpc_read_timeout    60s;
        grpc_send_timeout    60s;
        error_page 502 = /error502grpc;
    }

    location = /error502grpc {
        internal;
        default_type application/grpc;
        add_header grpc-status 14;   # UNAVAILABLE
        add_header grpc-message "Upstream service unavailable";
        return 204;
    }
}
```

### 验证长连接复用与代理头

```bash
# 观测 Nginx 到上游 8080 端口的 ESTABLISHED 与 TIME_WAIT 分布（开启 keepalive 后 TIME_WAIT 应接近 0）
ss -ant | awk '$5 ~ /:8080$/ {states[$1]++} END {for (s in states) print s, states[s]}'

# 验证 SSE 流式响应是否关闭缓冲并实时逐块输出（-N 关闭 curl 本地缓冲）
curl -N -sS -H "Accept: text/event-stream" https://api.example.com/api/v1/chat/completions
```
