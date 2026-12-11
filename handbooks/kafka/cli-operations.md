面向 SRE 与中间件运维的生产高频 CLI 工具速查手册。所有命令均基于 **Apache Kafka 3.x / 4.0 KRaft 模式**（统一使用 `--bootstrap-server`，彻底弃用老旧的 `--zookeeper` 参数）。若集群开启了 SASL/SSL 认证，只需在每条命令后追加 `--command-config /etc/kafka/admin-client.properties`。

---

## 一、Topic 全生命周期与动态配置管理

| 操作场景 | 高频生产命令 | 注意事项 |
| :--- | :--- | :--- |
| **标准创建 Topic** | `kafka-topics.sh --bootstrap-server $BS --create --topic orders --partitions 12 --replication-factor 3 --config min.insync.replicas=2 --config retention.ms=604800000` | 分区数建议为 Broker 数的整数倍（如 3/6/12/24） |
| **查看 Topic 详情** | `kafka-topics.sh --bootstrap-server $BS --describe --topic orders` | 重点核对 `Replicas` 与 `Isr` 长度是否一致 |
| **列出所有 Topic** | `kafka-topics.sh --bootstrap-server $BS --list` | 排查是否被误建垃圾 Topic |
| **在线扩容分区** | `kafka-topics.sh --bootstrap-server $BS --alter --topic orders --partitions 24` | **只增不减！**有 Key 保序业务扩分区会破坏原有 Key 哈希路由 |
| **修改动态参数** | `kafka-configs.sh --bootstrap-server $BS --alter --entity-type topics --entity-name orders --add-config retention.ms=259200000` | 热生效，无需重启 Broker |
| **查看动态参数** | `kafka-configs.sh --bootstrap-server $BS --describe --entity-type topics --entity-name orders` | 确认是否覆盖了 Broker 全局默认配置 |
| **删除 Topic** | `kafka-topics.sh --bootstrap-server $BS --delete --topic tmp-test` | 需 Broker 开启 `delete.topic.enable=true`（默认开启） |

> **生产踩坑**：对按 `Key` 保序的 Topic（例如按 `order_id` 分区的订单状态流）在线扩容分区后，`murmur2(key) % newPartitions` 会把同一 `order_id` 的新消息路由到不同分区，短时间内新老分区并发消费会引发**乱序状态覆盖**！有强顺序要求的核心 Topic 必须在建 Topic 时一次性预留足够分区数。

---

## 二、集群扩容与副本重分配（限速迁移 SOP）

当新增 Broker 节点（例如扩容 `node.id=4,5`）或需下线故障 Broker 时，Kafka **不会自动迁移存量分区**，必须使用 `kafka-reassign-partitions.sh` 执行限速重分配：

### 1. 生成迁移计划 JSON

```bash
BS="10.0.1.11:9092"

# 准备待迁移 Topic 清单
cat > topics-to-move.json <<'EOF'
{
  "version": 1,
  "topics": [
    {"topic": "orders"},
    {"topic": "payments"}
  ]
}
EOF

# 由工具自动生成均衡分配方案（将输出中 "Proposed partition reassignment configuration" 保存为 plan.json）
kafka-reassign-partitions.sh --bootstrap-server "$BS" \
  --topics-to-move-json-file topics-to-move.json \
  --broker-list "1,2,3,4,5" \
  --generate
```

### 2. 带带宽限速执行迁移与实时监控

```bash
# 强烈建议加上 --throttle 限速（示例 50MB/s = 52428800 字节/秒），防止副本同步打满内网与磁盘 I/O
kafka-reassign-partitions.sh --bootstrap-server "$BS" \
  --reassignment-json-file plan.json \
  --throttle 52428800 \
  --execute

# 轮询检查迁移进度（全部显示 "completed successfully" 后会自动清除限速配置！）
kafka-reassign-partitions.sh --bootstrap-server "$BS" \
  --reassignment-json-file plan.json \
  --verify
```

> **生产踩坑**：执行完 `--execute --throttle` 后，**必须再执行一次 `--verify`** 直到全部完成！否则 `--throttle` 写入 Broker/Topic 的限速动态配置（`leader.replication.throttled.rate` / `follower.replication.throttled.rate`）不会自动移除，会导致后续正常业务副本同步也被永久限速引发 ISR 抖动。

---

## 三、Preferred Leader 均衡与节点优雅下线

当某台 Broker 重启恢复后，其原本承载的 Leader 分区可能仍停留在其他 Broker 上，导致热点不均。虽然 Broker 默认开启 `auto.leader.rebalance.enable=true`（每 5 分钟检查不均衡率 >10% 自动切回），但在大促前或刚扩容后可手动触发全集群 Leader 均衡：

```bash
# 一键触发全集群所有分区的 Preferred Leader 选举（将 Leader 切回 AR 列表第一位）
kafka-leader-election.sh --bootstrap-server "$BS" \
  --election-type PREFERRED \
  --all-topic-partitions
```

---

## 四、消费者组 Offset 回溯、重置与死信排查

当下游业务发布 Bug 导致历史数据入库错误，或需要跳过某条毒丸消息时，需先**停掉该消费组全部在线实例**，再执行 Offset 重置：

```bash
# 1. 务必先用 --dry-run 预演确认新 Offset 准确无误！
# 场景 A：按精确时间点回溯重放（例如回溯到今天 08:00:00）
kafka-consumer-groups.sh --bootstrap-server "$BS" \
  --group order-service-group --topic orders \
  --reset-offsets --to-datetime 2026-12-11T08:00:00.000+08:00 \
  --dry-run

# 场景 B：紧急跳过某分区单条“毒丸消息”（当前 Offset +1）
kafka-consumer-groups.sh --bootstrap-server "$BS" \
  --group order-service-group --topic orders:3 \
  --reset-offsets --shift-by 1 \
  --execute

# 场景 C：将积压彻底丢弃，直接跳到最新位置（--to-latest）
kafka-consumer-groups.sh --bootstrap-server "$BS" \
  --group log-analytics --topic raw-logs \
  --reset-offsets --to-latest \
  --execute
```

---

## 五、消息采样、按 Offset 导出与精准删除数据

### 1. 线上消息精准采样（带 Key、Offset、Timestamp、Header）

```bash
# 读取指定分区（Partition 2）从 Offset 10500 开始的 5 条原始消息排查毒丸内容
kafka-console-consumer.sh --bootstrap-server "$BS" \
  --topic orders --partition 2 --offset 10500 --max-messages 5 \
  --property print.key=true \
  --property print.offset=true \
  --property print.timestamp=true \
  --property print.headers=true
```

### 2. 查询 Topic 各分区最早 / 最新 Offset（估算总消息量）

```bash
# 查看最新 Offset（--time -1）与最早可用 Offset（--time -2）
kafka-get-offsets.sh --bootstrap-server "$BS" --topic orders --time -1
kafka-get-offsets.sh --bootstrap-server "$BS" --topic orders --time -2
```

### 3. 安全精准清理指定 Offset 之前的历史数据

当某分区存在敏感泄露数据或急需释放空间而不能删除整个 Topic 时，使用 `kafka-delete-records.sh` 将指定分区的 Low Watermark 推进到目标 Offset（设为 `-1` 表示清空该分区所有当前数据）：

```bash
cat > delete-records.json <<'EOF'
{
  "partitions": [
    {"topic": "orders", "partition": 0, "offset": 500000}
  ],
  "version": 1
}
EOF

kafka-delete-records.sh --bootstrap-server "$BS" \
  --offset-json-file delete-records.json
```
