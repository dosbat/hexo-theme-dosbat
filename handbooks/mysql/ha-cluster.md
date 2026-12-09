## 主流多节点高可用架构深度对比

![MySQL MGR 多节点高可用与自动切主架构](/manual-assets/diagrams/mysql-ha-mgr.svg)

生产环境单点 MySQL 一旦宕机或磁盘损坏，将直接导致全站不可写。主流高可用方案在一致性（RPO）、恢复时间（RTO）与运维复杂度上各有取舍：

| 方案维度 | 传统主从 + Keepalived/VIP 或 MHA | Orchestrator + 半同步复制 | MySQL Group Replication（MGR） |
| :--- | :--- | :--- | :--- |
| 底层一致性机制 | 异步/半同步复制 + 外部脚本选主 | 半同步复制 + Raft 拓扑发现与重构 | 内置 **XCom（Paxos 变体）** 分布式多数派共识 |
| 数据零丢失（RPO=0） | MHA 需拉取旧主 Binlog 补齐，若旧主磁盘彻底毁坏可能丢数据 | 配合无损半同步基本实现 RPO=0 | **原生强一致保证 RPO=0**（多数派落盘认证通过才提交） |
| 自动切换耗时（RTO） | 10~30 秒 | 5~15 秒 | 通常 **3~10 秒** |
| 防脑裂能力 | Keepalived 极易因网络抖动发生双主脑裂，需额外 STONITH | 依靠 Orchestrator 自身多节点 Raft 仲裁，能力较强 | **原生奇数节点多数派仲裁**，少数派自动阻塞写操作 |
| 业务改造成本 | 无（兼容所有 MySQL 表结构） | 极低（只需开启 GTID 与半同步） | 中等（强制 InnoDB、显式主键、禁用大事务与外键级联等） |
| 典型适用场景 | 遗留系统或过渡期集群（MHA 社区已停更，不建议新立项采用） | **中大型互联网主力生产拓扑**（兼容传统主从生态与平滑扩容） | **金融、核心账务、云原生强一致高可用集群** |

## Orchestrator 自动拓扑管理与故障转移

Orchestrator 是目前替代老旧 MHA 的工业级主流高可用管理平台，自身以 3 节点 Raft 集群部署消除单点：

1. **多视角探活防误判**：并非仅靠单点 Ping 主库就触发切换，而是结合**主库自身状态 + 所有从库的 IO 线程观测视角**交叉验证（只有主库不可达且所有从库都报告无法连接主库时，才认定主库真正死亡）。
2. **优雅晋升与拓扑重连**：优先选择配置了 `PromotionRule=prefer` 且数据最新（Binlog/GTID 最全）的候选从库晋升为新主，并自动把其余从库重新挂载到新主之下。
3. **Hook 联动切流**：通过 `PostMasterFailoverProcesses` 钩子脚本自动刷新 **ProxySQL** 后端主机组、DNS 或 Consul 服务发现，完成全链路秒级止血。

## MySQL Group Replication（MGR）核心原理与部署规范

MGR 是官方内置的多节点复制插件，依托 **XCom（扩展 Paxos 协议）** 实现组通信与全局事务定序。

### 单主模式 vs 多主模式选型

- **单主模式（Single-Primary，生产强烈推荐）**：集群自动选举 1 个 `PRIMARY` 节点对外提供读写，其余 `SECONDARY` 节点保持 `super_read_only=ON` 提供只读分流。单主宕机后，其余节点根据 `group_replication_member_weight` 权重与 `server_uuid` 自动选出新主。
- **多主模式（Multi-Primary，慎用）**：所有节点均可同时读写，但存在以下硬伤：跨节点并发更新同一行在提交认证阶段（Certify）才报错回滚；不支持 `SERIALIZABLE` 级别与部分并发 DDL；热点行争抢严重时性能反而不如单主。仅适合多机房完全按分片隔离写入的极少数场景。

### 节点数量规划与防脑裂原则

根据 Paxos 多数派算法（Quorum = `floor(N / 2) + 1`），集群节点数**必须部署奇数个**：
- **3 节点集群**：允许容忍 `1` 个节点宕机（剩余 2 节点形成多数派继续服务）；若网络分区成 `1 + 2`，少数派单节点无法达成共识将自动挂起写入，杜绝脑裂。
- **5 节点集群**：允许容忍 `2` 个节点同时故障（适合两地三中心架构，例如同城 A 机房 2 节点 + B 机房 2 节点 + 异地仲裁/C 机房 1 节点）。
- **严禁 2 节点部署**：任意 1 节点宕机后剩余 1 节点无法凑齐多数派，整个集群陷入不可写僵局；上限最多支持 `9` 个节点。

### MGR 生产核心 `my.cnf` 模板（MySQL 8.0）

