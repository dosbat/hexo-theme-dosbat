Nginx 配置文件看似声明式 DSL，实则暗藏严格的**上下文继承规则**与**阶段执行顺序**。线上大量“莫名丢跨域头”“静态路径进了动态代理”“Host 被改写导致 OAuth 回调失败”的事故，本质都是没有吃透上下文继承、5 级 `location` 匹配优先级和内置变量语义。

---

## 一、配置上下文继承规则与 `add_header` 经典覆盖大坑

Nginx 的 HTTP 配置按 `main → http → server → location`（及内部 `if`）逐层嵌套，所有配置指令按继承行为分为三大类：

| 指令类别 | 典型代表 | 继承与覆盖语义 |
| :--- | :--- | :--- |
| **标准值指令** | `root`、`proxy_read_timeout`、`gzip` | 子块不定义时继承父块；子块定义则覆盖父块（符合直觉） |
| **动作指令** | `rewrite`、`return`、`proxy_pass` | 仅在当前上下文生效，**不会向下继承** |
| **数组指令（最易踩坑）** | **`add_header`**、**`proxy_set_header`**、`fastcgi_param`、`access_log` | 子块**完全未出现**该指令时，完整继承父块全部条目；**一旦子块定义了哪怕一条同类型指令，父块的所有同类型指令全部失效（整表覆盖，而非追加）** |

### 生产事故现场：`add_header` 整表覆盖导致安全头/CORS 丢失

```nginx
server {
    listen 443 ssl;
    server_name api.example.com;

    # 父块声明了全局安全头
    add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;
    add_header X-Content-Type-Options "nosniff" always;

    location /assets/ {
        # 致命陷阱：此处只要写了一条 add_header，父块的 HSTS 和 nosniff 在 /assets/ 下全部消失！
        add_header Cache-Control "public, max-age=2592000, immutable";
    }
}
```

### 工程化防坑解法

1. **抽离公共片段 `include`**：将全局安全头放入 `snippets/security-headers.conf`，凡是子 `location` 新增 `add_header` 或 `proxy_set_header` 时，必须同步 `include snippets/security-headers.conf;`。
2. **别漏写 `always` 参数**：默认情况下 `add_header` 仅对 `200, 201, 204, 206, 301, 302, 303, 304, 307, 308` 响应生效！当后端返回 `401/403/500/502` 时，**CORS 响应头会消失**，浏览器直接报 `CORS error` 掩盖真实业务错误码。跨域头与安全头务必加上 `always`：

```nginx
# snippets/cors-headers.conf
add_header Access-Control-Allow-Origin  $cors_origin always;
add_header Access-Control-Allow-Methods "GET, POST, PUT, DELETE, OPTIONS" always;
add_header Access-Control-Allow-Headers "Authorization, Content-Type, X-Request-ID" always;
```

---

## 二、`location` 5 级匹配优先级全解

当一个请求 URI 进入 `server` 块，Nginx **绝非按配置文件从上到下简单匹配**，而是严格遵循以下 5 级优先级状态机：

| 优先级 | 修饰符 | 匹配语义 | 是否继续匹配正则 | 冲突裁决规则 |
| :---: | :--- | :--- | :---: | :--- |
| **1（最高）** | `location = /uri` | 精确完全匹配（区分大小写） | 命中即**立即停止** | 唯一精确匹配 |
| **2** | `location ^~ /prefix` | 前缀匹配（非正则） | 命中后**阻止**后续正则匹配 | 与普通前缀一起比**最长前缀** |
| **3** | `location ~ regex` | 区分大小写的正则匹配 | 命中即**立即停止** | **按配置文件自上而下顺序，首次命中胜出** |
| **3（同级）** | `location ~* regex` | 不区分大小写的正则匹配 | 命中即**立即停止** | 与 `~` 同级，按出现顺序首次命中胜出 |
| **4** | `location /prefix` | 普通最长前缀匹配 | 会暂存最长命中，继续测试正则；正则均不中时才回退使用 | **最长前缀胜出**（与声明顺序无关） |
| **5（兜底）** | `location /` | 通用前缀兜底（长度最短=1） | 同普通前缀 | 无其他任何规则命中时兜底 |

### 典型匹配推演（面试与排障高频）

```nginx
location = /                 { return 200 "Rule A: exact root\n"; }
location ^~ /static/         { return 200 "Rule B: priority prefix\n"; }
location ~* \.(png|jpg|js)$  { return 200 "Rule C: case-insensitive regex\n"; }
location /static/images/     { return 200 "Rule D: longer normal prefix\n"; }
location /                   { return 200 "Rule E: fallback\n"; }
```

- 请求 `/` → 命中 **Rule A**（精确匹配优先级最高）。
- 请求 `/static/app.js` → 前缀匹配最长是 `^~ /static/`，阻止正则评估 → 命中 **Rule B**。
- 请求 `/static/images/logo.png` → **极其隐蔽的坑！** 普通前缀 `/static/images/`（长度 15）比 `^~ /static/`（长度 8）**更长**，所以最长前缀胜出者是无 `^~` 的 Rule D，于是 Nginx **继续评估正则** → 最终命中 **Rule C**！
- 请求 `/static/images/readme.txt` → 最长前缀是 Rule D，正则未命中 → 命中 **Rule D**。

