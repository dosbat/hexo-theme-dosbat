![Nginx 漏桶限流、防 CC 与边缘缓存纵深防御架构](/manual-assets/diagrams/nginx-security-ratelimit.svg)

暴露在公网的 Nginx 是全站第一道安全闸门。面对恶意 CC 刷接口、爬虫扫库、恶意 Host 头解析劫持、目录穿越与 OWASP 注入攻击，必须构建 **“恶意 Host 阻断 → 漏桶速率限流 + 并发连接封顶 → 浏览器安全响应头加固 → WAF 规则引擎”** 四层纵深防御体系。

---

## 一、`limit_req_zone` 漏桶限流精确行为表

Nginx 内置的 `ngx_http_limit_req_module` 采用经典**漏桶算法（Leaky Bucket）**。理解 `rate`、`burst`、`nodelay` 与 `delay` 四个参数的组合行为，是避免“限流太松打挂后端”或“限流太死误杀正常首屏并发”的关键。

假设配置 `rate=10r/s`（即严格每 `100ms` 放行 1 个请求），某一瞬间同时涌入 **15 个请求**：

| 配置组合 | 瞬间到达 15 个请求的精确处理行为 | 适用业务场景 |
| :--- | :--- | :--- |
| `limit_req zone=api;`（无 `burst`） | 第 1 个立即放行，其余 **14 个全部立即拒绝（503/429）** | 极严苛接口（如短信验证码单手机号严格 1 次/分钟） |
| `limit_req zone=api burst=10;`（不带 `nodelay`） | 第 1 个立即放行；第 2~11 个进入队列，**每隔 100ms 匀速滴出 1 个**（第 11 个排队等 1 秒）；第 12~15 个立即拒绝 | 平滑削峰保护脆弱后端（但会人为拉长客户端 RT） |
| `limit_req zone=api burst=10 nodelay;` | 第 1~11 个**全部立即转发（0 排队延迟）**，同时占满 10 个桶槽位（以 10r/s 速度释放槽位）；第 12~15 个立即拒绝 | **生产 Web/API 最常用！** 既允许浏览器首屏瞬时突发，又保证长期平均速率不超标 |
| `limit_req zone=api burst=10 delay=5;` | 第 1~6 个立即无延迟转发；第 7~11 个进入漏桶按 100ms 匀速排队；第 12~15 个立即拒绝 | **两阶段精细流控**：吸收小幅突发同时平滑压制中度脉冲 |

---

## 二、真实 IP 白名单限流 + 并发连接数封顶模板

实际生产中，**绝对不能对公司内网、支付回调服务器、压测机一刀切限流**。利用 `geo` + `map` 将白名单 IP 的限流 Key 映射为空字符串 `""`——Nginx 规则规定：**限流 Key 为空时自动跳过限流检查**！

```nginx
http {
    # 1. 白名单映射：白名单内返回空字符串，非白名单返回真实客户端 IP
    geo $remote_addr $limit_whitelist {
        default         0;
        10.0.0.0/8      1;
        192.168.0.0/16  1;
    }
    map $limit_whitelist $limit_key {
        0 $binary_remote_addr;   # 使用二进制 IP（IPv4 仅 4 字节，10MB 共享内存可存约 16 万个 IP 状态）
        1 "";                    # 空值自动绕过 limit_req 与 limit_conn！
    }

    # 2. 定义分级限流共享内存区
    limit_req_zone  $limit_key zone=api_per_ip:20m   rate=20r/s;   # 普通接口单 IP 20 QPS
    limit_req_zone  $limit_key zone=login_per_ip:10m rate=5r/m;    # 登录/发短信单 IP 每分钟 5 次
    limit_req_zone  $server_name zone=api_global:10m rate=5000r/s; # 全站/域名级总闸，防分布式肉鸡 CC 打挂后端
    limit_conn_zone $limit_key zone=conn_per_ip:10m;               # 单 IP 并发连接数区

    # 3. 统一返回 RFC 标准 429 Too Many Requests（默认 503 易与后端真实宕机告警混淆！）
    limit_req_status  429;
    limit_conn_status 429;
    limit_req_log_level warn;
}

server {
    listen 443 ssl;
    server_name api.example.com;

    # 登录/发码高危接口：严控单 IP 速率 + 全局总闸
    location = /api/v1/auth/login {
        limit_req  zone=login_per_ip burst=3 nodelay;
        limit_conn conn_per_ip 5;
        proxy_pass http://auth_backend;
    }

    # 常规业务接口：允许首屏 40 突发 + 单 IP 最大 30 条并发连接
    location /api/ {
        limit_req  zone=api_per_ip burst=40 nodelay;
        limit_req  zone=api_global burst=500 nodelay;
        limit_conn conn_per_ip 30;
        proxy_pass http://app_backend;
    }

    # 大文件下载接口：严格限制单 IP 并发 2 连接防多线程工具占满带宽
    location ^~ /downloads/ {
        limit_conn conn_per_ip 2;
        limit_rate_after 10m;
        limit_rate 2m;
        root /data;
    }
}
```

