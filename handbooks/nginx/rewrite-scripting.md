在复杂业务接入层，经常需要实现 URL 规范化跳转、新旧路径迁移、多维度灰度路由、自定义鉴权或动态修改响应头。很多团队习惯在 `location` 里堆叠大量 `if` 与 `rewrite`，最终陷入难以维护且行为诡异的泥潭。理解 **Nginx 11 阶段处理流水线**、掌握 **`map` / `geo` / `try_files` / `return` 替代方案**，以及善用 **njs / OpenResty Lua**，才能写出高性能、零副作用的路由脚本。

---

## 一、为什么官方警告 `If Is Evil`？底层原因与无害替代

Nginx 官方文档明确指出：`if` 指令在 `location` 上下文中极其危险（If Is Evil）。根本原因在于 **`if` 并非传统编程语言的条件分支，它在 Nginx 内部会悄悄创建一个隐式的嵌套匿名 `location` 块**！

一旦请求进入 `if` 创建的嵌套块，外部 `location` 的许多内容处理指令（如 `try_files`、`proxy_pass`、某些模块的继承配置）可能会被重置、跳过或产生未定义行为（例如在 `if` 中使用 `try_files` 会导致 `try_files` 完全失效，甚至在早期版本引发段错误）。

### 安全边界：在 `location` 内唯一 100% 安全的 `if` 用法

仅允许在 `if` 块内部执行这两条指令：
1. `return ...;`（直接短路结束请求）
2. `rewrite ... last;`（改写 URI 后跳出并重新匹配 location）

### 生产级无害替代模式对照表

| 常见需求 | 危险写法（反例） | 生产推荐写法（正例） |
| :--- | :--- | :--- |
| 磁盘文件不存在时走后端代理 | `if (!-e $request_filename) { proxy_pass ...; }` | `try_files $uri $uri/ @backend;` |
| 多条件组合判断（Nginx 不支持 `&&`/`\|\|` 与嵌套 `if`） | 拼接 `$flag = "AB"` 嵌套 3 个 `if` | 在 `http` 块用 **`map "$var1:$var2" $result`** 声明式匹配 |
| 全站强制跳转 HTTPS / 规范化域名 | `if ($host != "www.example.com") { rewrite ...; }` | 拆分为独立 `server` 块 + **`return 301 https://www.example.com$request_uri;`** |
| 动态决定代理上游或限流键 | 在 `location` 内多个 `if` 设变量 | 用 **`map`** 映射变量（延迟求值、全局缓存、O(1) 哈希表） |

```nginx
# 正例：利用 map 优雅实现多条件组合（如：非 GET/HEAD 且无合法 API Key 则拒绝）
http {
    map "$request_method:$http_x_api_key" $reject_write {
        default                     1;   # 默认拒绝
        ~^(GET|HEAD|OPTIONS):       0;   # 只读方法直接放行
        ~^.+:prod_secret_9f82a1$    0;   # 携带正确密钥的写请求放行
    }
}

server {
    location /api/ {
        if ($reject_write) {
            return 403 '{"code":403,"msg":"forbidden"}';
        }
        proxy_pass http://app_backend;
    }
}
```

---

## 二、`rewrite` 四大标志位（Flag）精确差异

`rewrite regex replacement [flag];` 按执行位置和末尾 `flag` 产生截然不同的内部跳转与外部重定向行为：

| Flag | 跳转性质 | 是否重新匹配 `location` | 浏览器地址栏是否变化 | 典型场景 |
| :--- | :--- | :---: | :---: | :--- |
| **`last`** | 内部重写 | **是**（停止当前块后续 rewrite，用新 URI 重新从头走 5 级 location 匹配，最多循环 10 次） | 否 | 重写后的路径需要命中另一个 `location`（如转交给 `.php` 或 `/api/` 块） |
| **`break`** | 内部重写 | **否**（停止当前块后续 rewrite，**直接留在当前 `location` 内**执行 `root`/`proxy_pass`） | 否 | 在代理 `location` 内部做路径前缀剥离，避免死循环 |
| **`redirect`** | 外部重定向（`302`） | — | **是** | 临时活动跳转、维护页跳转（浏览器不缓存，随时可改） |
| **`permanent`** | 外部重定向（`301`） | — | **是** | 域名迁移、HTTP→HTTPS、老 SEO 路径永久迁移（浏览器强缓存，慎用） |

```nginx
# 经典实战：在 location 内剥离 /svc-a/ 前缀并透传给后端（必须用 break，用 last 会引发无限重定向 500！）
location ^~ /svc-a/ {
    rewrite ^/svc-a/(.*)$ /$1 break;
    proxy_pass http://service_a_upstream;
}

# SEO 路径永久迁移：注意 replacement 末尾加 ? 可丢弃原请求中的冗余查询参数
location ^~ /old-blog/ {
    rewrite ^/old-blog/([0-9]+)\.html$ https://www.example.com/posts/$1 permanent;
}
```

