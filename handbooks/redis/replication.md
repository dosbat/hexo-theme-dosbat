![Redis 主从复制与哨兵多节点高可用架构](/manual-assets/diagrams/redis-replication-sentinel.svg)

单点 Redis 一旦宿主机宕机或磁盘损坏将导致服务完全不可用。主从复制（Replication）是 Redis **高可用、数据冷备、读流量水平扩展**的基石，支持一主多从与树状级联拓扑。

---

## 主从复制建立全流程与 `PSYNC` 协议

在从库执行 `REPLICAOF <master_ip> <master_port>`（Redis 5.0 之前为 `SLAVEOF`）或在 `redis.conf` 中静态配置后，主从节点通过以下三个阶段完成数据同步：

1. **建连与认证阶段**：从库保存主库地址，与主库建立 TCP 长连接，发送 `PING` 探测连通性，并通过 `AUTH`（对应 `masterauth`）验证密码，最后通过 `REPLCONF listening-port` 告知自身端口。
2. **首次全量同步（Full Resynchronization）**：
   - 从库发送 `PSYNC ? -1` 请求同步（`?` 表示未知 `replid`，`-1` 表示尚未拥有偏移量）。
   - 主库回复 `+FULLRESYNC <replid> <offset>`，随即执行 `BGSAVE` 生成当前内存快照 RDB，并将 RDB 生成及传输期间新增的写命令缓存在专属的 `client-output-buffer`（复制缓冲区）中。
   - 主库将 RDB 发送给从库；从库清空旧数据并加载 RDB；随后主库将复制缓冲区中积压的增量写命令刷给从库重放。
3. **持续命令传播阶段**：全量同步完成后，主从维持长连接。主库每执行一条写命令，便异步传播给所有从库，双方各自推进复制偏移量 `offset`，并通过默认每秒一次的 `REPLCONF ACK <offset>` 心跳检测断线与延迟。

### `replid` 与 `offset` 的关键作用

- **`replid`（40 位十六进制复制数据集 ID）**：标识主库的数据集谱系。Redis 4.0+ 同时维护 `replid` 和 `replid2`（记录切换前原主库的 ID），支持主从切换后其余从库直接对接新主库进行**增量同步**而非重新全量同步。
- **`offset`（全局字节偏移量）**：主库每向从库传播 $N$ 字节命令，主库 `master_repl_offset` 加 $N$；从库收到并执行后，自身 `slave_repl_offset` 加 $N$。两者之差即为实时的**主从复制延迟（字节维度）**。

---

## 断线重连：环形缓冲区与部分增量同步

网络闪断恢复后，如果每次都重新触发全量 RDB 同步，主库将因频繁 `fork()` 与千兆带宽打满而雪崩。Redis 2.8+ 引入了基于**复制积压缓冲区（`repl_backlog_buffer`）**的部分重同步（Partial Resynchronization）：

- 主库在内存中维护一个定长环形字节数组（默认仅 `1mb`，生产极度偏小！），持续写入最近传播的所有写命令。
- 从库重连后发送 `PSYNC <master_replid> <last_offset>`。
- 主库校验 `replid` 匹配且 `last_offset` 仍位于环形缓冲区未覆盖区间内，则直接回复 `+CONTINUE`，只下发断线期间缺失的增量命令；若已被新写入覆盖，则被迫退化为 `+FULLRESYNC`。

### 环形缓冲区大小计算公式

$$\text{repl\_backlog\_size} \ge \text{平均每秒写入字节数} \times \text{允许断线恢复最大秒数} \times 2$$

例如主库峰值每秒写入 2MB，希望容忍 60 秒网络闪断或重启维护，则 `repl_backlog_size` 至少应配置为 `256mb`（生产高写库建议 `256mb ~ 512mb`）。

---

## 生产关键参数调优：无盘复制与防复制风暴

