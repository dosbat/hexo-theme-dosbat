![Redis Cluster 多节点 16384 槽位分片拓扑](/manual-assets/diagrams/redis-cluster-topology.svg)

哨兵模式解决了高可用问题，但所有写入和内存容量仍然受限于**单个 Master 实例**（单机建议上限 10~16GB、单核写入上限约 8~10 万 QPS）。当数据规模达到数十 GB 至 TB 级，或需要数十万级写吞吐时，必须引入官方去中心化分布式方案 **Redis Cluster**。

---

## 16384 Hash Slot 分片原理与设计哲学

Redis Cluster 摒弃了一致性哈希环，采用固定 **16384（$2^{14}$）个哈希槽（Hash Slot）**作为数据路由与迁移的最小调度单位。每个 Key 通过以下公式映射到唯一槽位：

$$\text{slot} = \text{CRC16}(\text{key}) \bmod 16384$$

### 经典面试与架构追问：为什么是 16384 而不是 65536？

1. **Gossip 心跳包体积约束**：Cluster 节点每秒通过 Gossip 协议互发 `PING/PONG` 心跳，消息头携带一个 `myslots` 位图表示当前节点负责哪些槽位。16384 个槽位的位图仅占 $16384 / 8 = \mathbf{2\text{KB}}$；若设为 65536 则每次心跳光位图就要占 **8KB**，在大集群下会严重浪费内网带宽。
2. **集群推荐节点规模上限**：官方建议单个 Redis Cluster 主节点数量不超过 **1000 个**（Gossip 同步开销随节点数增长），16384 个槽位足以保证上百个分片平滑均匀分配与精细迁移。
3. **压缩率更高**：节点少于 1000 时，16384 位图中的连续位段更易于压缩传输。

---

## 最小生产集群部署：3 主 3 从（6 节点）

为了满足集群内部故障转移的多数派投票要求（超过半数主节点在线），最小生产 Redis Cluster 必须包含 **3 个主分片 + 3 个从副本（共 6 个节点）**，并跨物理机/可用区反亲和部署（同一分片的主与从**严禁**落在同一宿主机）。

### 节点核心 `redis.conf` 配置

```conf
port 7001
cluster-enabled yes
cluster-config-file nodes-7001.conf
cluster-node-timeout 15000

# 极其关键的生产避坑参数！
# 默认 yes：只要有任意 1 个槽位（比如某个主从同时宕机）不可用，整个集群拒绝所有读写！
# 生产绝大多数业务应设为 no：允许其余完好的 10000+ 槽位继续提供服务，防止局部故障扩散为全站宕机
cluster-require-full-coverage no

# 启用混合持久化与认证
appendonly yes
aof-use-rdb-preamble yes
requirepass "ClusterStrongPass!"
masterauth "ClusterStrongPass!"
```

### 一键初始化 3 主 3 从集群（Redis 5.0+）

> **端口开放提醒**：除了业务端口（如 `7001`），Cluster 节点间 Gossip 通信强制使用 **业务端口 + 10000**（即 `17001`），防火墙与安全组必须同时放行两段端口！

```bash
# --cluster-replicas 1 表示为每个主节点自动分配 1 个从节点（前 3 个为主，后 3 个为从）
redis-cli -a 'ClusterStrongPass!' --cluster create \
  10.0.1.11:7001 10.0.1.12:7002 10.0.1.13:7003 \
  10.0.1.14:7004 10.0.1.15:7005 10.0.1.16:7006 \
  --cluster-replicas 1

# 检查集群健康状态、槽位分布与主从拓扑
redis-cli -a 'ClusterStrongPass!' --cluster check 10.0.1.11:7001
redis-cli -a 'ClusterStrongPass!' -c -h 10.0.1.11 -p 7001 CLUSTER INFO
redis-cli -a 'ClusterStrongPass!' -c -h 10.0.1.11 -p 7001 CLUSTER NODES
```

---

## Gossip 路由与 `MOVED` / `ASK` 重定向机制

Cluster 是**无中心代理（Smart Client）**架构：客户端直连任意节点，本地缓存一份 `slot -> node` 路由表，正常请求仅需 **1 次 RTT** 即可直达目标主分片。当集群发生槽位迁移或主从切换时，通过两种重定向协议自愈：

