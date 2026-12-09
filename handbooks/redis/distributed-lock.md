## 分布式锁标准实现：原子加锁 + Lua 安全解锁

生产环境使用 Redis 实现互斥分布式锁，必须同时满足**互斥性、防死锁、防误删他人锁**三大底线，严禁把 `SETNX` 和 `EXPIRE` 拆成两条独立命令执行（中间崩溃将产生永久死锁）。

### 1. 加锁：单条原子命令

```bash
# NX: 仅当 Key 不存在时写入；PX: 毫秒级自动过期时间
# Value 必须为全局唯一随机 Token（如 UUID + 线程 ID），用于解锁时验明正身
SET lock:order:10086 "uuid-9f3a8c-thread-42" NX PX 30000
```

### 2. 解锁：Lua 脚本原子校验并删除

如果在业务代码里先 `GET` 比对 Token 再执行 `DEL`，两次请求之间可能因 GC 停顿导致锁刚好过期、被线程 B 重新拿到，此时线程 A 的 `DEL` 就会**误删线程 B 的锁**！必须用 Lua 脚本保证“校验 + 删除”在 Redis 单线程内原子执行：

```lua
-- KEYS[1]: 锁 Key；ARGV[1]: 当前持有者的唯一 Token
if redis.call("GET", KEYS[1]) == ARGV[1] then
    return redis.call("DEL", KEYS[1])
else
    return 0
end
```

---

## 锁超时未完成与 Watchdog 自动续期机制

即使正确加解锁，生产仍会遇到经典难题：**设了 30 秒 TTL，但业务因慢 SQL 或下游超时跑了 35 秒，第 30 秒锁提前释放，第二个并发请求冲进来导致共享资源被破坏。**

### 解决方案：Watchdog（看门狗）后台续期

以 Java **Redisson** 为代表的标准工程方案：
1. 加锁成功后，在客户端启动一个后台定时任务（Watchdog），默认每隔 `TTL / 3`（如 10 秒）检查当前业务线程是否仍持有锁。
2. 若业务尚未执行完毕，向 Redis 发送 Lua 脚本将锁 TTL 重置为 30 秒（同样必须校验 Token 匹配再 `PEXPIRE`）。
3. 若业务进程宕机或 OOM 崩溃，后台续期线程随进程消亡，锁会在 30 秒后自动过期释放，不会死锁。
4. 业务正常执行完毕后，在 `finally` 块中取消续期任务并原子释放锁。

### Redlock 多独立实例算法争议与生产取舍

在“主从异步复制”架构下，客户端在 Master 加锁成功，但命令尚未同步给从库时 Master 宕机；Sentinel 提拔从库为新主后，新主上没有这把锁，第二个客户端又能加锁成功。Redis 作者为此提出了 **Redlock**（部署 $N=5$ 个完全独立的无主从 Redis 实例，向全部 5 个实例并发加锁，在半数以上即 $\ge 3$ 个节点成功且总耗时小于 TTL 才算加锁成功）。

**分布式系统权威 Martin Kleppmann 与生产实践的共识与取舍**：
- Redlock 高度依赖各节点物理时钟单调性，且依然无法避免客户端长时间 GC 停顿导致的“伪持锁写资源”（必须配合底层存储的**单调递增 Fencing Token** 校验）。
- 运维 5 套独立 Redis 实例成本高、延迟翻倍，**95% 的业务并不需要 Redlock**。
- **生产选型建议**：
  - 允许极低概率锁失效（防重提交、定时任务去重、缓存重建互斥）→ **单主从/Cluster Redis + Watchdog + 下游数据库唯一索引/状态机幂等兜底**。
  - 强一致金融级互斥锁（绝对禁止双主）→ 改用基于 Raft/ZAB 强一致共识的 **etcd / ZooKeeper**（配合 Lease 租约与 Revision Fencing Token）。

---

## 高并发分布式限流：Lua 滑动窗口与令牌桶

借助 Redis + Lua 的原子性，可以在微服务网关或接口层实现精准的集群级限流。

### 方案 A：基于 `ZSet` 的精准滑动窗口限流

将每次请求的时间戳（毫秒）作为 score 和唯一成员写入 `ZSet`，每次请求先移除窗口外旧记录，再统计当前窗口内请求数：

```lua
-- KEYS[1]: 限流 Key (如 rl:api:login:uid1001)
-- ARGV[1]: 当前毫秒时间戳 now_ms
-- ARGV[2]: 窗口时长毫秒 window_ms (如 60000 = 1分钟)
-- ARGV[3]: 窗口最大允许次数 limit (如 100)
-- ARGV[4]: 唯一请求 ID (防同毫秒 member 覆盖)
local key = KEYS[1]
local now = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local req_id = ARGV[4]

redis.call("ZREMRANGEBYSCORE", key, 0, now - window)
local current = redis.call("ZCARD", key)
if current >= limit then
    return 0
end

redis.call("ZADD", key, now, now .. ":" .. req_id)
redis.call("PEXPIRE", key, window + 1000)
return 1
```

### 方案 B：基于 `Hash` 的令牌桶限流（更省内存，支持突发流量）

当单用户 QPS 阈值高达数万时，`ZSet` 会存储数万条成员占大量内存；此时应改用仅占 **2 个字段** 的令牌桶 Lua 脚本（记录上次刷新时间 `last_ts` 与剩余令牌数 `tokens`），按时间差惰性补充令牌，空间复杂度恒为 $O(1)$。

---

## Redis Stream 消息队列、消费者组与死信处理

相比旧版 `List`（不支持广播与 ACK）和 `Pub/Sub`（不持久化、离线必丢消息），**Redis 5.0+ 的 `Stream`** 提供了持久化日志、消费者组（Consumer Group）、Pending 待确认列表与故障转移能力，非常适合中小型异步任务队列。

```bash
# 1. 生产消息，使用 MAXLEN ~ 100000 近似裁剪防止队列无限膨胀打爆内存
XADD stream:orders MAXLEN ~ 100000 * order_id 9001 amount 19900

# 2. 创建消费者组（0 表示从头消费，$ 表示仅消费新消息；MKSTREAM 自动建流）
XGROUP CREATE stream:orders cg:billing 0 MKSTREAM

# 3. 消费者 worker-1 阻塞拉取 10 条未投递过的新消息（>）
XREADGROUP GROUP cg:billing worker-1 COUNT 10 BLOCK 5000 STREAMS stream:orders >

# 4. 业务处理成功后显式 ACK，消息从 PEL (Pending Entries List) 中移除
XACK stream:orders cg:billing 1733754200123-0

# 5. 巡检长时间未 ACK 的“卡死/崩溃消费者”滞留消息，并用 XAUTOCLAIM 转移给健康消费者（Redis 6.2+）
XPENDING stream:orders cg:billing - + 10
# 将空闲超过 60000ms 的未确认消息自动认领给 worker-2 重试
XAUTOCLAIM stream:orders cg:billing worker-2 60000 0-0 COUNT 10
```

### 死信队列（DLQ）处理规范

如果某条消息因脏数据反复消费失败，需结合 `XPENDING` 返回的 **已投递次数（delivery count）**：当重试次数超过阈值（如 `>= 5`）时，消费者将该消息写入独立死信流 `XADD stream:orders:dlq * ...`，触发监控告警人工介入，再对原消息执行 `XACK` 避免阻塞队列。

> **选型边界**：如果业务需要 TB 级磁盘堆积、严格全局顺序分区、海量订阅回溯或金融级零丢失，请直接使用 **Kafka / RocketMQ**，不要硬扛在纯内存的 Redis Stream 上。
