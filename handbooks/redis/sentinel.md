![Redis 主从复制与哨兵多节点高可用架构](/manual-assets/diagrams/redis-replication-sentinel.svg)

单纯的主从复制在 Master 宕机后需要人工介入执行 `REPLICAOF NO ONE` 提拔从库并修改业务连接地址，无法满足 7×24 高可用 SLA。**Redis Sentinel（哨兵模式）**是官方提供的高可用监控与自动故障转移系统，具备**持续健康监控、事件通知、自动故障转移（Failover）与客户端服务发现**四大能力。

---

## 哨兵集群架构设计与奇数节点原则

生产环境严禁部署单节点哨兵（自身会成为单点）或偶数节点哨兵，必须将 **3 个或 5 个独立 Sentinel 进程分散部署在 3/5 台不同物理机或不同可用区（AZ）**，且不要与 Redis 数据节点耦合在单一宿主机上：

- **3 节点 Sentinel**：容忍 1 个哨兵节点故障（多数派 = 2）。
- **5 节点 Sentinel**：容忍 2 个哨兵节点故障（多数派 = 3）。
- **`quorum` 参数含义**：判定 Master 进入“客观下线（ODOWN）”所需的最小同意哨兵数，通常设为 `N/2 + 1`（3 节点配 `2`，5 节点配 `3`）。注意：真正执行故障转移的 Leader 选举**始终要求严格超过半数哨兵投票**，即 $\max(\text{quorum}, \lfloor N/2 \rfloor + 1)$。

### 生产标准 `sentinel.conf` 配置

```conf
# 绑定内网地址并开启保护模式（切勿暴露公网）
bind 10.0.0.21 127.0.0.1
port 26379
daemonize yes
pidfile /var/run/redis-sentinel.pid
logfile "/var/log/redis/sentinel.log"
dir /var/lib/redis-sentinel

# 监控名为 mymaster 的主节点，quorum = 2（适用于 3 哨兵集群）
sentinel monitor mymaster 10.0.0.11 6379 2
# 主从节点认证密码（必须与 redis.conf 的 requirepass/masterauth 一致）
sentinel auth-pass mymaster YourStrongProdPassword!

# 判定主观下线（SDOWN）的无响应超时毫秒数（生产建议 5000~10000ms，避免 GC/短暂抖动误切）
sentinel down-after-milliseconds mymaster 5000

# 故障转移期间同时向新 Master 发起全量同步的从库数量（设为 1 防止并发同步打爆新主网卡）
sentinel parallel-syncs mymaster 1

# 整个故障转移的超时时间（毫秒）
sentinel failover-timeout mymaster 180000

# 禁止运行时通过 SENTINEL SET 修改通知脚本（安全加固）
sentinel deny-scripts-reconfig yes
```

启动所有 3 个哨兵节点后，可通过命令行验证拓扑自动发现状态：

```bash
redis-sentinel /etc/redis/sentinel.conf

# 检查哨兵对主节点、从节点及其他哨兵的感知状态
redis-cli -h 10.0.0.21 -p 26379 SENTINEL master mymaster
redis-cli -h 10.0.0.21 -p 26379 SENTINEL replicas mymaster
redis-cli -h 10.0.0.21 -p 26379 SENTINEL sentinels mymaster
```

---

## 故障检测、Raft Leader 选举与四步选主规则

当 Master 发生宕机或网络隔离时，Sentinel 严格按以下状态机推进自动故障转移：

