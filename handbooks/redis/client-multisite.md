## 客户端连接池治理：`go-redis` 与 Java Lettuce / Jedis

90% 以上的“Redis 偶发超时”故障并非 Redis 服务端挂了，而是客户端连接池参数配置失当、超时不对称或不当重试把连接池打爆。

### 1. `go-redis`（v9）生产推荐配置

```go
rdb := redis.NewClient(&redis.Options{
	Addr:         "10.0.12.15:6379",
	Username:     "svc_order",
	Password:     os.Getenv("REDIS_PASS"),
	DB:           0,

	// === 严格控制建连与读写超时（按核心业务 SLO 收紧，避免拖垮上游协程） ===
	DialTimeout:  1 * time.Second,
	ReadTimeout:  300 * time.Millisecond, // 核心点查建议 200ms~500ms；慢查询专用独立实例
	WriteTimeout: 300 * time.Millisecond,

	// === 连接池容量与保活 ===
	// 经验值：单 Pod 并发 QPS / 单连接吞吐（约 3000~5000 QPS）× 2，常见 32~100
	PoolSize:        64,
	MinIdleConns:    16,                  // 预热常驻空闲连接，消除冷启动建连尖刺
	MaxIdleConns:    32,
	PoolTimeout:     500 * time.Millisecond, // 等池中空闲连接的最长时间（略大于 ReadTimeout）
	ConnMaxIdleTime: 3 * time.Minute,     // 必须小于服务端 timeout(300s)，防服务端先断连触发 EOF
	ConnMaxLifetime: 30 * time.Minute,    // 定期平滑换连接，配合负载均衡与密码轮换

	// === 重试策略：生产极度审慎！ ===
	// 默认 MaxRetries=3，遇到 ReadTimeout 时无脑重试会瞬间放大流量 4 倍且破坏非幂等写！
	MaxRetries:      1,
	MinRetryBackoff: 10 * time.Millisecond,
	MaxRetryBackoff: 50 * time.Millisecond,
})
```

### 2. Java Lettuce vs Jedis 核心模型差异与避坑

| 对比维度 | **Jedis**（传统 BIO 阻塞池） | **Lettuce**（Netty NIO 异步多路复用） |
| :--- | :--- | :--- |
| **连接模型** | 一线程独占一连接，必须依赖 Commons Pool2 连接池 | 默认全应用共享**单一长连接**（`shareNativeConnection=true`）多路复用 |
| **高并发连接数开销** | 应用扩容到 500 个 Pod × 50 连接 = 25,000 连接，极易打满 `maxclients` | 500 Pod 仅 500 条物理连接，极大节省服务端 FD 与内存 |
| **致命生产坑** | 未调用 `close()` 归还连接引发池泄漏；`maxTotal` 过大打死服务端 | **在共享连接上执行 `BLPOP`/`BRPOP`、`MULTI/EXEC`、`Pub/Sub` 或 `SELECT` 会阻塞/污染整个进程的所有其它线程！** |

**Spring Boot + Lettuce 生产配置要点**：
- 常规读写走 Lettuce 共享连接，设置 `spring.data.redis.timeout=500ms` 并显式开启 `SocketOptions.keepAlive(true)` 与 `ClusterTopologyRefreshOptions`（开启自适应拓扑刷新，否则 Cluster 主从切换后客户端会长时间路由到失效老主节点）。
- 凡涉及阻塞命令（`BLPOP`/`XREAD BLOCK`）或事务，**必须配置独立连接池或 `shareNativeConnection=false`**。

---

## 单条慢命令引发客户端连接池耗尽雪崩链路

线上最隐蔽的级联雪崩之一，往往源自某个不起眼的后台任务向核心缓存发送了一条耗时仅 `300ms` 的慢命令（如 `HGETALL` 一个 5 万字段的 BigKey 或 `KEYS *`）：