> **高频优化建议**：首页 `/` 访问量占全站高比例时，配置 `location = /` 可在 O(1) 精确匹配后直接跳过所有正则扫描；对已知静态资源目录使用 `location ^~ /assets/` 可防止请求被 `~ \.php$` 等正则规则误拦截，兼顾性能与安全。

---

## 三、核心内置变量对照与 `$host` vs `$http_host`

排查代理重定向、签名校验、防盗链问题时，以下 10 个内置变量的细微差别至关重要：

| 内置变量 | 含义与取值示例（以 `https://Api.Example.com:8443/v1/items?page=2` 为例） | 关键特性 |
| :--- | :--- | :--- |
| `$scheme` | `https` | 客户端访问协议（`http` 或 `https`） |
| `$http_host` | `Api.Example.com:8443` | 客户端请求头 `Host` 的**原始字符串**（含非标准端口、保留大小写；HTTP/1.0 无头时为空） |
| `$host` | `api.example.com` | 优先级：请求行主机名 > `Host` 头 > 匹配的 `server_name`；**强制小写且剥离端口号** |
| `$server_name` | `*.example.com` | 当前 `server` 块的主 `server_name` 定义值 |
| `$uri` | `/v1/items` | 归一化解码后的当前路径（**不含查询串**，会被 `rewrite`/`try_files` 内部改写） |
| `$request_uri` | `/v1/items?page=2` | 客户端发来的**原始未解码 URI（含查询串）**，永不被内部 rewrite 修改 |
| `$args` / `$query_string` | `page=2` | 完整查询参数串；可通过 `$arg_page` 直接取单个参数值 |
| `$remote_addr` | `203.0.113.10` | 直连 Nginx 的客户端 TCP 源 IP（启用 `real_ip` 模块后会被修正为真实客户端 IP） |
| `$request_id` | `7f9c2a...`（32 位 hex） | Nginx 1.11.0+ 自动生成的全局唯一请求追踪 ID，极适合链路追踪 |
| `$status` | `200` | 最终返回给客户端的 HTTP 状态码 |

### 生产血案：`$host` 还是 `$http_host`？

- 当 Nginx 监听在非标准端口（如内网网关 `:8443` 或容器映射 `:8080`），如果反向代理写 `proxy_set_header Host $host;`，端口号会被剥离，导致后端生成重定向 URL `Location: https://api.example.com/login` 丢失 `:8443` 而彻底失联！此时必须用 `proxy_set_header Host $http_host;`。
- 相反，如果监听标准 80/443 且需防客户端伪造异常大小写或多余端口，使用 `$host` 更规范安全。

---

## 四、`root` vs `alias` 与 `try_files` 路由实战

### 1. `root` 与 `alias` 的路径拼接差异

```nginx
# root：将完整 $uri 追加到 root 路径之后
# 访问 /static/a.png -> 实际磁盘路径 /var/www/static/a.png
location /static/ {
    root /var/www;
}

# alias：用 alias 路径替换掉 location 匹配的前缀部分
# 访问 /uploads/a.png -> 实际磁盘路径 /data/files/a.png
# 铁律：当 location 以 / 结尾时，alias 路径也必须以 / 结尾！否则会产生目录穿越漏洞（/uploads../etc/passwd）
location /uploads/ {
    alias /data/files/;
}
```

### 2. SPA 前端单页应用与动态降级 `try_files` 模板

`try_files` 按顺序检测磁盘文件/目录是否存在，全部不存在时内部重定向到最后一个参数（可以是 fallback URI 或 `=code` 状态码）：

```nginx
server {
    listen 443 ssl;
    server_name app.example.com;
    root /var/www/spa/dist;
    index index.html;

    # 1. 带内容哈希的静态资源：找不到直接 404，绝不能回退到 index.html（否则 JS 加载报错 Unexpected token '<'）
    location ^~ /assets/ {
        try_files $uri =404;
        add_header Cache-Control "public, max-age=31536000, immutable" always;
    }

    # 2. SPA History 路由：文件存在直接发，否则内部回退到 /index.html
    location / {
        try_files $uri $uri/ /index.html;
        # HTML 入口文件禁止强缓存，保证发版立即生效
        add_header Cache-Control "no-cache, must-revalidate" always;
    }
}
```

### 配置快速验证命令

```bash
# 打印合并后的完整配置并核对特定 location 继承的 header
nginx -T 2>/dev/null | awk '/server_name api.example.com/,/^}/'

# 使用 curl 验证各状态码下的响应头（包含 404/502 是否保留安全头与 CORS）
curl -sI https://app.example.com/assets/not-found.js | grep -iE 'HTTP/|cache-control|strict-transport'
curl -sI https://app.example.com/dashboard/orders/123 | grep -iE 'HTTP/|content-type|cache-control'
```
