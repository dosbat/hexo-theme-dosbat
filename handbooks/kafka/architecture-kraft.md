![Apache Kafka KRaft 集群与分区副本 ISR 架构](/manual-assets/diagrams/kafka-kraft-architecture.svg)

Apache Kafka 早已超越传统消息队列的定位，演进为高吞吐、低延迟、可持久化重放的**分布式事件流平台（Event Streaming Platform）**。自 Kafka 3.3 正式生产就绪、Kafka 4.0 彻底移除 ZooKeeper 以来，**KRaft（Kafka Raft）模式**成为唯一的现代集群架构基石。理解 KRaft 元数据共识与 Partition/ISR 副本同步水位线，是保障生产集群零丢数、高可用与百万分区扩展的核心前提。

---

## 一、架构演进：为什么 KRaft 彻底取代 ZooKeeper

在早期的 ZooKeeper 模式下，集群元数据同时散落在 ZooKeeper 与 Active Controller 内存中，运维团队既要维护 Kafka 又要维护独立的 ZooKeeper 集群，且在分区数突破 20 万后暴露出严重瓶颈：

| 对比维度 | 旧架构（ZooKeeper 模式） | 现代架构（KRaft 模式，3.3+ 推荐 / 4.0 唯一） |
| :--- | :--- | :--- |
| **元数据存储** | 外部 ZooKeeper ZNode 树，双系统易出现元数据分歧 | 集群内置单分区事件日志 `__cluster_metadata`（基于 Raft 共识） |
| **Controller 切主耗时** | 新 Controller 需全量拉取 ZK 元数据重建状态，几十万分区时耗时数分钟 | Standby Controller 实时热同步内存状态，切主仅需 **毫秒~秒级** |
| **元数据下发机制** | Controller 通过 RPC 主动推送全量元数据，易引发广播风暴 | Broker 主动向 Active Controller 拉取增量 Fetch 变更，带宽极低 |
| **单集群分区上限** | 通常受限于 ~20 万 Partition | 轻松扩展至 **百万级（1M+）Partition** |
| **部署与安全运维** | 需维护两套集群、两套 SASL/TLS 安全体系与两套监控告警 | 单一 Kafka 进程体系，统一配置、统一安全认证与统一滚动升级 |

### KRaft 角色拓扑选择

KRaft 通过 `process.roles` 将节点划分为两种逻辑角色：

- **Combined 模式（`process.roles=broker,controller`）**：单个节点同时承担数据读写与元数据投票，适合开发测试、边缘集群或 3 节点中小规模生产环境（节省机器成本）。
- **Isolated 独立模式（生产大规模推荐）**：部署 **3 或 5 个专用 Controller 节点**（`process.roles=controller`，无需大磁盘，仅需低延迟 SSD 存放元数据日志）+ **N 个独立 Broker 节点**（`process.roles=broker`），彻底隔离业务高吞吐 I/O 对 Raft 心跳与选举的干扰。

> **生产踩坑**：Controller 节点数必须为**奇数（3 或 5）**，容忍故障数为 `(N - 1) / 2`。切勿在生产部署 2 个 Controller（挂 1 台即失去多数派，集群不可写元数据），也不要部署超过 7 个 Controller（Raft 多数派写入延迟反而升高）。

---

## 二、核心数据模型：Topic、Partition 与多副本拓扑

Kafka 将逻辑主题（Topic）水平切分为多个有序、不可变的追加日志——**Partition（分区）**，这是 Kafka 实现水平扩展与并行消费的最小物理单元：

1. **分区内严格有序，分区间无序**：每条写入分区的消息分配单调递增的 64 位整数 `Offset`。若业务要求同一订单的状态变更严格有序，必须将 `order_id` 作为消息 `Key`，确保路由至同一 Partition。
2. **多副本容灾（Replication Factor）**：生产环境核心 Topic 必须设置 `replication.factor = 3`。同一分区的 3 个副本分散在不同 Broker 甚至不同可用区（通过 `broker.rack=az-a` 开启机架感知副本放置）。
3. **Leader 与 Follower 分工**：
   - **Leader 副本**：唯一承接 Producer 写入与默认 Consumer 读取（Kafka 2.4+ 支持 `RackAwareReplicaSelector` 就近从同 AZ Follower 读取以节省跨可用区流量费）。
   - **Follower 副本**：纯被动角色，持续向 Leader 发起 `FetchRequest` 拉取最新消息日志，不直接对外提供写服务。

