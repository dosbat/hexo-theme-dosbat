静态资源加速与边缘缓存（Edge Caching）是 Nginx 释放极致性价比的王牌能力。合理组合 **`open_file_cache` 零系统调用、Brotli/Gzip 分级压缩、强弱缓存协商、以及 `proxy_cache` 防击穿防雪崩机制**，可以将后端应用服务器 QPS 削峰 80%~95%，同时让源站短暂宕机时用户依然无感访问。

---

## 一、静态资源极致优化：`open_file_cache` 与强弱缓存协商

高并发读取静态文件时，每次请求执行 `open()` / `stat()` / `close()` 会触发大量内核 VFS 系统调用与目录锁争抢。开启 `open_file_cache` 将文件句柄、大小与 `mtime` 缓存在 Worker 内存中，可大幅降低系统态 CPU：

```nginx
http {
    # 缓存最多 10 万个静态文件句柄元数据，60 秒无访问自动淘汰
    open_file_cache          max=100000 inactive=60s;
    open_file_cache_valid    30s;   # 每 30 秒重新校验一次文件是否变更
    open_file_cache_min_uses 2;     # 至少访问 2 次才进入缓存，避免一次性爬虫污染
    open_file_cache_errors   on;    # 缓存 404/权限拒绝结果，防止高频扫描不存在文件打满磁盘 stat()
}
```

### 强缓存与协商缓存分级策略

| 资源类型 | 推荐 `Cache-Control` 策略 | 底层原理与效果 |
| :--- | :--- | :--- |
| **带内容哈希的 JS/CSS/字体/图片**（如 `app.9f3a2c.js`） | `public, max-age=31536000, immutable` | 1 年强缓存，`immutable` 阻止用户按 F5 刷新时发起无意义 304 校验 |
| **HTML 入口 / 清单 JSON**（如 `index.html`） | `no-cache, must-revalidate` + `etag on` | 每次必须向 Nginx 校验 `If-None-Match`；未变更返回 304（零正文），发版立即生效 |
| **用户私有动态接口**（如 `/api/me`） | `private, no-store` | 严禁任何 CDN、代理和浏览器本地落盘缓存，防越权串号 |

---

## 二、Gzip 与 Brotli 分级压缩实战

Brotli 在文本资源（HTML/JS/CSS/JSON/SVG）上比 Gzip **平均再小 15%~22%**，且现代 HTTPS 浏览器支持率超 98%。最佳实践是：**离线预压缩（`gzip_static` / `brotli_static`）零 CPU 开销优先，动态响应走中等级别实时压缩**。

```nginx
http {
    # 1. Gzip 动态压缩（兜底所有客户端）
    gzip               on;
    gzip_static        on;          # 若磁盘存在同名 .gz 文件（构建阶段预生成），直接零拷贝发送，0 CPU 压缩开销
    gzip_vary          on;          # 必开！输出 Vary: Accept-Encoding，防止代理把压缩内容错发给不支持的客户端
    gzip_proxied       any;         # 对反向代理上游返回的响应同样启用压缩
    gzip_comp_level    5;           # 黄金甜点：4~6 压缩率与 CPU 性价比最高（9 级 CPU 暴涨 3 倍体积仅小 1%）
    gzip_min_length    1024;        # 小于 1KB 的文件压缩后可能反而变大，跳过
    gzip_buffers       16 8k;
    gzip_types
        text/plain text/css text/xml application/json application/javascript
        application/xml+rss application/atom+xml image/svg+xml font/woff2;

    # 2. Brotli 压缩（需编译 ngx_brotli 模块，仅在 HTTPS 下生效）
    brotli             on;
    brotli_static      on;          # 优先直接发送预构建好的 .br 文件（CI 阶段用 level 11 极限预压）
    brotli_comp_level  4;           # 实时动态压缩切忌超过 5！否则高并发下 CPU 会瞬间打满
    brotli_min_length  1024;
    brotli_types
        text/plain text/css text/xml application/json application/javascript
        application/xml+rss image/svg+xml;
}
```

> **绝对不要压缩已压缩格式！** 切勿把 `image/jpeg`、`image/png`、`image/webp`、`video/mp4`、`application/zip` 加入 `gzip_types`——二次压缩既白白烧毁 CPU，体积还可能膨胀。

---

## 三、`proxy_cache` 边缘缓存：防击穿与过期兜底抗雪崩

当后端商品详情页、文章列表或高频只读聚合接口承受数万 QPS 时，在 Nginx 层开启磁盘+PageCache 边缘缓存，可让 Nginx 直接在微秒级返回响应。生产落地最关键的是 **防并发回源击穿（`proxy_cache_lock`）** 与 **后端故障过期兜底（`proxy_cache_use_stale`）**。

