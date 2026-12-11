裸奔的 `PLAINTEXT` Kafka 集群在生产环境中极度危险：内网任意一台被攻破的容器都能直连 `9092` 端口窃取核心订单流水、伪造支付消息，甚至恶意删除 Topic。生产安全加固必须建立四层纵深防线：**TLS 传输加密 → SASL/SCRAM-SHA-512 或 mTLS 身份认证 → StandardAuthorizer 最小权限 ACL → Client/User 配额限流防雪崩**。

---

## 一、认证与加密方案选型对比

| 协议组合 | 加密 | 身份认证机制 | 运维复杂度与生产建议 |
| :--- | :--- | :--- | :--- |
| **`SASL_SSL` + `SCRAM-SHA-512`** | TLS 1.3 | 用户名/密码（加盐哈希存储于 KRaft 元数据，支持动态增删改密） | **绝大多数企业生产首选**：免去为几百个微服务签发轮转客户端证书的痛苦 |
| **`SSL`（双向 mTLS）** | TLS 1.3 | 客户端与服务端互相校验 X.509 证书 DN | **金融/K8s Strimzi 首选**：配合 cert-manager / Strimzi 自动轮转证书，安全性最高 |
| `SASL_SSL` + `OAUTHBEARER` | TLS 1.3 | 对接企业 IdP / Keycloak / OIDC JWT Token | 大型多租户平台统一 IAM 治理推荐 |
| `SASL_PLAINTEXT` + `PLAIN` | **无** | 静态明文密码文件（`jaas.conf`） | 密码明文裸传且增删账号需重启 Broker，**生产严禁使用** |

---

## 二、TLS 证书签发与 `SASL_SSL` Broker 配置实战

### 1. 生成内部 CA 与 Broker Keystore / Truststore（PKCS12）

```bash
# 1. 创建私有根 CA 证书（有效期 10 年）
openssl req -new -x509 -keyout ca.key -out ca.crt -days 3650 -nodes \
  -subj "/CN=Prod-Kafka-CA/O=SRE"

# 2. 为 Broker 1 生成私钥与 CSR（务必包含 SAN 扩展，否则 Java/Go 客户端主机名校验失败！）
keytool -genkeypair -keystore broker1.keystore.p12 -storetype PKCS12 \
  -alias kafka-broker1 -keyalg RSA -keysize 2048 -validity 730 \
  -dname "CN=kafka-1.prod.internal" \
  -ext "SAN=DNS:kafka-1.prod.internal,IP:10.0.1.11" \
  -storepass 'StrongPass!123'

keytool -certreq -keystore broker1.keystore.p12 -alias kafka-broker1 \
  -file broker1.csr -storepass 'StrongPass!123'

# 3. 使用根 CA 签发 Broker 证书（保留 SAN 扩展）
openssl x509 -req -CA ca.crt -CAkey ca.key -in broker1.csr -out broker1-signed.crt \
  -days 730 -CAcreateserial \
  -extfile <(printf "subjectAltName=DNS:kafka-1.prod.internal,IP:10.0.1.11")

# 4. 导入根 CA 与签名证书到 Keystore，并生成客户端/Broker 共用的 Truststore
keytool -importcert -keystore broker1.keystore.p12 -alias CARoot -file ca.crt -noprompt -storepass 'StrongPass!123'
keytool -importcert -keystore broker1.keystore.p12 -alias kafka-broker1 -file broker1-signed.crt -noprompt -storepass 'StrongPass!123'
keytool -importcert -keystore kafka.truststore.p12 -storetype PKCS12 -alias CARoot -file ca.crt -noprompt -storepass 'TrustPass!123'
```

### 2. KRaft Broker 启用 `SASL_SSL` + `SCRAM-SHA-512` + `StandardAuthorizer`

