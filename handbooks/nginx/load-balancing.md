负载均衡不仅是“把请求轮流发给多台机器”，更是保障服务高可用、隔离故障节点、平滑承接灰度发布的核心调度器。线上常见事故往往不是算法选错，而是 **`proxy_next_upstream` 误重试非幂等写请求**、**被动健康检查漏判半死节点** 或 **缩扩容引发哈希全量漂移**。

---

## 一、五大内置负载均衡算法选型对照

Nginx 的 `upstream` 模块内置多种调度策略，按业务状态与实例异构度精准选型：

| 算法指令 | 核心原理 | 优点 | 缺陷 / 边界条件 | 典型适用场景 |
| :--- | :--- | :--- | :--- | :--- |
| **加权平滑轮询**（默认） | Smooth Weighted Round-Robin（平滑打散权重，避免高权重节点连击） | 零额外状态开销，支持异构机型按配比分配 | 不感知后端实时耗时与队列积压 | 无状态 REST API、均匀响应的微服务集群 |
| **`least_conn`** | 优先分发给当前活跃连接数 / 权重比值最小的节点 | **自动躲避慢节点**（如某节点 Full GC 或 DB 慢查） | 短平快接口下与加权轮询差距小 | 接口耗时差异大（报表、导出、AI 推理、长连接） |
| **`ip_hash`** | 按客户端 IPv4 前三段（/24）或完整 IPv6 哈希绑定 | 会话亲和，同一客户端落同一台机器 | NAT/企业出口同 IP 易导致单机严重偏斜；节点变动全量重映射 | 仅用于遗留有状态会话（**现代架构应改用 Redis Session**） |
| **`hash $key consistent`** | **Ketama 一致性哈希环**，支持按 `$request_uri`、`$arg_uid`、`$cookie_sid` 哈希 | 节点增删仅影响 `1/N` 键迁移，最大化后端本地缓存命中率 | 极端热点 Key 仍会打向单节点 | 缓存代理层、本地热数据分片、有状态长连路由 |
| **`random two least_conn`** | Power of Two Choices：随机抽 2 台选活跃连接更少者 | 多台 Nginx 无共享状态并发调度时避免“羊群同步” | 需 Nginx 1.15.1+ | 超大规模多实例 Nginx 集群前端 |

```nginx
# 1. 无状态高并发微服务推荐：least_conn + 慢启动/权重
upstream order_cluster {
    zone order_zone 64k;        # 共享内存区：让所有 Worker 共享实时活跃连接数与节点健康状态！
    least_conn;
    server 10.0.1.11:8080 weight=5 max_fails=3 fail_timeout=15s;
    server 10.0.1.12:8080 weight=5 max_fails=3 fail_timeout=15s;
    server 10.0.1.13:8080 weight=2 max_fails=3 fail_timeout=15s; # 低配机型低权重
    server 10.0.1.99:8080 backup;                                 # 仅当主节点全挂时接管（降级页/容灾集群）
    keepalive 128;
}

# 2. 缓存命中率敏感服务：基于 URI 的一致性哈希
upstream cache_nodes {
    zone cache_zone 64k;
    hash $scheme$request_uri consistent;
    server 10.0.2.11:8080 max_fails=2 fail_timeout=10s;
    server 10.0.2.12:8080 max_fails=2 fail_timeout=10s;
    keepalive 64;
}
```

> **关键细节：`zone` 共享内存不可省！** 默认每个 Worker 独立统计各节点的 `max_fails` 和 `least_conn` 计数。16 核机器上若不配 `zone`，一个坏节点要连续失败 `16 × 3 = 48` 次才会被全部 Worker 摘除！配置 `zone order_zone 64k;` 后，健康状态与活跃连接数在全部 Worker 间实时共享。

---

## 二、被动健康检查与 `proxy_next_upstream` 非幂等防重坑

### 1. `max_fails` 与 `fail_timeout` 的精确语义

- `max_fails=3 fail_timeout=15s` 表示：在 `15s` 窗口内累计发生 `3` 次“失败”（由 `proxy_next_upstream` 定义什么算失败），该节点被标记为不可用并熔断 `15s`；`15s` 后自动放行 1 个探测请求，成功即恢复，失败继续熔断 `15s`。
- **所有节点都被熔断时**：Nginx 会自动重置全部节点的失败计数并尝试继续转发，避免集群彻底死锁。
- **单节点 `upstream` 特例**：当 `upstream` 内只有 1 台 `server` 时，`max_fails` 与 `fail_timeout` 会被忽略，防止唯一节点被自己摘除。

### 2. 致命暗坑：`proxy_next_upstream` 与支付/下单重复提交

默认配置 `proxy_next_upstream error timeout;` 仅在**建连失败、发送失败、或超时**时重试下一台，且默认**不重试非幂等方法**（`POST`、`LOCK`、`PATCH`）。但部分团队为了“消灭 502/504 报错率”，在配置里盲目加上了 `non_idempotent` 或 `http_500 http_502 http_504`：

