在企业级数据架构中，Kafka 极少孤立运行：上游需要通过 **Kafka Connect + Debezium CDC** 将 MySQL/PostgreSQL 变更实时零侵入捕获入流，跨机房容灾需要 **MirrorMaker 2（MM2）** 完成数据与消费位移的双活/主备复制，而存量老集群则面临从 **ZooKeeper 平滑在线迁移至 KRaft** 的升级大考。

---

## 一、Kafka Connect 分布式集群与 Debezium MySQL CDC 实战

Kafka Connect 是官方标准化的数据集成框架，生产环境**必须运行在 Distributed（分布式）模式**下：多台 Worker 节点通过 3 个内部 Topic（`connect-configs`、`connect-offsets`、`connect-status`）共享状态，支持 REST API 热启停、水平扩缩与单点故障自动漂移。

### 1. Worker 核心配置（`connect-distributed.properties`）

```properties
bootstrap.servers=10.0.1.11:9092,10.0.1.12:9092,10.0.1.13:9092
group.id=prod-connect-cluster

# 生产强烈建议使用 Avro + Schema Registry，或关闭 JSON schema 冗余减小 60% 体积
key.converter=org.apache.kafka.connect.json.JsonConverter
value.converter=org.apache.kafka.connect.json.JsonConverter
key.converter.schemas.enable=false
value.converter.schemas.enable=false

# 内部元数据 Topic 必须 3 副本 + compact 压缩
config.storage.topic=connect-configs
config.storage.replication.factor=3
offset.storage.topic=connect-offsets
offset.storage.replication.factor=3
offset.storage.partitions=25
status.storage.topic=connect-status
status.storage.replication.factor=3
status.storage.partitions=5

plugin.path=/opt/kafka/plugins   # 放置 debezium-connector-mysql 等插件 JAR 目录
```

### 2. 注册 Debezium MySQL CDC Source Connector

前提：MySQL 已开启 `binlog_format=ROW`、`binlog_row_image=FULL` 与 `gtid_mode=ON`，且赋予复制账号 `SELECT, RELOAD, SHOW DATABASES, REPLICATION SLAVE, REPLICATION CLIENT` 权限。

```bash
curl -X POST http://10.0.1.21:8083/connectors \
  -H "Content-Type: application/json" \
  -d '{
    "name": "mysql-orders-cdc",
    "config": {
      "connector.class": "io.debezium.connector.mysql.MySqlConnector",
      "tasks.max": "1",
      "database.hostname": "10.0.2.10",
      "database.port": "3306",
      "database.user": "debezium",
      "database.password": "CdcSecret!2026",
      "database.server.id": "184054",
      "topic.prefix": "prod_mysql",
      "database.include.list": "ecommerce",
      "table.include.list": "ecommerce.orders,ecommerce.order_items",
      "schema.history.internal.kafka.bootstrap.servers": "10.0.1.11:9092",
      "schema.history.internal.kafka.topic": "schemahistory.prod_mysql",
      "snapshot.mode": "when_needed",
      "heartbeat.interval.ms": "10000",
      "tombstones.on.delete": "true"
    }
  }'
```

> **生产踩坑**：Debezium 监控低频变更的业务库时，务必配置 `heartbeat.interval.ms=10000` 并配合心跳表！否则若业务表长时间无写入，MySQL 清理过期 Binlog 后 Debezium 记录的位点失效，重启时将报错 `Could not find first log file name in binary log index file` 被迫全表重拉快照。

---

## 二、MirrorMaker 2（MM2）跨机房主备与双活容灾

MirrorMaker 2 基于 Kafka Connect 框架构建，彻底取代了老旧的 MirrorMaker 1，核心优势在于：**自动同步 Topic 配置与 ACL、防双向复制死循环（通过源集群前缀命名如 `dc1.orders`）、自动翻译并同步 Consumer Group Offset（`MirrorCheckpointConnector`）**。

### 生产级 `mm2.properties` 跨机房双向容灾模板

```properties
# 定义两个数据中心集群别名
clusters = dc1, dc2
dc1.bootstrap.servers = 10.1.1.11:9092,10.1.1.12:9092,10.1.1.13:9092
dc2.bootstrap.servers = 10.2.1.11:9092,10.2.1.12:9092,10.2.1.13:9092

# 开启 dc1 -> dc2 与 dc2 -> dc1 双向复制（主备架构仅需开启单向 dc1->dc2.enabled=true）
dc1->dc2.enabled = true
dc1->dc2.topics = orders,payments,user-events
dc1->dc2.groups = order-.*,billing-.*

dc2->dc1.enabled = true
dc2->dc1.topics = orders,payments,user-events
dc2->dc1.groups = order-.*,billing-.*

# 同步消费位移与心跳监测（容灾切换时消费者可在备机房无缝续消费）
emit.heartbeats.enabled = true
emit.checkpoints.enabled = true
sync.group.offsets.enabled = true
sync.group.offsets.interval.seconds = 30
refresh.topics.interval.seconds = 60
tasks.max = 6

# 内部元数据副本因子（生产务必设为 3）
replication.factor = 3
checkpoints.topic.replication.factor = 3
heartbeats.topic.replication.factor = 3
offset-syncs.topic.replication.factor = 3
```

```bash
# 启动 MM2（建议部署在目标端机房：跨广域网拉取比推送更抗网络抖动）
connect-mirror-maker.sh /etc/kafka/mm2.properties
```

---

## 三、存量 ZooKeeper 集群在线平滑迁移 KRaft（Zero-Downtime SOP）

Apache Kafka 3.7 ~ 3.9 提供了官方无停机在线迁移通道（**注意：Kafka 4.0 已移除 ZK 迁移桥接代码，老集群必须先升级到 3.9.x 完成 KRaft 迁移，再升 4.0**）：

| 阶段 | 核心操作 | 验证标准 |
| :--- | :--- | :--- |
| **1. 升级预检** | 将存量 ZK Broker 滚动升级至 **Kafka 3.9.x**，设置 `inter.broker.protocol.version=3.9` | 集群零 URP，业务正常读写 |
| **2. 拉起 KRaft Controller** | 部署 3 台独立 KRaft Controller，配置 `zookeeper.metadata.migration.enable=true` 及原 ZK 连接串，使用原 ZK `cluster.id` 格式化并启动 | Controller 日志打印 `Entering migration mode` |
| **3. Broker 切入双模迁移** | 逐台滚动重启旧 ZK Broker，新增配置 `zookeeper.metadata.migration.enable=true`、`controller.quorum.voters` 与 `controller.listener.names` | Active Controller 日志打印 `Completed migration of metadata from ZooKeeper to KRaft` |
| **4. 切换为纯 KRaft 模式** | 再次逐台滚动重启 Broker：移除 `zookeeper.connect` 与迁移开关，写入 `process.roles=broker` 与 `node.id`；最后移除 Controller 的迁移开关并滚动重启 | `kafka-metadata-quorum.sh describe --status` 全部健康，彻底下线 ZooKeeper |

> **生产踩坑**：迁移第 3 步到第 4 步之间处于**双写兼容期**，在此期间可以安全回滚回 ZooKeeper；一旦第 4 步将 Controller 切换为纯 KRaft 模式并关闭迁移开关，就**不可逆转**。务必在演练环境完整验证全套客户端与 ACL 兼容性后再操作生产集群。