```conf
# ===== 主库与从库通用安全与复制基础配置 =====
# 若主库启用了 requirepass，主从两端都建议配置 masterauth（方便故障切换后原主变从）
masterauth "YourStrongProdPassword!"
# 强制从库只读，杜绝业务误写从库造成主从数据永久分裂
replica-read-only yes

# ===== 1. 复制积压缓冲区（核心防全量同步） =====
repl-backlog-size 256mb
# 所有从库断开后保留积压缓冲区的时间（秒），默认 3600
repl-backlog-ttl 3600

# ===== 2. 无盘复制（适用于慢磁盘 + 万兆内网场景） =====
# 开启后主库直接通过 Socket 流式把 RDB 传给从库，不再落盘主库磁盘，减轻主库 I/O 压力
repl-diskless-sync yes
# 等待更多从库连入一起并行传输的延迟秒数
repl-diskless-sync-delay 5

# ===== 3. 客户端输出缓冲区限制（极其重要！防复制死循环风暴） =====
# 默认 hard=256mb soft=64mb 60s 在高写流量全量同步期间极易触发断开 -> 重连 -> 再次全量同步的死循环！
client-output-buffer-limit replica 512mb 256mb 120

# 复制超时时间（默认 60s，大实例 RDB 加载较慢时建议调大至 120s）
repl-timeout 120
```

---

## 树状级联拓扑与读写分离实战

当单个主库下挂载超过 3~5 个从库时，一旦发生主库重启或网络抖动，所有从库同时发起全量同步会瞬间打爆主库网卡和 CPU。此时应采用**主 → 从 → 从（树状级联）**结构分担同步压力：

```bash
# Node-A (10.0.0.11:6379) 为 Master
# Node-B (10.0.0.12:6379) 直接复制 Master
redis-cli -h 10.0.0.12 -p 6379 REPLICAOF 10.0.0.11 6379

# Node-C (10.0.0.13:6379) 级联复制 Node-B，减轻 Master 网络出带宽压力
redis-cli -h 10.0.0.13 -p 6379 REPLICAOF 10.0.0.12 6379

# 在 Master 上实时检查所有从库状态与复制偏移量差（lag 应为 0 或 1 秒）
redis-cli -h 10.0.0.11 -p 6379 INFO replication
```

`INFO replication` 核心关注字段解读：

```text
role:master
connected_slaves:1
slave0:ip=10.0.0.12,port=6379,state=online,offset=984521034,lag=0
master_replid:8f3c7e9a2d1b...
master_repl_offset:984521034
repl_backlog_active:1
repl_backlog_size:268435456
```

### 读写分离生产避坑要点

1. **主从复制延迟导致的“写后读不到”**：Redis 复制默认是**异步**的，对强一致读路径（如刚提交订单立刻查详情、登录鉴权态）必须强制路由至 Master，仅将报表、商品列表、Feed 流等允许毫秒级最终一致的读流量切往从库。
2. **过期 Key 与不可用从库剔除**：当从库与主库失联超过 `repl-timeout` 或正处于全量 RDB 加载期间，配置 `replica-serve-stale-data no` 可令从库对读请求返回错误，促使客户端代理自动剔除陈旧从库；若更看重容忍旧数据的可用性则保留默认 `yes`。
3. **跨机房复制带宽评估**：跨 AZ/跨地域部署只读从库时，务必监控出网流量与 `lag` 延迟，并结合 `repl-disable-tcp-nodelay yes` 合并小包，降低广域网带宽消耗（代价是增加约 40ms 延迟）。
4. **严格校验 `WAIT` 命令的局限性**：部分业务尝试通过 `WAIT numreplicas timeout` 等待至少 $N$ 个从库确认写入来模拟半同步，但需注意 `WAIT` **不能**将 Redis 变为强一致系统——如果在 `WAIT` 超时前主库已写入成功，主库仍保留该数据，且网络分区期间同样无法替代 Raft/Paxos 共识协议。

### 主从日常运维检查表

| 检查项 | 巡检命令 / 字段 | 健康基线 |
| :--- | :--- | :--- |
| 复制链路状态 | 从库 `INFO replication` → `master_link_status` | 必须为 `up` |
| 主从心跳延迟 | 主库 `INFO replication` → `slaveN` 中的 `lag` | `0 ~ 1` 秒 |
| 复制偏移量差 | `master_repl_offset - slave_offset` | 常态 `< 10MB` |
| 全量同步次数 | 主库 `INFO stats` → `sync_full` | 稳定运行期间不应持续自增 |
| 部分重同步失败 | 主库 `INFO stats` → `sync_partial_err` | 持续增长则需立刻扩容 `repl-backlog-size` |