```text
[1] 慢命令阻塞 Redis 单线程 300ms
      │
      ▼
[2] 期间涌入的 5,000 个正常 GET 请求全部在 Redis Socket 队列排队 > 200ms
      │
      ▼
[3] 业务客户端大量触发 ReadTimeout (200ms)，标记该连接为“脏连接”并主动关闭重建
      │
      ▼
[4] 客户端自动重试 (MaxRetries=3) 瞬间产生 3~4 倍突发流量 + 海量新建 TCP 握手
      │
      ▼
[5] 连接池全部连接被阻塞/销毁重建 -> 业务线程卡在 PoolTimeout -> 线程池耗尽 -> 全站 502 雪崩
```

### 四道防线切断雪崩链条

1. **禁止盲目对 `ReadTimeout` 执行写命令重试**：仅对明确的建连失败（`connection refused`）或只读幂等接口做最多 1 次带随机退避的重试；写操作超时可能已在服务端执行成功，重试会导致重复扣减或加剧拥堵。
2. **业务隔离（舱壁模式）**：将高频低延迟的核心点查与可能触发大批量扫描、复杂 Lua 或大包读写的分析/运营业务拆分到**不同 Redis 实例**，避免一条慢查询拖死全站。
3. **客户端熔断降级**：配合 Sentinel / Resilience4j / Hystrix 监控 Redis 慢调用比例（例如 5 秒内 RT > 100ms 占比超 30% 即半开熔断），快速失败走本地降级或兜底值，保护应用线程池不耗尽。
4. **超时对齐铁律**：`ConnMaxIdleTime < 服务端 timeout`，且 `上游接口超时 > (PoolTimeout + ReadTimeout) × (1 + MaxRetries)`。

---

## L1 本地缓存 + Redis L2 协同防热 Key 架构

即便单个 Redis 分片可抗 8~10 万 QPS，面对明星官宣、直播爆品或首页全局配置等 **单 Key 50 万 QPS** 的极端热点，单分片网卡和单核 CPU 仍会被瞬间打爆。标准解法是在应用进程内叠加 **L1 本地缓存（Java Caffeine / Go Ristretto）**，形成两级缓存：

```yaml
# 多级缓存流量拦截比例示例（以 500,000 QPS 热 Key 为例）
L1 本地缓存 (Caffeine / Ristretto):
  拦截流量: ~99.5% (进程内存直接纳秒级返回，零网络 RTT)
  配置要点: maximumSize=10000 (严防 OOM) + expireAfterWrite=10s~30s (弱一致兜底)
L2 分布式缓存 (Redis Cluster):
  承接回源: ~0.5% (约 2,500 QPS，彻底消除单分片热点打爆)
```

### 多节点本地缓存一致性主动失效方案

仅靠 L1 短 TTL 存在 10~30 秒的短暂脏读窗口；若商品价格、活动开关变更要求**秒级全节点生效**，可引入 **Redis Pub/Sub（或 MQ 广播模式）主动失效通知**：
1. 后台修改 DB 并更新/删除 Redis L2 后，向 `cache:invalidate` 频道执行 `PUBLISH cache:invalidate "prod:10086"`。
2. 所有业务实例订阅该频道，收到消息后立即调用本地 `localCache.Invalidate("prod:10086")`。
3. 即使偶发网络闪断漏掉某条广播消息，L1 自身的 15~30 秒短 TTL 仍能作为最终一致性的安全底线。

---

## 跨机房灾备主从同步延迟与带宽评估

跨机房/跨可用区部署只读从库或灾备集群时，物理距离带来的高 RTT（同城跨机房通常 1~3ms，异地跨省 20~40ms）与有限专线带宽会直接放大主从复制断连风暴风险。

### 1. 复制积压缓冲区 `repl-backlog-size` 量化计算

跨机房网络抖动极易造成主从闪断。若断连恢复时主库环形缓冲区已覆盖旧偏移量，就会退化为**跨机房全量 RDB 同步**，瞬间打爆专线带宽！必须按以下公式留足积压缓冲：

