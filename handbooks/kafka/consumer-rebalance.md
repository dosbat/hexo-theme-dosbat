![Kafka 消费者组分区分配与增量 Rebalance 流程](/manual-assets/diagrams/kafka-consumer-rebalance.svg)

在 Kafka 中，消费端的并发扩展、消息防丢防重以及线上稳定性，全部围绕 **Consumer Group（消费者组）**、**Offset 提交语义** 与 **Rebalance（重平衡）** 三大机制展开。线上最常见的故障——消费积压雪崩、反复重复消费、发布滚动重启引发全链路抖动——几乎都源于对消费者组心跳模型与重平衡协议的理解偏差。

---

## 一、消费者组分区独占模型与 Group Coordinator

1. **核心铁律**：**同一个 Consumer Group 内，1 个 Partition 在同一时刻只能被 1 个 Consumer 实例独占消费**；不同 Consumer Group 之间互不干扰，各自维护独立的消费位移（实现发布/订阅广播模式）。
2. **并发上限**：同组内的消费者实例数（或并发线程数）**超过 Topic 分区数时，多余的消费者将永久空闲（Idle）**。因此规划 Topic 分区数时需提前预留未来高峰期的消费并发度（如 12/24/36 分区）。
3. **Group Coordinator 定位**：每个消费者组由集群中某一台 Broker 担任协调者，算法为 `Math.abs(group.id.hashCode()) % 50` 对应的 `__consumer_offsets` 分区 Leader 所在 Broker。Coordinator 负责成员心跳探活、分发分区分配方案与持久化 Offset。

---

## 二、Offset 提交机制：防丢、防重与幂等设计

Kafka 将消费者组的位移以 KV 消息形式存储在内部 Topic `__consumer_offsets`（默认 50 分区、压缩策略 `compact`）。提交时机直接决定消息是“丢了”还是“重了”：

| 提交模式 | 行为逻辑 | 风险与适用场景 |
| :--- | :--- | :--- |
| **自动提交（`enable.auto.commit=true`）** | 每隔 `auto.commit.interval.ms`（默认 5s）在下次 `poll()` 时自动提交**上次拉取的最大 Offset** | 若业务在异步线程池处理尚未落库就自动提交了 Offset，进程崩溃即**丢消息**；生产核心业务**禁止开启** |
| **手动先提交后处理** | `commitSync()` 后再写数据库 | 写库失败或崩溃直接**丢消息**（At-Most-Once），仅限非关键日志 |
| **手动先处理后提交（生产标准）** | 业务落库成功后调用 `commitAsync()`，配合 `onPartitionsRevoked` 与停机钩子调用 `commitSync()` 兜底 | 极端情况（落库成功但提交 Offset 前进程被杀）会产生少量**重复消息**（At-Least-Once），下游必须做**业务幂等（唯一索引 / 分布式锁 / 状态机）** |

> **生产踩坑**：切勿在消费循环里每消费 1 条消息就调用一次 `commitSync()`，同步提交会阻塞网络往返，吞吐会从数万 TPS 暴跌至几百 TPS。正确姿势是**按批处理完 `poll()` 返回的记录后整批提交**，常态用 `commitAsync()`，仅在 Rebalance 监听器 `onPartitionsRevoked()` 和优雅停机 `finally` 块中执行 `commitSync()`。

---

## 三、Rebalance 重平衡风暴治理与 KIP-848 演进

当组内有新实例上线、旧实例宕机/滚动发布、订阅 Topic 扩分区，或消费者处理超时被 Coordinator 踢出时，会触发 **Rebalance**。

### 1. 分区分配策略对比

| 策略类名 | 协议类型 | 特点与生产建议 |
| :--- | :--- | :--- |
| `RangeAssignor`（旧默认） | Eager（全局 STW） | 按 Topic 连续切分，多 Topic 订阅时头部消费者负载严重倾斜；**不推荐** |
| `RoundRobinAssignor` | Eager（全局 STW） | 轮询均匀，但每次 Rebalance 触发全员吊销暂停消费 |
| **`CooperativeStickyAssignor`** | **Cooperative（增量）** | **Kafka 3.x 生产首选**：两阶段增量重平衡，仅吊销需要迁移的少量分区，其余分区全程不中断消费，彻底消除全局 STW |
| **KIP-848 新协议（`group.protocol=consumer`）** | 服务端无锁异步 | Kafka 3.7 预览 / **4.0 正式默认**：将分配计算下沉至 Broker 端 Coordinator，单成员变更毫秒级收敛，彻底终结客户端 Rebalance 风暴 |

### 2. 防止 Rebalance 风暴的四大关键参数

生产中 90% 的“活生生被踢出组引发连环 Rebalance”都是因为**单批业务处理时间超过了 `max.poll.interval.ms`**（心跳线程虽然活着，但主线程太久没调下一次 `poll()`）：

```properties
# 生产级消费者防 Rebalance 风暴基线配置
enable.auto.commit=false
auto.offset.reset=latest
partition.assignment.strategy=org.apache.kafka.clients.consumer.CooperativeStickyAssignor

# 1. 心跳探活参数（独立后台心跳线程维护）
session.timeout.ms=45000          # 容忍短时网络抖动与 GC
heartbeat.interval.ms=3000        # 建议设为 session.timeout.ms 的 1/10 ~ 1/3

# 2. 业务处理超时保护（最核心！确保 单条耗时 × max.poll.records << max.poll.interval.ms）
max.poll.records=200              # 下游写 DB/调 RPC 较慢时务必调小（如 50~200）
max.poll.interval.ms=300000       # 单批最大处理时长 5 分钟

# 3. 静态成员（K8s StatefulSet / 物理机固定节点强烈推荐）
# 在 session.timeout.ms 内完成滚动重启，不触发任何 Rebalance！
group.instance.id=order-consumer-pod-0
```

---

## 四、消费积压（Lag）治理实战策略

当监控告警某个消费者组 Lag 持续攀升时，按以下优先级快速排查与止血：

1. **先查瓶颈在“拉取”还是“业务处理”**：若消费线程 CPU 很低但大量阻塞在下游 MySQL 慢 SQL 或第三方 HTTP 超时，盲目扩容消费者会直接打垮下游数据库。应先优化下游批量写入（`INSERT ... VALUES (...),(...)`）或增加本地异步批处理。
2. **水平扩容消费者至分区上限**：若当前实例数 `< 分区数`，直接扩容 Pod/进程至等于分区数。
3. **突破分区上限的紧急泄洪方案**：若实例数已等于分区数但仍积压数千万条且无法直接改下游逻辑，可临时新建一个 **多分区中转 Topic（如 30 分区）**，用轻量级转发消费者快速把原 Topic 积压消息透传到中转 Topic，再拉起 30 个业务消费者并发消化。

### 消费者组状态与 Lag 实时观测命令

```bash
# 查看指定消费组各分区 CURRENT-OFFSET、LOG-END-OFFSET、LAG 及所在客户端 IP
kafka-consumer-groups.sh --bootstrap-server 10.0.1.11:9092 \
  --describe --group order-service-group

# 查看消费组当前状态（Stable / PreparingRebalance / CompletingRebalance / Empty）
kafka-consumer-groups.sh --bootstrap-server 10.0.1.11:9092 \
  --describe --group order-service-group --state
```
