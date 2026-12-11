面向生产值班 SRE 的 Kafka 线上高频故障急救 SOP。排障铁律：**先止血保核心读写（查 `OfflinePartitions`、磁盘余量与 Broker 存活），再抓现场日志与指标定位根因**，切忌在未查明原因前盲目重启多台 Broker 导致 ISR 崩塌丢数据。

---

## 一、故障 1 分钟快速分诊矩阵

| 线上现象 / 告警 | 30 秒必查首条命令 | 最常见根因 TOP 3 |
| :--- | :--- | :--- |
| **消费积压（Lag 飙升）** | `kafka-consumer-groups.sh --describe --group <g>` | 下游 DB/RPC 变慢、Rebalance 风暴、单分区数据倾斜 |
| **URP > 0（副本不同步）** | `kafka-topics.sh --describe --under-replicated-partitions` | 某台 Broker 宕机/网络丢包、磁盘 I/O 打满、Broker Full GC |
| **写入报 `NotEnoughReplicasException`** | 检查 ISR 长度与 `min.insync.replicas` | 存活 ISR 副本数 `< min.insync.replicas`（如 3 副本挂 2 台） |
| **磁盘 100% 写满崩溃** | `df -h` + `du -sh /var/lib/kafka/data/* \| sort -hr \| head` | 突发流量未设 `retention.bytes`、脏数据日志堆积、Log Cleaner 线程挂死 |
| **频繁 Rebalance 抖动** | 查客户端日志 `Revoking previously assigned partitions` | 单批处理耗时 `> max.poll.interval.ms`、消费者 Full GC、K8s 滚动重启未配静态成员 |

---

## 二、高频故障标准应急 SOP

### SOP 1：磁盘 100% 打满导致 Broker 进程退出或写死只读

**紧急止血（切勿直接 `rm -rf` 删除 `.log` 文件，极易损坏索引与元数据！）：**

1. **若集群还有其他存活 Broker**：立即动态调小最大 Topic 的保留时间或容量，让 Broker 后台线程自动安全清理过期 Segment：
   ```bash
   # 将占空间最大的非核心 Topic 临时缩短保留期至 1 小时（3600000ms），触发秒级释放
   kafka-configs.sh --bootstrap-server 10.0.1.11:9092 --alter \
     --entity-type topics --entity-name raw-click-logs \
     --add-config retention.ms=3600000
   ```
2. **若 Broker 已因 `No space left on device` 彻底宕机无法启动**：
   - 优先清理同盘下的 `/var/log/kafka/server.log.*` 历史压缩日志或无关临时文件，腾出 **2~5GB** 呼吸空间。
   - 立即拉起 Broker，随后用上述 `kafka-configs.sh` 缩短保留期释放空间；事后务必为所有大流量 Topic 补齐 `retention.bytes` 容量熔断。

### SOP 2：`UnderReplicatedPartitions > 0` 持续不恢复

```bash
# 1. 定位是哪台 Broker 掉队（观察 Isr 列表中普遍缺失的 Broker ID）
kafka-topics.sh --bootstrap-server 10.0.1.11:9092 --describe --under-replicated-partitions | head -n 20

# 2. 登录异常 Broker，快速排查磁盘 I/O、网络丢包与 JVM GC 停顿
iostat -xz 1 3                          # 观察 %util 是否持续 100% 或 await > 50ms
netstat -s | grep -iE "retransmit|drop" # 排查网卡丢包或 TCP 重传风暴
grep -iE "ERROR|OutOfMemory|Pause" /var/log/kafka/server.log | tail -n 30
```

- **常见隐蔽根因**：如果之前做过分区迁移并加了 `--throttle`，却忘了执行 `--verify` 清除限速，新副本同步速率被锁死导致永远追不上！可用以下命令检查并清除残留限速：
  ```bash
  kafka-configs.sh --bootstrap-server 10.0.1.11:9092 --describe --entity-type brokers --entity-default
  ```

### SOP 3：消费组陷入 Rebalance 风暴（消费彻底停滞）

**典型特征**：消费组状态一直在 `PreparingRebalance` ↔ `CompletingRebalance` 间震荡，业务日志不断打印 `CommitFailedException: Commit cannot be completed since the group has already rebalanced`。

**定位与根治步骤：**
1. 检查应用日志与 GC 日志：若两次 `poll()` 间隔超过 `max.poll.interval.ms`（默认 5 分钟），Coordinator 会直接踢出该消费者。
2. **紧急止血**：立即调小客户端 `max.poll.records`（如从 `500` 降至 `50~100`），并适当放宽 `max.poll.interval.ms=600000`。
3. **长期根治**：全量切换 `partition.assignment.strategy=org.apache.kafka.clients.consumer.CooperativeStickyAssignor`，并为 K8s `StatefulSet` 消费者配置静态成员 `group.instance.id`，彻底消除发布期重平衡震荡。

### SOP 4：Broker OOM（`OutOfMemoryError`）或进程被 Linux OOM Killer 强杀

```bash
# 1. 确认是 JVM 堆内 OOM 还是宿主机内核 OOM Killer（dmesg 出现 Killed process java）
dmesg -T | grep -iE "oom|killed process" | tail -n 10
```

| 场景 | 根因分析 | 根治方案 |
| :--- | :--- | :--- |
| **Linux OOM Killer 杀进程** | 容器 `limits.memory` 过小，或宿主机混部其他服务导致 JVM 堆 + 直接内存 + mmap 超限 | 容器内存 `limits` 至少设为 `KAFKA_HEAP_OPTS` 的 **2.5~3 倍**（6GB 堆配 16~24GB 内存） |
| **JVM `Java heap space`** | 业务突发发送超大单条消息（如 50MB）、客户端请求积压 `queued.max.requests` 过高或未限制 `message.max.bytes` | 严控 `message.max.bytes=10485760`（10MB 内），开启 `-XX:+HeapDumpOnOutOfMemoryError` 留存现场分析 |
| **JVM `Map failed` / `Direct buffer`** | `vm.max_map_count` 触顶或开启大量 SSL 连接导致堆外内存不足 | 调大 `vm.max_map_count=262144` 并控制单机总分区数 `< 4000` |

> **生产踩坑**：当发生 `OfflinePartitionsCount > 0`（所有 ISR 副本全挂，仅剩一个落后 OSR 副本存活）时，**绝对不要随意在全局开启 `unclean.leader.election.enable=true`**！应先评估“丢弃未同步数据立即恢复写入”与“等待原 Leader 磁盘抢修恢复”的业务代价，若确认必须牺牲一致性保可用，仅对单个受影响 Topic 动态临时开启并在恢复后立刻关回 `false`。
