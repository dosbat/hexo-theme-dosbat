生产部署 Apache Kafka 的核心原则：**采用 KRaft 模式**、**多盘 JBOD 替代 RAID 5/6**、**systemd 对齐 FD 与内存锁上限**，云原生优先使用 **Strimzi Operator** 管理滚动升级与证书轮转。本章提供 3 节点物理机 KRaft、Docker Compose 与 K8s Strimzi 三套生产模板。

---

## 一、生产硬件与拓扑规划基线

| 资源维度 | 中小规模生产（Combined 3 节点） | 大规模生产（Isolated 3 Controller + N Broker） |
| :--- | :--- | :--- |
| **CPU** | 8~16 vCPU / 节点（开启压缩或 TLS 需增加 30% 余量） | Controller: 4~8C；Broker: 16~32C |
| **内存** | 32~64 GB（JVM 仅设 **6 GB**，其余全留 OS Page Cache） | Controller: 16 GB；Broker: 64~128 GB（JVM **6~8 GB**） |
| **磁盘** | 2~4 块独立 NVMe/SSD 挂载为 JBOD（`XFS` + `noatime`） | Broker 多块独立盘挂 `log.dirs=/data1,/data2,/data3` |
| **网络** | 万兆（10 Gbps）内网，隔离客户端流量与副本同步流量 | 10~25 Gbps，建议独立 `INTER_BROKER` 监听器 |

> **生产踩坑**：多块磁盘部署 Broker 时，**推荐使用多目录 JBOD（`log.dirs=/data1/kafka,/data2/kafka`）而非 RAID 5**。Kafka 本身已通过 3 副本提供高可靠，JBOD 不仅免去 RAID 校验写放大，配合 Kafka 3.7+ KRaft JBOD（KIP-858）在单盘损坏时可自动隔离坏盘而不拖垮整台 Broker。

---

## 二、3 节点 KRaft 物理机 / systemd 生产部署实战

以 3 台节点 `10.0.1.11`（node.id=1）、`10.0.1.12`（node.id=2）、`10.0.1.13`（node.id=3）为例，展示 Apache Kafka 3.8+/4.0 生产标准配置。

### 1. 基础环境与目录初始化

```bash
# 在全部 3 台节点执行：创建专用非 root 运行账号与数据目录
useradd -r -s /sbin/nologin kafka
mkdir -p /opt/kafka /etc/kafka /var/lib/kafka/data /var/lib/kafka/metadata /var/log/kafka
chown -R kafka:kafka /var/lib/kafka /var/log/kafka

# 解压官方二进制包（需提前安装 OpenJDK 17 或 21 LTS）
tar -xzf kafka_2.13-3.9.0.tgz -C /opt/kafka --strip-components=1
chown -R kafka:kafka /opt/kafka
```

### 2. 核心 `server.properties` 生产模板（以节点 1 为例）

```properties
# /etc/kafka/server.properties（节点 2/3 仅需修改 node.id、broker.rack 与 advertised.listeners IP）
process.roles=broker,controller
node.id=1
broker.rack=az-a

# KRaft Controller Quorum 投票成员列表（格式：nodeId@host:port）
controller.quorum.voters=1@10.0.1.11:9093,2@10.0.1.12:9093,3@10.0.1.13:9093
controller.listener.names=CONTROLLER

# 监听器配置：客户端端口 9092，Controller 内部共识端口 9093
listeners=PLAINTEXT://0.0.0.0:9092,CONTROLLER://0.0.0.0:9093
advertised.listeners=PLAINTEXT://10.0.1.11:9092
listener.security.protocol.map=CONTROLLER:PLAINTEXT,PLAINTEXT:PLAINTEXT
inter.broker.listener.name=PLAINTEXT

# 存储目录：元数据日志与业务数据盘分离，防止业务写满拖垮 Raft 共识
metadata.log.dir=/var/lib/kafka/metadata
log.dirs=/var/lib/kafka/data

# 生产高可用与内部 Topic 基线
num.partitions=6
default.replication.factor=3
min.insync.replicas=2
unclean.leader.election.enable=false
auto.create.topics.enable=false
offsets.topic.replication.factor=3
transaction.state.log.replication.factor=3
transaction.state.log.min.isr=2

# 线程与保留策略（按磁盘数与 CPU 核数调整）
num.network.threads=8
num.io.threads=16
num.replica.fetchers=4
log.retention.hours=168
log.segment.bytes=1073741824
compression.type=producer
```

### 3. 生成集群 UUID 并格式化存储目录

```bash
# 仅在节点 1 生成一次全局唯一 Cluster ID
CLUSTER_ID=$(/opt/kafka/bin/kafka-storage.sh random-uuid)
echo "CLUSTER_ID=${CLUSTER_ID}"

# 在 3 台节点使用同一个 CLUSTER_ID 分别格式化元数据与数据目录
sudo -u kafka /opt/kafka/bin/kafka-storage.sh format \
  -t "${CLUSTER_ID}" \
  -c /etc/kafka/server.properties
```

### 4. `systemd` 服务单元（带 JVM G1GC 与优雅停机保护）