---

## 三、全站安全加固基线：隐藏版本、恶意 Host 阻断与安全响应头

### 1. `default_server` 拦截恶意 Host 绑定与 IP 直接扫描

若未配置兜底 `default_server`，当黑产把未知域名解析到你的服务器 IP，或直接用 IP 扫描时，Nginx 会默认落入**第一个定义的 `server` 块**，引发恶意镜像站权重劫持、SEO 污染与证书 SNI 信息泄露。Nginx 1.19.4+ 可直接用 `ssl_reject_handshake on;` 在 TLS 握手阶段就掐断未知域名：

```nginx
# 兜底 HTTP 80：直接关闭连接（444 是 Nginx 专属非标准码，不返回任何字节直接 RST/FIN 省流量）
server {
    listen 80 default_server;
    listen [::]:80 default_server;
    server_name _;
    return 444;
}

# 兜底 HTTPS 443：在 TLS SNI 阶段直接拒绝握手，不暴露任何有效域名证书！
server {
    listen 443 ssl default_server;
    listen [::]:443 ssl default_server;
    server_name _;
    ssl_reject_handshake on;
}
```

### 2. 基础加固与浏览器安全响应头（`snippets/security-headers.conf`）

```nginx
# http 块全局加固
server_tokens off;                  # 隐藏 Response Header 与错误页中的 Nginx 版本号
client_max_body_size 20m;           # 严控上传体积上限，防大包 OOM/磁盘耗尽
client_body_timeout  15s;           # 防 Slowloris 慢速请求体攻击
client_header_timeout 10s;          # 防 Slowloris 慢速请求头攻击
send_timeout         15s;           # 防慢速读客户端长期占坑连接

# 安全响应头（统一 include 到各 server 及覆盖了 add_header 的 location）
add_header Strict-Transport-Security "max-age=63072000; includeSubDomains" always;
add_header X-Frame-Options           "SAMEORIGIN" always;                # 防点击劫持 Clickjacking
add_header X-Content-Type-Options    "nosniff" always;                   # 禁止浏览器 MIME 类型嗅探执行脚本
add_header Referrer-Policy           "strict-origin-when-cross-origin" always;
add_header Permissions-Policy        "geolocation=(), microphone=(), camera=()" always;
add_header Content-Security-Policy   "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; frame-ancestors 'self';" always;
```

### 3. 防敏感文件泄露与 `alias` 目录穿越

```nginx
# 拦截隐藏文件（.git/.env/.htaccess）但放行 .well-known（ACME 证书校验必需）
location ~ /\.(?!well-known) {
    deny all;
    access_log off;
    log_not_found off;
}

# 拦截备份文件、源码包与数据库转储误传至 Web 根目录
location ~* \.(bak|old|orig|sql|swp|tar\.gz|zip|env|ini|log)$ {
    deny all;
}

# 禁止静态上传目录执行任何脚本（即便业务被上传 webshell 也无法执行）
location ^~ /uploads/ {
    alias /data/uploads/;           # 前后均严格带 /，彻底杜绝 off-by-slash 目录穿越
    location ~* \.(php|jsp|asp|sh|py|pl)$ {
        deny all;
    }
}
```

---

## 四、WAF 纵深防御：Coraza / ModSecurity + OWASP CRS

传统 `ModSecurity v3` 已于 2024 年移交 OWASP 社区维护，现代生产环境更推荐 **Coraza WAF（Go 编写、100% 兼容 SecLang/OWASP CRS 规则，通过 `coraza-nginx` 或 Envoy 集成）** 或 OpenResty 生态的高性能 **Lua WAF（如 SafeLine 雷池 / OpenResty lua-resty-waf）**。

核心落地原则（**避免误杀正常业务**）：
1. **先旁路/观察再拦截**：上线前 7 天务必开启 `SecRuleEngine DetectionOnly`，排查富文本编辑器、GraphQL、JSON 嵌套参数触发的误报规则，按 `SecRuleRemoveById` 精细白名单调优后再切 `SecRuleEngine On`。
2. **仅防护动态入口**：静态资源（`/assets/`、图片、视频）务必跳过 WAF 规则扫描，可将 WAF CPU 消耗降低 70% 以上。

### 限流与安全头验证命令

```bash
# 1. 瞬时并发 60 次请求压测 api_per_ip（rate=20r/s, burst=40），应看到前约 41 次 200，剩余精准返回 429
seq 1 60 | xargs -P 60 -I {} curl -s -o /dev/null -w "%{http_code}\n" https://api.example.com/api/ping | sort | uniq -c

# 2. 验证非法 Host 与隐藏文件拦截效果
curl -sI -H "Host: evil.attacker.com" http://<SERVER_IP>/ || echo "Connection dropped (444)"
curl -sI https://api.example.com/.git/config | head -n 1   # 必须返回 403 Forbidden
```
