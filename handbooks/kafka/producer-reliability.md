生产环境中“消息丢了”“消息重复乱序”“生产者内存溢出 OOM”或“吞吐上不去”九成源于对 `KafkaProducer` 发送链路与核心参数的误配。Producer 并非同步直连发送，而是由 **业务主线程（拦截器 → 序列化 → 分区器 → 写入 `RecordAccumulator` 内存批缓冲）** 与 **后台 `Sender` I/O 线程（按 Broker 聚合打包 → 压缩 → 异步网络发送 → 回调确认）** 协同工作。

---

## 一、零丢数铁律：`acks` 与 `min.insync.replicas` 黄金组合

决定消息可靠性的核心在于 Producer 的 `acks` 与 Broker/Topic 端的 `min.insync.replicas` 配合：

| `acks` 值 | 确认机制 | 吞吐/延迟 | 可靠性结论 |
| :--- | :--- | :--- | :--- |
| **`acks=0`** | 发完即忘，不等任何 Broker 响应 | 最高 / 最低 | 网络抖动或 Broker 宕机必丢数，仅限可丢弃的监控打点 |
| **`acks=1`** | Leader 写入本地 Page Cache 即返回成功 | 高 / 低 | 若 Follower 未拉取前 Leader 宕机，**已确认消息将永久丢失** |
| **`acks=all`（`-1`）** | Leader 写入且 **ISR 中所有副本均同步完成** 后才返回 | 中 / 略高 | 配合 `min.insync.replicas=2` + `RF=3` 实现**生产零丢数** |

> **生产踩坑**：只设 `acks=all` 而把 `min.insync.replicas` 保持默认值 `1`，在 2 台 Follower 宕机导致 ISR 只剩 Leader 自己时，`acks=all` 会退化成 `acks=1`！生产核心业务必须锁定 **`replication.factor=3` + `min.insync.replicas=2` + `acks=all` + `unclean.leader.election.enable=false`**。

---

## 二、幂等性（Idempotence）与跨分区事务（EOS）

### 1. 幂等生产者（Kafka 3.0+ 默认开启）

网络闪断导致 Broker 已落盘但 ACK 丢失时，Producer 自动重试会写入重复消息。开启 `enable.idempotence=true` 后，Broker 为每个 Producer 实例分配全局唯一 **PID（Producer ID）**，并对每个 `<PID, Partition>` 维护单调递增的 **Sequence Number**：

- 若 Broker 收到 `seq <= lastSeq`，直接丢弃并返回成功（**精准去重**）。
- 若收到 `seq > lastSeq + 1`，返回 `OutOfOrderSequenceException`（**严格保序**）。
- **强制约束**：开启幂等性必须满足 `acks=all`、`retries > 0` 且 `max.in.flight.requests.per.connection <= 5`（默认 `5` 已可在保持高吞吐的同时通过 Broker 端 5 个滑窗槽位实现严格保序，无须降为 `1`）。

### 2. 跨分区事务（Exactly-Once Semantics, EOS）

单分区幂等性无法保证“同时向 Topic A 与 Topic B 写入，或者读-处理-写（Consume-Transform-Produce）场景下原子提交”。开启事务需配置全局唯一且稳定的 `transactional.id`：

- **写侧**：通过 `Transaction Coordinator`（位于 `__transaction_state` 分区 Leader）执行两阶段提交（2PC），写入 `COMMIT` 或 `ABORT` 控制标记。
- **读侧**：下游消费者**必须**配置 `isolation.level=read_committed`（默认 `read_uncommitted` 会读到未提交甚至已回滚的脏数据！）。

---

## 三、吞吐压榨：批量攒批、压缩算法与内存背压

Kafka 高吞吐的本质是**把大量小消息合并成大 Batch 压缩后一次网络传输**：

| 参数 | 默认值 | 生产推荐值 | 调优原理 |
| :--- | :--- | :--- | :--- |
| **`batch.size`** | `16384` (16KB) | **`65536` ~ `131072` (64~128KB)** | 单分区批次上限，过小导致 RPC 碎片多、压缩率差 |
| **`linger.ms`** | `0`（立即发） | **`5` ~ `20` ms** | 批次未满时最多等待几毫秒攒批，吞吐可提升 **3~5 倍** |
| **`compression.type`** | `none` | **`lz4`（低延迟首选）或 `zstd`（极致省带宽/磁盘）** | 客户端压缩、Broker 透传存储、消费端解压；`zstd` 压缩比最高且 CPU 友好 |
| **`buffer.memory`** | `33554432` (32MB) | **`67108864` ~ `134217728` (64~128MB)** | `RecordAccumulator` 总缓存池；多分区并发写时过小会阻塞业务线程 |
| **`max.block.ms`** | `60000` (60s) | `10000` ~ `30000` ms | 缓冲满或元数据不可用时的最大阻塞时间，防上游线程池雪崩 |
| **`delivery.timeout.ms`** | `120000` (120s) | `120000` ms（需 `>= linger.ms + request.timeout.ms`） | 消息从入队到最终确认/失败的总超时边界，取代旧版调 `retries` 的做法 |

---

## 四、分区路由策略与热点倾斜治理

1. **有 Key 消息**：默认采用 `murmur2(key) % numPartitions` 保证同 Key 严格进同分区。
   - **热点陷阱**：若某个超级大客户或 `key="null"` / `key=""` 占总流量 60%，对应单分区会彻底打满磁盘与单消费者 CPU。解法：对非保序业务去掉 Key；对大客户按 `tenantId + "_" + random(0..N)` 加盐打散。
2. **无 Key 消息**：Kafka 2.4+ 默认采用 **UniformStickyPartitioner（粘性分区器）**，持续往同一个分区攒满一个完整 Batch 后再随机切换下一个分区，相比旧版逐条 RoundRobin 显著提升批量压缩率并降低端到端延迟。

---

## 五、生产级 Java / Spring Kafka 推荐配置模板与压测验证

```properties
# 金融/订单级零丢数 + 高吞吐生产者基线
bootstrap.servers=10.0.1.11:9092,10.0.1.12:9092,10.0.1.13:9092
acks=all
enable.idempotence=true
max.in.flight.requests.per.connection=5
delivery.timeout.ms=120000
request.timeout.ms=30000
batch.size=65536
linger.ms=10
compression.type=lz4
buffer.memory=67108864
max.block.ms=15000
```

> **生产踩坑**：严禁在高频业务代码中对每条消息调用 `producer.send(record).get()`（同步阻塞等待每条 ACK），这会让 `batch.size` 与 `linger.ms` 形同虚设，吞吐暴跌两个数量级！正确写法是**异步 `send(record, callback)`**，仅在回调异常时记录死信或告警，并在应用停机钩子调用 `producer.close(Duration.ofSeconds(30))` 刷空缓冲区。

### 生产基线吞吐压测命令

```bash
# 使用官方压测工具验证当前集群 + 参数组合的真实吞吐与 P99 延迟（发送 100 万条 1KB 消息）
kafka-producer-perf-test.sh \
  --topic perf-test \
  --num-records 1000000 \
  --record-size 1024 \
  --throughput -1 \
  --producer-props \
    bootstrap.servers=10.0.1.11:9092 \
    acks=all \
    batch.size=65536 \
    linger.ms=10 \
    compression.type=lz4
```