$$\text{repl-backlog-size} \ge \text{峰值写入速率 (MB/s)} \times \text{可容忍最长断网时间 (s)} \times 2\text{（安全系数）}$$

例如：峰值写入 `15 MB/s`，要求容忍 `60 秒` 专线抖动不触发全量同步，则 `repl-backlog-size` 至少配置为 `15 × 60 × 2 = 1800 MB`（即 `2gb`），同时增大 `repl-timeout`（如 `120` 秒）与从库输出缓冲区 `client-output-buffer-limit replica 1gb 512mb 120`。

### 2. 跨机房复制拓扑优化建议

- **树状级联复制（节省跨机房带宽）**：切忌让 B 机房的 3 个从库全部直连 A 机房主库！应由 B 机房选出 **1 个中继从库**跨机房拉取 A 机房主库数据，B 机房其余从库级联挂载到该中继从库，将跨专线流量降至 $1/3$。
- **异步复制 RPO 认知**：Redis 主从复制默认纯异步，跨机房容灾切换不可避免存在毫秒~秒级数据丢失窗口；若强依赖跨机房数据不丢，应由上游业务在消息队列或数据库层做双写/对账，切勿依赖 `WAIT` 命令（跨机房高 RTT 下 `WAIT` 会让主库写吞吐暴跌）。

---

## 使用 RedisShake 实现不停机跨云/跨集群在线迁移与校验

跨云迁移、自建迁托管集群、单机扩 Cluster 或大版本升级（如 Redis 5 → Redis 7）时，严禁停机拷贝 RDB。阿里云开源的 **RedisShake（v4）** 是行业主流的在线零停机迁移工具，支持通过伪装成源库从节点实时拉取 **RDB 全量快照 + AOF/复制流增量同步**（`sync_reader`），并在无 `PSYNC` 权限的受限云实例上回退为 `scan_reader` 扫描迁移。

### 1. RedisShake v4 在线同步配置示例（`shake.toml`）

```toml
[sync_reader]
# 若源端为 Redis Cluster 设为 true，会自动发现所有主分片并发拉取
cluster = true
address = "10.0.12.15:6379"
username = "migrate_ro"
password = "SourcePass#2026"
tls = false
# 仅同步全量还是全量+增量持续追平
sync_rdb = true
sync_aof = true

[redis_writer]
cluster = true
address = "10.0.88.20:6379"
username = "migrate_rw"
password = "TargetPass#2026"
tls = false
# 目标端已存在同名 Key 时是否覆盖（全量冷迁通常设 false，灰度覆盖视场景定）
off_reply = false

[advanced]
dir = "/data/redis-shake/work"
ncpu = 4
pprof_port = 0
status_port = 9320             # 暴露 Prometheus/HTTP 同步延迟与追平状态
log_level = "info"
pipeline_count_limit = 1024    # 批量 Pipeline 写入上限，提升目标端导入吞吐
target_redis_client_max_querybuf_len = 1024000000
```

### 2. 不停机切流与一致性校验标准 SOP

```bash
# 1. 启动 RedisShake 并持续观察状态接口，直到增量偏移量差值 (diff) 稳定逼近 0
./redis-shake shake.toml
curl -s http://127.0.0.1:9320 | jq '.reader_status'

# 2. 使用校验工具（如 redis-full-check）做多轮抽样/全量数据比对（容忍正在写入的动态热 Key）
redis-full-check \
  -s 10.0.12.15:6379 -p "$SRC_PASS" \
  -t 10.0.88.20:6379 -a "$DST_PASS" \
  --comparetimes=3 --comparemode=2 --qps=5000

# 3. 业务灰度切流 SOP（低峰期执行）：
#    a) 先切只读流量至新集群验证 RT 与缓存命中率；
#    b) 短暂开启业务双写或 2~5 秒写禁窗确认 diff=0 后，切换全部写流量至新集群；
#    c) 切流后保留原集群只读观察 24~72 小时，必要时配置反向增量同步确保可一键回滚。
```