> **性能黄金法则**：如果不需要正则捕获替换，永远用 `return 301 https://new.example.com$request_uri;` 替代 `rewrite ^/(.*)$ https://new.example.com/$1 permanent;`——`return` 免去正则引擎匹配，速度更快且配置意图一目了然。

---

## 三、`geo` + `map` 高性能 IP 白名单与地域灰度

`ngx_http_geo_module` 基于内核级 **Radix Tree（基数树）** 匹配 CIDR 网段，即便导入数万条 IP 段，查找耗时依然恒定为 **O(32)**（微秒级），比正则匹配快几个数量级。

```nginx
http {
    # 1. 定义内网/办公网白名单（支持代理链路下的真实 IP 判定）
    geo $remote_addr $is_office_ip {
        default         0;
        127.0.0.1/32    1;
        10.0.0.0/8      1;
        203.0.113.0/24  1;   # 总部固定公网出口
    }

    # 2. 结合 map 实现维护期全站拦截但放行办公网白名单与监控探针
    map "$is_office_ip:$uri" $maintenance_mode {
        default             1;   # 维护开关：1=开启维护页，0=正常放行
        ~^1:                0;   # 办公网 IP 直接放行验证
        ~^0:/healthz$       0;   # 放行 SLB 健康检查
    }
}

server {
    location / {
        if ($maintenance_mode) {
            return 503;
        }
        proxy_pass http://app_backend;
    }

    error_page 503 @maintenance;
    location @maintenance {
        root /var/www/static;
        rewrite ^(.*)$ /maintenance.html break;
    }
}
```

---

## 四、边缘可编程扩展：njs vs OpenResty（Lua）选型与实战

当原生指令无法满足 **JWT 验签、HMAC 动态鉴权、动态聚合子请求、按业务字段改写 JSON 响应** 等需求时，生产主流有两条技术路线：

| 维度 | Nginx JavaScript (**njs**) | **OpenResty** (LuaJIT) |
| :--- | :--- | :--- |
| 维护方与集成度 | Nginx 官方模块（`ngx_http_js_module`），主线版本直接 `load_module` 启用 | 社区超成熟发行版（Kong / APISIX 底座） |
| 语言与生态 | ES6+ 子集（前端/Node 工程师零门槛），但第三方库相对精简 | Lua 5.1 + LuaJIT，拥有 `lua-resty-redis` / `jwt` / `waf` / `balancer` 海量非阻塞网络库 |
| 性能与内存 | 轻量 VM 每请求初始化开销极低，适合中小逻辑与变量/头处理 | LuaJIT JIT 编译接近 C 性能，支持 `cosocket` 全异步连接 Redis/MySQL/HTTP |
| 典型场景 | JWT 签名校验、复杂动态路由、修改响应头/JSON 字段 | API 网关、动态服务发现、分布式限流（Redis Lua）、定制 WAF |

### 1. njs 实战：边缘 HMAC-SHA256 签名校验（零外部依赖）

```javascript
// /etc/nginx/njs/auth.js
import crypto from 'crypto';

function verify_sig(r) {
    const sig = r.headersIn['X-Signature'];
    const ts  = Number(r.headersIn['X-Timestamp'] || 0);
    const now = Math.floor(Date.now() / 1000);

    // 防重放：允许正负 300 秒时钟偏差
    if (!sig || Math.abs(now - ts) > 300) {
        r.return(401, '{"error":"invalid or expired timestamp"}');
        return;
    }

    const secret = process.env.EDGE_HMAC_SECRET || 'replace_with_env_secret';
    const payload = `${r.method}\n${r.uri}\n${ts}`;
    const expected = crypto.createHmac('sha256', secret).update(payload).digest('hex');

    if (sig !== expected) {
        r.return(403, '{"error":"signature mismatch"}');
        return;
    }
    r.internalRedirect('@upstream_api');
}

export default { verify_sig };
```

```nginx
load_module modules/ngx_http_js_module.so;
env EDGE_HMAC_SECRET;

http {
    js_path "/etc/nginx/njs/";
    js_import auth from auth.js;

    server {
        location /secure-api/ {
            js_content auth.verify_sig;
        }
        location @upstream_api {
            internal;
            proxy_pass http://app_backend;
        }
    }
}
```

### 2. OpenResty Lua 实战：非阻塞读取 Redis 黑名单拦截

```nginx
location /api/ {
    access_by_lua_block {
        local redis = require "resty.redis"
        local red = redis:new()
        red:set_timeout(50) -- 50ms 极速超时，Redis 故障时 Fail-Open 不拖垮网关
        local ok = red:connect("10.0.1.50", 6379)
        if ok then
            local blocked = red:get("ban:ip:" .. ngx.var.remote_addr)
            red:set_keepalive(60000, 100) -- 归还到非阻塞连接池
            if blocked == "1" then
                return ngx.exit(403)
            end
        end
    }
    proxy_pass http://app_backend;
}
```

### Rewrite 调试验证技巧

```nginx
# 仅在测试环境开启 rewrite_log，排查复杂正则匹配与跳转路径（日志打印在 error_log notice 级别）
error_log /var/log/nginx/error.log notice;
rewrite_log on;
```