```ini
[mysqld]
# 1. 基础强一致前置要求
server_id = 101
gtid_mode = ON
enforce_gtid_consistency = ON
binlog_format = ROW
binlog_checksum = NONE                 # MySQL 8.0.21+ 已支持 CRC32，保持全组一致即可
log_replica_updates = ON
transaction_write_set_extraction = XXHASH64

# 2. MGR 组复制核心配置
plugin_load_add = 'group_replication.so'
group_replication_group_name = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
group_replication_start_on_boot = OFF  # 防止故障旧主重启后未经核查自动加入组
group_replication_local_address = "10.0.10.11:33061"
group_replication_group_seeds = "10.0.10.11:33061,10.0.10.12:33061,10.0.10.13:33061"
group_replication_single_primary_mode = ON
group_replication_enforce_update_everywhere_checks = OFF
group_replication_member_weight = 70   # 优先选高配置/同主业务机房节点当主

# 3. 网络容错、单事务上限与流控调优
group_replication_member_expel_timeout = 5
group_replication_autorejoin_tries = 3
group_replication_transaction_size_limit = 150000000  # 限制单事务最大约 143MB 防止阻塞 XCom
group_replication_flow_control_mode = QUOTA
group_replication_flow_control_certifier_threshold = 25000
group_replication_flow_control_applier_threshold = 25000
```

> **流控（Flow Control）踩坑预警**：当某个从节点硬件较差导致回放队列堆积超过 `applier_threshold` 时，MGR 会主动对整个集群的**主节点实施写限流**，拖慢全局写入以等待慢节点追平！因此 MGR 所有节点务必配置**完全对等的 CPU、内存与 NVMe 磁盘规格**，切勿把重型离线报表跑在 MGR 成员节点上（可额外外挂一个异步只读从库专跑报表）。

```sql
-- 首个引导节点初始化集群（仅首次建群执行，后续节点直接 START GROUP_REPLICATION）
SET GLOBAL group_replication_bootstrap_group = ON;
START GROUP_REPLICATION;
SET GLOBAL group_replication_bootstrap_group = OFF;

-- 查看 MGR 集群各成员角色、状态与待认证/待回放队列积压
SELECT MEMBER_HOST, MEMBER_PORT, MEMBER_STATE, MEMBER_ROLE, MEMBER_VERSION
FROM performance_schema.replication_group_members;

SELECT MEMBER_ID, COUNT_TRANSACTIONS_IN_QUEUE AS certify_queue,
       COUNT_TRANSACTIONS_REMOTE_IN_APPLIER_QUEUE AS apply_queue
FROM performance_schema.replication_group_member_stats;
```

## 接入层路由切换：MySQL Router 与 ProxySQL

业务应用绝不应直接写死单节点 IP，必须通过高可用接入层屏蔽切主细节：

- **MySQL Router（官方轻量化网关）**：原生对接 MGR / InnoDB Cluster 元数据，自动暴露读写端口（默认 `6446`）与只读轮询端口（默认 `6447`）。当 MGR 发生自动切主时，Router 在秒级感知新 `PRIMARY` 并重路由新连接。推荐以 Sidecar 或每台应用宿主机本地部署以消除网关单点。
- **ProxySQL（企业级七层数据库代理）**：除了原生支持基于 `mysql_group_replication_hostgroups` 监控 MGR 角色自动切换写组（`writer_hostgroup`）与读组（`reader_hostgroup`）外，还提供**连接池复用、基于正则的读写分离规则、慢查询熔断限流与动态摘除高延迟从库**等高级治理能力，适合中大型微服务统一接入。

```sql
-- ProxySQL 绑定 MGR 主机组示例（管理端口 6032 执行）
INSERT INTO mysql_group_replication_hostgroups
  (writer_hostgroup, backup_writer_hostgroup, reader_hostgroup, offline_hostgroup,
   active, max_writers, writer_is_also_reader, max_transactions_behind)
VALUES (10, 30, 20, 99, 1, 1, 0, 100);
LOAD MYSQL SERVERS TO RUNTIME;
SAVE MYSQL SERVERS TO DISK;
```

## MGR 生产运维与脑裂应急检查清单

1. **禁止未经核查的整群强行引导**：若 MGR 3 节点因机房断电全部停机，重启恢复时**必须先比对三个节点的 `Retrieved_Gtid_Set` 与 `Executed_Gtid_Set`**，只允许选择事务最全的那个节点执行 `group_replication_bootstrap_group=ON` 作为新种子节点，严禁对多个节点同时引导否则直接制造永久脑裂。
2. **监控与隔离大事务**：单事务超过 `group_replication_transaction_size_limit` 会直接报错回滚；历史数据清理必须拆分成每批 `1000~2000` 行提交，避免大事务阻塞 XCom 心跳导致健康节点被误踢（Expel）。
3. **跨机房部署关注网络 RTT**：MGR 每次提交都需要跨节点同步 Paxos 多数派确认，同城双机房（RTT `1~2ms`）体验良好；若跨省异地 RTT 超过 `20ms`，建议异地仅挂载传统异步灾备从库而非直接纳入 MGR 同步投票成员。
4. **应用层连接池配合快速切主**：配合 ProxySQL 或 MySQL Router 时，应用端连接池需配置合理的 `connectTimeout`（如 `2s`）与 `socketTimeout`（如 `10s`），并对切主瞬间出现的只读错误（Error `1290`）做好短暂重试，实现业务侧近乎无感切换。

