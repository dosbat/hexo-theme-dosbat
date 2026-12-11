Kafka 的性能上限由“JVM 垃圾回收 + OS Page Cache + 磁盘顺序写 + 万兆网络”四者共同决定，任何一环短板都会引发 ISR 抖动与延迟毛刺。本章建立生产级 **JMX/Prometheus 黄金监控告警基线**，并给出 **JVM G1GC 与 Linux 内核参数调优清单**。

---

## 一、JMX + Prometheus 黄金监控指标与告警阈值

生产标准采集方式是在 Broker 启动脚本挂载 `jmx_prometheus_javaagent`（无侵入、开销 `<1%`），并配合 `kafka_exporter` 采集消费组 Lag：

```ini
# 在 systemd kafka.service 中追加 JMX Exporter Java Agent
Environment="KAFKA_OPTS=-javaagent:/opt/kafka/exporter/jmx_prometheus_javaagent-1.0.1.jar=7071:/opt/kafka/exporter/kafka-kraft-jmx.yml"
```

### SRE 值班必盯的 8 大黄金指标（P0/P1 告警基线）

| 监控指标（JMX MBean / Exporter） | 健康基线 | 告警阈值与级别 | 异常根因指向 |
| :--- | :--- | :--- | :--- |
| **`UnderReplicatedPartitions`** | `0` | `> 0` 持续 2m（**P0**） | 某 Broker 宕机、磁盘满/慢、网络丢包或 Full GC |
| **`OfflinePartitionsCount`** | `0` | `> 0` 持续 30s（**P0 最高级**） | 分区无可用 Leader，线上**已发生读写中断** |
| **`ActiveControllerCount`** | 集群总和 `== 1` | `!= 1` 持续 1m（**P0**） | KRaft Quorum 失联或元数据选主异常 |
| **`RequestHandlerAvgIdlePercent`** | `> 0.3`（30%+ 空闲） | `< 0.2` 持续 5m（**P1**） | I/O 线程打满（磁盘瓶颈或 `num.io.threads` 过小） |
| **`NetworkProcessorAvgIdlePercent`** | `> 0.3` | `< 0.2` 持续 5m（**P1**） | 网络线程打满（TLS 加解密耗 CPU 或连接风暴） |
| **`IsrShrinksPerSec` / `IsrExpandsPerSec`** | `0` | 频繁波动（**P1**） | 网络抖动、脏页刷盘卡顿或 JVM GC 停顿 |
| **`TotalTimeMs` (Produce / Fetch P99)** | `< 20ms` | `> 100ms` 持续 5m（**P1**） | 磁盘 I/O Wait 飙升或客户端发超大单条消息 |
| **`kafka_consumergroup_lag`** | 业务水位内 | 持续单调上涨 10m（**P1**） | 下游消费变慢、Rebalance 风暴或消费者全挂 |

---

## 二、JVM G1GC 生产调优铁律（为什么堆绝不超 8GB）

与普通 Java 应用不同，**Kafka Broker 绝不需要大堆内存**！给一台 64GB 内存的物理机配 `-Xmx32g` 是经典的灾难配置——它既浪费了最宝贵的 OS Page Cache，又会让一次 Mixed/Full GC 停顿飙升到数秒，直接把 Broker 踢出集群。

```bash
# 生产 32GB~128GB 物理机/VM 黄金 JVM 参数（JDK 17 / 21 LTS）
export KAFKA_HEAP_OPTS="-Xms6g -Xmx6g"
export KAFKA_JVM_PERFORMANCE_OPTS="-server \
  -XX:+UseG1GC \
  -XX:MaxGCPauseMillis=20 \
  -XX:InitiatingHeapOccupancyPercent=35 \
  -XX:G1HeapRegionSize=16M \
  -XX:MinMetaspaceFreeRatio=50 \
  -XX:MaxMetaspaceFreeRatio=80 \
  -XX:+ExplicitGCInvokesConcurrent \
  -Djava.awt.headless=true"
```

- **堆固定 `6g`（超大分区数 4000+/节点时最高 `8g`）**：`-Xms` 与 `-Xmx` 设为相等，消除运行期堆动态扩缩抖动。
- **`-XX:InitiatingHeapOccupancyPercent=35`**：让 G1 更早启动并发标记，避免老年代写满触发悲观 Full GC STW。

---

## 三、Linux 内核 `sysctl` 与 XFS 文件系统基线

### 1. 文件系统与挂载参数

生产数据盘统一采用 **XFS**（大文件顺序读写与并发删除旧 Segment 远优于 ext4），挂载务必加上 `noatime,nodiratime` 消除每次读消息更新访问时间的无效磁盘写：

```text
# /etc/fstab 数据盘挂载示例
UUID=xxxx-xxxx  /var/lib/kafka/data  xfs  defaults,noatime,nodiratime,allocsize=64m  0 0
```

### 2. Linux 内核网络、内存与脏页刷盘参数

```ini
# /etc/sysctl.d/99-kafka-tuning.conf
# 1. 极致抑制 Swap，绝不允许将 Broker 堆或 Page Cache 换出到磁盘
vm.swappiness = 1

# 2. 提高 mmap 内存映射上限（每个 Segment 的 .index/.timeindex 消耗 2 个 mmap 区域）
vm.max_map_count = 262144

# 3. 脏页后台平滑刷盘：早于默认 10% 开始后台刷盘，防止瞬间积压数 GB 脏页引发磁盘写卡顿（I/O Stall）
vm.dirty_background_ratio = 5
vm.dirty_ratio = 60

# 4. 增大 TCP 读写缓冲与连接队列，支撑高吞吐大批量收发
net.core.wmem_default = 131072
net.core.rmem_default = 131072
net.core.wmem_max = 16777216
net.core.rmem_max = 16777216
net.ipv4.tcp_wmem = 4096 131072 16777216
net.ipv4.tcp_rmem = 4096 131072 16777216
net.core.netdev_max_backlog = 30000
net.core.somaxconn = 32768
net.ipv4.tcp_max_syn_backlog = 16384
net.ipv4.tcp_window_scaling = 1
```

```bash
# 立即生效并校验关键内核项与进程 FD 限制
sysctl --system
cat /proc/$(pgrep -f kafka.Kafka)/limits | grep -E "open files|processes"
```

> **生产踩坑**：当单台 Broker 承载超过 3,000 个分区且每个分区保留大量小 Segment 时，`vm.max_map_count` 默认值 `65530` 会被瞬间耗尽，导致 Broker 抛出 `java.io.IOException: Map failed` 直接宕机。务必提前将其调大至 `262144` 以上！