1. **主观下线（SDOWN）**：每个 Sentinel 每秒向所有 Master/Replica/其他 Sentinel 发送 `PING`。若某 Sentinel 连续 `down-after-milliseconds`（如 5000ms）未收到主节点有效回复，即单方面标记该主节点为 `SDOWN`。
2. **客观下线（ODOWN）**：该 Sentinel 立即向集群内其他哨兵广播 `SENTINEL is-master-down-by-addr` 询问确认。当同意 Master 已下线的哨兵数量 $\ge \text{quorum}$ 时，Master 被正式认定为 `ODOWN`。
3. **Raft 算法选举 Leader Sentinel**：只有**一个**哨兵负责执行故障转移。发起方将配置纪元（`epoch`）加 1 并广播拉票；每个哨兵在同一纪元内仅能投出**一票**（先到先得）。获得 $\ge \max(\text{quorum}, \lfloor N/2 \rfloor + 1)$ 票的哨兵当选 Leader。
4. **四步打分规则选拔新 Master**：Leader 首先过滤掉已下线、5 秒内未回复 `INFO` 以及与旧主失联过久（`> 10 * down-after-milliseconds`）的不健康从库，然后按严格优先级逐级筛选：
   - **第 1 顺位 — `replica-priority` 最小者胜出**：配置值越小优先级越高（默认 100；配置为 `0` 表示**永不参与选主**，适合专职冷备或低配异地从库）。
   - **第 2 顺位 — 复制偏移量 `offset` 最大者胜出**：保留最多最新写入数据，最小化切换丢失量。
   - **第 3 顺位 — 运行 ID `runid` 字典序最小者胜出**：确保平局时结果唯一确定。
5. **切换与重配置**：Leader 向获胜从库发送 `REPLICAOF NO ONE` 晋升为新 Master，向其余从库下发新 `REPLICAOF`，通过 Pub/Sub 频道 `+switch-master` 推送变更给客户端，并在旧主恢复后自动将其降级为新主的从库。

---

## 核心防护：脑裂（Split-Brain）导致数据丢失治理

**脑裂故障场景**：旧 Master 所在机房发生单向网络分区（旧主进程本身存活，但与哨兵和从库全部失联）。哨兵在 5 秒后将某从库提拔为新 Master；但在客户端尚未感知切换的窗口期内，老连接仍在持续往**孤立的旧 Master**写入数据。当网络恢复后，哨兵将旧主降级为新主的从库，旧主清空本地数据执行全量同步——**分区期间写入旧主的全部数据永久丢失！**

### 生产必配防脑裂双参数（写入所有 Redis 数据节点的 `redis.conf`）

```conf
# 主节点至少要有 1 个健康从库保持在线，否则拒绝接收客户端写命令
min-replicas-to-write 1

# 从库最后一次 ACK 心跳延迟必须 <= 10 秒，否则不计入健康从库数量
min-replicas-max-lag 10
```

**工作原理**：一旦旧 Master 与所有从库失联超过 10 秒，健康从库数跌破 `1`，旧 Master 会立刻拒绝写入并向客户端报错：
`NOREPLICAS Not enough good replicas to write.`
从而把脑裂数据丢失窗口从“无上限”严格压缩到最多 10 秒以内（配合 `down-after-milliseconds 5000` 可将丢失窗口降至极低）。

> **权衡提醒**：在一主一从架构下开启 `min-replicas-to-write 1` 后，若**唯一从库宕机**，主库也会拒绝写入（宁停写不丢数）。因此生产高可用集群**标准拓扑为“1 主 2 从 + 3 哨兵”**，确保挂掉 1 台从库时仍满足健康从库数 $\ge 1$。

---

## 客户端 SDK 动态发现与生产演练

客户端绝对不能把当前 Master IP 写死在配置文件中，而应配置全部 Sentinel 节点地址与 `masterName`，由 SDK 自动完成主节点发现与 `+switch-master` 事件订阅：

```go
rdb := redis.NewFailoverClient(&redis.FailoverOptions{
    MasterName:       "mymaster",
    SentinelAddrs:    []string{"10.0.0.21:26379", "10.0.0.22:26379", "10.0.0.23:26379"},
    Password:         "YourStrongProdPassword!",
    SentinelPassword: "", // 若哨兵也配了密码需同步填写
    DialTimeout:      2 * time.Second,
    ReadTimeout:      1 * time.Second,
    WriteTimeout:     1 * time.Second,
    RouteByLatency:   false,
})
```

### 上线前必做的故障演练命令

```bash
# 方式一：主动触发优雅主从切换（零停机验证客户端重连能力）
redis-cli -h 10.0.0.21 -p 26379 SENTINEL failover mymaster

# 方式二：在旧主节点模拟进程假死 30 秒，验证真实超时切换与防脑裂拒绝写入
redis-cli -h 10.0.0.11 -p 6379 DEBUG SLEEP 30
```