```properties
# /etc/kafka/server.properties 安全核心片段
listeners=SASL_SSL://0.0.0.0:9092,CONTROLLER://0.0.0.0:9093
advertised.listeners=SASL_SSL://10.0.1.11:9092
listener.security.protocol.map=CONTROLLER:SASL_SSL,SASL_SSL:SASL_SSL
inter.broker.listener.name=SASL_SSL
controller.listener.names=CONTROLLER

# TLS 1.3 加密配置（若需强制 mTLS 双向认证，将 ssl.client.auth 改为 required）
ssl.enabled.protocols=TLSv1.3,TLSv1.2
ssl.keystore.type=PKCS12
ssl.keystore.location=/etc/kafka/certs/broker1.keystore.p12
ssl.keystore.password=StrongPass!123
ssl.truststore.type=PKCS12
ssl.truststore.location=/etc/kafka/certs/kafka.truststore.p12
ssl.truststore.password=TrustPass!123
ssl.client.auth=none

# SASL/SCRAM-SHA-512 认证机制
sasl.enabled.mechanisms=SCRAM-SHA-512
sasl.mechanism.inter.broker.protocol=SCRAM-SHA-512
sasl.mechanism.controller.protocol=SCRAM-SHA-512
listener.name.sasl_ssl.scram-sha-512.sasl.jaas.config=org.apache.kafka.common.security.scram.ScramLoginModule required username="kafka-admin" password="AdminSuperSecret!2026";
listener.name.controller.scram-sha-512.sasl.jaas.config=org.apache.kafka.common.security.scram.ScramLoginModule required username="kafka-admin" password="AdminSuperSecret!2026";

# KRaft 原生 ACL 授权器（替代旧版 AclAuthorizer）
authorizer.class.name=org.apache.kafka.metadata.authorizer.StandardAuthorizer
super.users=User:kafka-admin
allow.everyone.if.no.acl.found=false   # 默认拒绝所有未显式授权的访问！
```

> **生产踩坑**：KRaft 集群首次启用 SCRAM-SHA-512 时，必须在 `kafka-storage.sh format` 阶段通过 `--add-scram 'SCRAM-SHA-512=[name=kafka-admin,password=...]'` 预先把超级管理员凭据写入元数据创世快照，否则 Broker 启动时无法完成相互认证！

---

## 三、动态管理 SCRAM 账号与最小权限 ACL 策略

```bash
# 1. 在线创建业务应用 SCRAM-SHA-512 凭据（无需重启 Broker）
kafka-configs.sh --bootstrap-server 10.0.1.11:9092 --command-config admin.properties \
  --alter --add-config 'SCRAM-SHA-512=[iterations=8192,password=OrderApp@2026!]' \
  --entity-type users --entity-name order-app

# 2. 为 order-app 授予最小权限：仅允许向 orders 写入（Producer）
kafka-acls.sh --bootstrap-server 10.0.1.11:9092 --command-config admin.properties \
  --add --allow-principal User:order-app \
  --operation Write --operation Describe \
  --topic orders

# 3. 为 billing-svc 授予最小权限：仅允许消费 orders 且只能使用指定消费组前缀 billing-
kafka-acls.sh --bootstrap-server 10.0.1.11:9092 --command-config admin.properties \
  --add --allow-principal User:billing-svc \
  --operation Read --operation Describe \
  --topic orders
kafka-acls.sh --bootstrap-server 10.0.1.11:9092 --command-config admin.properties \
  --add --allow-principal User:billing-svc \
  --operation Read \
  --group billing- --resource-pattern-type prefixed

# 4. 审计查看全集群 ACL 清单
kafka-acls.sh --bootstrap-server 10.0.1.11:9092 --command-config admin.properties --list
```

---

## 四、多租户配额限流（Quotas）防“吵闹邻居”雪崩

共享 Kafka 集群中，若某个离线 Spark 任务突发拉取历史数据或某业务死循环狂写日志，瞬间就能打满网卡和磁盘 I/O，拖垮核心交易链路。必须通过 **动态 Quota 配额** 对非核心用户/客户端强制封顶：

| 配额项 | 作用维度 | 推荐做法 |
| :--- | :--- | :--- |
| `producer_byte_rate` | 单 Broker 允许某 User/Client 每秒写入字节数 | 为全集群设置全局兜底默认配额，核心业务单独放宽 |
| `consumer_byte_rate` | 单 Broker 允许某 User/Client 每秒拉取字节数 | 严格限制离线数仓/全量回溯消费速度（如 `20MB/s/Broker`） |
| `request_percentage` | 占用单 Broker 网络/IO 线程池 CPU 百分比 | 防止空轮询或海量小包 RPC 打爆 Broker CPU |

```bash
# 限制离线分析账号 bi-spark 在单台 Broker 上消费速率不超过 20MB/s，生产不超过 10MB/s
kafka-configs.sh --bootstrap-server 10.0.1.11:9092 --command-config admin.properties \
  --alter --entity-type users --entity-name bi-spark \
  --add-config 'producer_byte_rate=10485760,consumer_byte_rate=20971520,request_percentage=25'

# 查看当前生效的配额列表
kafka-configs.sh --bootstrap-server 10.0.1.11:9092 --command-config admin.properties \
  --describe --entity-type users
```