| 重定向类型 | 触发时机 | 响应格式 | 客户端处理动作 |
| :--- | :--- | :--- | :--- |
| **`MOVED`** | 该槽位已**永久归属**另一个节点 | `-MOVED 8842 10.0.1.12:7002` | **更新本地槽位缓存表**，并向新节点重发命令 |
| **`ASK`** | 该槽位**正在在线迁移中**，该 Key 已被迁走 | `-ASK 8842 10.0.1.17:7007` | **不更新**本地路由表；仅对本次请求先发 `ASKING` 再发原命令至目标节点 |

---

## 多键命令跨槽报错与 `{HashTag}` 解决方案

Redis Cluster 禁止一条命令同时操作分布在不同槽位上的多个 Key（如 `MGET k1 k2`、`SUNION`、事务 `MULTI` 及 Lua 脚本），否则立即报错：
`CROSSSLOT Keys in request don't hash to the same slot`

### 使用 `{HashTag}` 强制同槽路由

Redis 计算 `CRC16` 时，如果 Key 中包含成对的花括号 `{...}` 且中间非空，则**仅对第一个 `{}` 内的子串**计算哈希值：

```bash
# 同一用户的订单、余额、优惠券全部落入相同槽位，支持 MGET 与 Lua 原子脚本
MSET "{user:10086}:profile" "{...}" "{user:10086}:balance" "500"
MGET "{user:10086}:profile" "{user:10086}:balance"

# 验证两个 Key 计算出的槽位完全一致
CLUSTER KEYSLOT "{user:10086}:profile"
CLUSTER KEYSLOT "{user:10086}:balance"
```

> **数据倾斜警告**：严禁滥用粗粒度 `{HashTag}`（例如把所有商品都写成 `{product}:1001`、`{product}:1002`），否则全库数据都会挤进**同一个槽位和单个物理节点**，彻底丧失分片意义并引发单节点 OOM！

---

## 在线平滑扩容（加主从 + 迁移槽位）与故障转移

在线扩容无需停服，标准四步操作如下：

```bash
# 1. 向集群加入新主节点（10.0.1.17:7007）
redis-cli -a 'ClusterStrongPass!' --cluster add-node 10.0.1.17:7007 10.0.1.11:7001

# 2. 为新主节点挂载专属从节点（10.0.1.18:7008，需先查到新主的 master-id）
NEW_MASTER_ID=$(redis-cli -a 'ClusterStrongPass!' -h 10.0.1.17 -p 7007 CLUSTER MYID)
redis-cli -a 'ClusterStrongPass!' --cluster add-node 10.0.1.18:7008 10.0.1.11:7001 \
  --cluster-slave --cluster-master-id "${NEW_MASTER_ID}"

# 3. 在线迁移槽位（例如将 4096 个槽位从现有主节点均匀迁入新主节点）
redis-cli -a 'ClusterStrongPass!' --cluster reshard 10.0.1.11:7001 \
  --cluster-from all \
  --cluster-to "${NEW_MASTER_ID}" \
  --cluster-slots 4096 \
  --cluster-yes

# 4. 扩容后检查集群均衡度（也可用 --cluster rebalance 自动微调）
redis-cli -a 'ClusterStrongPass!' --cluster check 10.0.1.11:7001
```

### 扩容与运维避坑清单

- **缩容必须先迁空槽位再 `del-node`**：直接删除仍持有槽位的主节点会导致部分槽位丢失。
- **迁移前先清理 BigKey**：`MIGRATE` 命令迁移单个超大 Key（如几百 MB Hash）时会长时间阻塞源/目标节点主线程，可能触发 `cluster-node-timeout` 误判节点宕机。
- **自动故障转移与脑裂**：Cluster 内部自带类似 Sentinel 的 PFAIL（疑似下线）→ FAIL（确定下线）机制，由存活主节点投票选举故障主的从库晋升。由于客户端不经哨兵，应用需使用支持 Cluster 拓扑刷新的官方 SDK（如 Go `NewClusterClient`、Java Lettuce/Redisson）。