---

## 三、ISR 同步集合、HW/LEO 水位线与 Leader Epoch

Kafka 既不采用强一致性的同步全副本阻塞，也不采用完全异步的无保障复制，而是独创了 **ISR（In-Sync Replicas，同步副本集合）** 动态机制：

### 1. 关键概念精确定义

| 术语 | 全称与含义 | 生产关键影响 |
| :--- | :--- | :--- |
| **AR** | Assigned Replicas，分区分配的所有副本集合（`AR = ISR + OSR`） | 决定分区副本分布与磁盘占用 |
| **ISR** | In-Sync Replicas，与 Leader 保持同步的活跃副本集合（含 Leader 自身） | 只有 ISR 成员有资格在 Leader 宕机时竞选新主 |
| **OSR** | Out-of-Sync Replicas，因网络抖动、Full GC 或磁盘慢导致落后超时的副本 | 由 `replica.lag.time.max.ms`（默认 `30000ms`）判定剔除，追齐后自动回归 ISR |
| **LEO** | Log End Offset，当前副本本地日志下一条待写入消息的偏移量 | Leader 与各 Follower 各自维护本地 LEO |
| **HW** | High Watermark（高水位），等于 **ISR 中所有副本 LEO 的最小值** | **消费者可见性边界**：Consumer 只能消费 `< HW` 的已提交消息，确保不读到未同步的脏数据 |
| **LSO** | Last Stable Offset，开启事务（`read_committed`）时的可见边界 | 小于等于 HW，确保未提交或中止的事务消息对消费者不可见 |

### 2. Leader Epoch 根治旧版 HW 截断丢数问题

在早期 Kafka 0.11 之前，Follower 重启后直接按本地记录的旧 HW 截断日志，在多轮切主与网络分区场景下会导致**已确认数据丢失**或**主从日志分歧（Divergence）**。现代 Kafka 引入了 **Leader Epoch（单调递增的纪元号 + 该纪元起始 Offset）**：

- 每次选举新 Leader 时，Epoch 递增并写入 `leader-epoch-checkpoint` 文件。
- Follower 重启恢复时不再盲信本地 HW，而是向新 Leader 发送 `OffsetsForLeaderEpochRequest` 询问上一纪元的精确终点，按权威结果执行日志截断，彻底消除切主数据不一致。

---

## 四、生产高可用铁律与集群健康校验

为防止“脑裂抢主”或单点抖动导致数据丢失，Broker 端必须锁定以下三条高可用底线：

```properties
# /etc/kafka/server.properties 核心高可用基线
default.replication.factor=3
min.insync.replicas=2
unclean.leader.election.enable=false   # 严禁 OSR 落后副本强行抢主，宁可短暂停写也不丢已确认数据
auto.create.topics.enable=false        # 禁止客户端拼错 Topic 名自动建出 1 分区 1 副本垃圾 Topic
replica.lag.time.max.ms=30000          # Follower 超过 30 秒未追上最新 LEO 则移出 ISR
broker.rack=az-a                       # 开启机架/可用区感知，确保 3 副本跨 AZ 打散
```

### 验证 KRaft Quorum 与分区 ISR 状态

```bash
# 1. 查看 KRaft Controller Quorum 选主状态与所有 Voter 同步延迟（Lag 应为 0）
kafka-metadata-quorum.sh --bootstrap-server 10.0.1.11:9092 describe --status
kafka-metadata-quorum.sh --bootstrap-server 10.0.1.11:9092 describe --replication

# 2. 检查指定 Topic 的 Leader 分布、Replicas 与 Isr 集合是否健康
kafka-topics.sh --bootstrap-server 10.0.1.11:9092 --describe --topic orders

# 3. 一键扫描全集群是否存在副本不足（URP）或无 Leader（Offline）的异常分区
kafka-topics.sh --bootstrap-server 10.0.1.11:9092 --describe --under-replicated-partitions
kafka-topics.sh --bootstrap-server 10.0.1.11:9092 --describe --unavailable-partitions
```