- **灾难现场**：用户提交一笔扣款 `POST /api/pay`，节点 A 已经完成扣款落库，但因 GC 卡顿超过 `proxy_read_timeout` 返回超时。如果配置了 `proxy_next_upstream ... timeout non_idempotent;`，Nginx 会立刻把同一笔请求转发给节点 B 再扣一次款，或者在高负载雪崩期将后端流量瞬间放大 3 倍（**重试风暴**）！

```nginx
# 生产级安全重试基线
location /api/ {
    proxy_pass http://order_cluster;

    # 仅对幂等读请求（GET/HEAD/OPTIONS）在建连失败、超时或 502/503 时重试
    # 严禁添加 non_idempotent，严禁重试 http_500（业务代码 Bug 重试只会把所有节点打挂）
    proxy_next_upstream error timeout invalid_header http_502 http_503;
    proxy_next_upstream_tries   2;     # 最多尝试 2 台节点（含首次，防雪崩放大）
    proxy_next_upstream_timeout 6s;    # 整个重试链路总耗时封顶，防前端无限挂起
}
```

---

## 三、主动健康检查方案选型

开源版 Nginx 仅内置**被动健康检查**（必须靠真实用户请求撞上去报错才能摘除节点，且无法感知应用 `/healthz` 返回业务降级状态）。生产落地主动探活有三种主流方案：

| 方案 | 实现方式 | 优缺点评估 | 推荐度 |
| :--- | :--- | :--- | :---: |
| **OpenResty + `lua-resty-upstream-healthcheck`** | 定时后台发起 HTTP `/healthz` 探针，通过 `ngx.shared.DICT` 同步全 Worker 摘除故障节点 | 纯原生扩展，零 C 模块编译风险，OpenResty 生态极其成熟 | **强烈推荐** |
| **Tengine / `nginx_upstream_check_module`** | 编译第三方 C 模块，配置 `check interval=3000 rise=2 fall=3 timeout=1000 type=http;` | 语法极简，自带 `/status` 健康面板；需随 Nginx 版本同步重编译 | 传统自建 IDC 常用 |
| **K8s ReadinessProbe / Consul + `consul-template`** | 由编排层做主动探活，不健康直接从 Endpoint/Upstream 列表动态移除 | Nginx 回归纯无状态数据面，无需侵入 Nginx 内核 | **云原生首选** |

OpenResty 主动健康检查核心片段（`init_worker_by_lua_block`）：

```nginx
lua_shared_dict healthcheck 1m;
init_worker_by_lua_block {
    local hc = require "resty.upstream.healthcheck"
    local ok, err = hc.spawn_checker{
        shm = "healthcheck",
        upstream = "order_cluster",
        type = "http",
        http_req = "GET /healthz HTTP/1.0\r\nHost: internal.health\r\n\r\n",
        interval = 3000,         -- 每 3 秒探活一次
        timeout = 1000,          -- 探活超时 1 秒
        fall = 3,                -- 连续失败 3 次立即摘除
        rise = 2,                -- 连续成功 2 次重新上线
        valid_statuses = {200, 204},
        concurrency = 4
    }
    if not ok then ngx.log(ngx.ERR, "failed to spawn health checker: ", err) end
}
```

---

## 四、灰度发布与蓝绿分流实战（`split_clients` + `map`）

无需引入沉重服务网格，利用原生 `map` 与 `split_clients` 即可组合实现 **按 Header/Cookie 精准定向灰度 + 按比例无偏放量**：

```nginx
upstream prod_v1 {
    zone v1 64k;
    server 10.0.1.11:8080;
    server 10.0.1.12:8080;
    keepalive 64;
}

upstream canary_v2 {
    zone v2 64k;
    server 10.0.1.21:8080;
    keepalive 32;
}

# 1. 按用户维度（如 Cookie 或 IP）做 10% 稳定哈希切流（同一用户始终命中同一版本）
split_clients "${remote_addr}${http_user_agent}" $canary_ratio_pool {
    10%     canary_v2;
    *       prod_v1;
}

# 2. 优先级叠加：内部测试 Header / 指定灰度 Cookie 强制走 v2，否则走比例分流
map "$http_x_canary:$cookie_release_track" $target_upstream {
    ~^always:           canary_v2;     # QA 携带 X-Canary: always 强制进灰度
    ~:beta$             canary_v2;     # 灰度种子用户 Cookie release_track=beta 进灰度
    ~^never:            prod_v1;       # 紧急强制回切稳定版
    default             $canary_ratio_pool;
}

server {
    listen 443 ssl;
    server_name api.example.com;

    location /api/ {
        proxy_pass http://$target_upstream;
        proxy_http_version 1.1;
        proxy_set_header Connection "";
        include snippets/proxy-headers.conf;
        add_header X-Upstream-Pool $target_upstream always; # 便于验证与观测分流结果
    }
}
```

### 灰度流量分布验证

```bash
# 1. 验证定向 Header 100% 命中 canary_v2
curl -sI -H "X-Canary: always" https://api.example.com/api/ping | grep -i x-upstream-pool

# 2. 验证 100 次不同客户端 UA 的比例切流分布（应接近 10% canary_v2 / 90% prod_v1）
for i in $(seq 1 100); do
  curl -sI -A "BenchClient/$i" https://api.example.com/api/ping | awk -F': ' '/x-upstream-pool/ {print $2}' | tr -d '\r'
done | sort | uniq -c
```