```ini
# /etc/systemd/system/kafka.service
[Unit]
Description=Apache Kafka (KRaft Mode)
Documentation=https://kafka.apache.org/documentation/
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=kafka
Group=kafka
Environment="KAFKA_HEAP_OPTS=-Xms6g -Xmx6g"
Environment="KAFKA_JVM_PERFORMANCE_OPTS=-server -XX:+UseG1GC -XX:MaxGCPauseMillis=20 -XX:InitiatingHeapOccupancyPercent=35 -XX:G1HeapRegionSize=16M -XX:+ExplicitGCInvokesConcurrent"
Environment="LOG_DIR=/var/log/kafka"
ExecStart=/opt/kafka/bin/kafka-server-start.sh /etc/kafka/server.properties
ExecStop=/opt/kafka/bin/kafka-server-stop.sh
Restart=on-failure
RestartSec=10
TimeoutStopSec=120
LimitNOFILE=1048576
LimitNPROC=65536
LimitMEMLOCK=infinity

[Install]
WantedBy=multi-user.target
```

```bash
systemctl daemon-reload && systemctl enable --now kafka
# 校验集群 KRaft 选主与节点在线状态
/opt/kafka/bin/kafka-metadata-quorum.sh --bootstrap-server 10.0.1.11:9092 describe --status
```

---

## 三、Docker Compose 本地 / 预发 KRaft 快速模板

官方 `apache/kafka` 镜像（3.7+）已原生支持无 ZooKeeper 环境变量启动，适合本地联调与 CI 集成测试：

```yaml
# docker-compose.yml
services:
  kafka:
    image: apache/kafka:3.9.0
    container_name: kafka-kraft
    ports:
      - "9092:9092"
    environment:
      KAFKA_NODE_ID: 1
      KAFKA_PROCESS_ROLES: broker,controller
      KAFKA_CONTROLLER_QUORUM_VOTERS: 1@kafka:9093
      KAFKA_LISTENERS: PLAINTEXT://:9092,CONTROLLER://:9093,INTERNAL://:29092
      KAFKA_ADVERTISED_LISTENERS: PLAINTEXT://localhost:9092,INTERNAL://kafka:29092
      KAFKA_LISTENER_SECURITY_PROTOCOL_MAP: CONTROLLER:PLAINTEXT,PLAINTEXT:PLAINTEXT,INTERNAL:PLAINTEXT
      KAFKA_INTER_BROKER_LISTENER_NAME: INTERNAL
      KAFKA_CONTROLLER_LISTENER_NAMES: CONTROLLER
      KAFKA_OFFSETS_TOPIC_REPLICATION_FACTOR: 1
      KAFKA_TRANSACTION_STATE_LOG_REPLICATION_FACTOR: 1
      KAFKA_TRANSACTION_STATE_LOG_MIN_ISR: 1
      CLUSTER_ID: "MkU3OEVBNTcwNTJENDM2Qk"
    volumes:
      - kafka_data:/var/lib/kafka/data

volumes:
  kafka_data:
```

> **生产踩坑**：容器化部署最常见的网络故障是 `advertised.listeners` 写错。宿主机客户端连 `localhost:9092`，同 Docker 网络内的微服务连 `kafka:29092`，二者必须拆成两个不同的 Listener 名称，否则客户端拿到不可达的内网主机名后直接超时报错。

---

## 四、Kubernetes 云原生部署（Strimzi Operator）

在 K8s 中切勿手写简陋的 `StatefulSet` 维护 Kafka——滚动重启时的 ISR 保护、动态 PVC 扩容、Cruise Control 均衡与证书自动轮转极易出错。生产标准方案是 **Strimzi Operator + `KafkaNodePool`（KRaft）**：

```yaml
# kafka-kraft-cluster.yaml（Strimzi 0.43+ 原生 KRaft CR）
apiVersion: kafka.strimzi.io/v1beta2
kind: KafkaNodePool
metadata:
  name: dual-role
  namespace: kafka
  labels:
    strimzi.io/cluster: prod-kafka
spec:
  replicas: 3
  roles:
    - controller
    - broker
  storage:
    type: jbod
    volumes:
      - id: 0
        type: persistent-claim
        size: 500Gi
        class: gp3-csi
        kraftMetadata: shared
        deleteClaim: false
  resources:
    requests: { memory: 16Gi, cpu: "4" }
    limits: { memory: 16Gi, cpu: "8" }
---
apiVersion: kafka.strimzi.io/v1beta2
kind: Kafka
metadata:
  name: prod-kafka
  namespace: kafka
  annotations:
    strimzi.io/node-pools: enabled
    strimzi.io/kraft: enabled
spec:
  kafka:
    version: 3.9.0
    listeners:
      - name: plain
        port: 9092
        type: internal
        tls: false
      - name: tls
        port: 9093
        type: internal
        tls: true
    config:
      offsets.topic.replication.factor: 3
      transaction.state.log.replication.factor: 3
      transaction.state.log.min.isr: 2
      default.replication.factor: 3
      min.insync.replicas: 2
      unclean.leader.election.enable: false
  entityOperator:
    topicOperator: {}
    userOperator: {}
```

### 部署后端到端冒烟验证

```bash
# 创建测试 Topic 并验证 3 副本同步写入与消费
kafka-topics.sh --bootstrap-server 10.0.1.11:9092 --create \
  --topic smoke-test --partitions 3 --replication-factor 3
echo "hello-kraft-$(date +%s)" | kafka-console-producer.sh \
  --bootstrap-server 10.0.1.11:9092 --topic smoke-test --producer-property acks=all
kafka-console-consumer.sh --bootstrap-server 10.0.1.11:9092 \
  --topic smoke-test --from-beginning --max-messages 1
```