```nginx
http {
    # levels=1:2 生成两级十六进制目录（防单目录百万文件 inode 遍历卡死）
    # keys_zone=edge_cache:200m：200MB 共享内存约可索引 160 万个缓存 Key
    # max_size=20g：磁盘总占用上限，超出由 Cache Manager 按 LRU 淘汰
    # use_temp_path=off：直接写入最终缓存分区，避免跨文件系统 rename 额外拷贝
    proxy_cache_path /var/cache/nginx/edge levels=1:2
                     keys_zone=edge_cache:200m
                     max_size=20g inactive=24h
                     use_temp_path=off;
}

server {
    location /api/v1/catalog/ {
        proxy_pass http://catalog_backend;
        proxy_http_version 1.1;
        proxy_set_header Connection "";

        # 1. 启用边缘缓存与自定义 Cache Key（排除无关追踪参数如 utm_source 提升命中率）
        proxy_cache            edge_cache;
        proxy_cache_key        "$scheme$request_method$host$uri$arg_page$arg_category";
        proxy_cache_methods    GET HEAD;

        # 2. 分状态码精准设置 TTL（对 404 短缓存防穿透）
        proxy_cache_valid      200 302 5m;
        proxy_cache_valid      301     1h;
        proxy_cache_valid      404     30s;

        # 3. 核心防击穿：同一 Key 过期瞬间，仅放行 1 个请求回源，其余并发等待填充后直接复用
        proxy_cache_lock          on;
        proxy_cache_lock_timeout  5s;
        proxy_cache_lock_age      5s;

        # 4. 核心抗雪崩：上游 5xx/超时/宕机 或 正在后台刷新期间，直接返回已过期旧缓存保活！
        proxy_cache_use_stale     error timeout invalid_header updating http_500 http_502 http_503 http_504;
        proxy_cache_background_update on;   # 过期后先秒回旧数据给当前用户，异步在后台悄悄回源更新（STALE-WHILE-REVALIDATE）
        proxy_cache_revalidate    on;       # 过期回源时自动携带 If-Modified-Since / ETag，上游 304 省带宽

        # 5. 安全防线：带登录态 Cookie/Authorization 的请求绕过缓存，杜绝串号泄露
        proxy_cache_bypass        $http_authorization $cookie_sessionid;
        proxy_no_cache            $http_authorization $cookie_sessionid;

        # 6. 可观测性：透出 HIT / MISS / EXPIRED / UPDATING / STALE / BYPASS 状态头
        add_header X-Cache-Status $upstream_cache_status always;
    }
}
```

### `X-Cache-Status` 状态码速查

| 状态值 | 含义 | 运维关注点 |
| :--- | :--- | :--- |
| `HIT` | 命中有效边缘缓存 | 理想状态，生产静态/公共读接口应 > 90% |
| `MISS` | 未命中，已回源并按策略写入缓存 | 检查是否因多余 query 参数导致 Cache Key 发散 |
| `UPDATING` / `STALE` | 正触发异步刷新或上游故障，使用旧缓存兜底返回 | 出现大量 `STALE` 说明上游已经异常，需立即排查后端 |
| `BYPASS` | 被 `proxy_cache_bypass` 或上游 `Cache-Control: no-cache`/`Set-Cookie` 跳过缓存 | 常见坑：后端框架默认返回 `Set-Cookie` 会导致 Nginx 拒绝缓存！可按需配 `proxy_ignore_headers Set-Cookie;`（仅限纯公共页面） |

---

## 四、防盗链与大文件 Range 断点续传

### 1. 图片/视频防盗链（Referer + 安全密钥签名）

简单防盗链可使用 `valid_referers`，高价值音视频/安装包建议采用 `ngx_http_secure_link_module` 做带过期时间的 MD5/HMAC 签名 URL：

```nginx
location ~* ^/media/.*\.(jpg|jpeg|png|webp|mp4)$ {
    root /data/www;
    valid_referers none blocked server_names *.example.com example.cn;
    if ($invalid_referer) {
        return 403;
    }
    add_header Cache-Control "public, max-age=604800" always;
}
```

### 2. 大文件断点续传与限速（防带宽打满）

Nginx 原生支持 `Accept-Ranges: bytes` 与 `206 Partial Content`。对大安装包或视频下载，务必使用 `limit_rate_after` + `limit_rate` 防止少数多线程下载工具（IDM/aria2）打爆公网出口带宽，同时保护冷启动视频秒开体验：

```nginx
location ^~ /downloads/ {
    alias /data/releases/;
    sendfile           on;
    aio                threads;    # 异步线程池读取大文件磁盘 I/O，防止阻塞 epoll 主线程
    directio           4m;         # 大于 4MB 的文件绕过内核 Page Cache（O_DIRECT），防止大文件下载冲刷掉热内存页
    output_buffers     2 512k;

    limit_rate_after   10m;        # 前 10MB 全速下载（保证视频起播/小包秒下）
    limit_rate         2m;         # 超过 10MB 后单连接限速 2MB/s（搭配 limit_conn 限单 IP 并发连接数）
}
```

### 缓存命中率与压缩效果验证

```bash
# 1. 验证 Brotli 与 Gzip 压缩协商及实际传输体积
curl -sI -H "Accept-Encoding: br, gzip" https://api.example.com/assets/app.js | grep -iE 'content-encoding|vary|content-length'

# 2. 验证 proxy_cache 连续两次请求从 MISS 变为 HIT
curl -sI https://api.example.com/api/v1/catalog/list | grep -i x-cache-status
curl -sI https://api.example.com/api/v1/catalog/list | grep -i x-cache-status

# 3. 验证 Range 断点续传（返回 206 Partial Content 且仅 1024 字节）
curl -sI -r 0-1023 https://api.example.com/downloads/release.tar.gz | grep -iE 'HTTP/|content-range|accept-ranges'
```
