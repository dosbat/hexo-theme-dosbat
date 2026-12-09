## 主从复制完整链路拆解

![MySQL 主从复制与多节点读写分离架构](/manual-assets/diagrams/mysql-replication.svg)

MySQL 原生主从复制基于 `Binlog` 实现，是一个由**三个核心线程**与**两类日志文件**协同完成的异步数据流转管道：

1. **主库事务提交写 Binlog**：业务写请求在主库提交时，通过 2PC 机制将行变更写入本地 `Binlog` 文件。
2. **主库 `Binlog Dump` 线程**：当从库连接并请求同步时，主库为其分配一个独立的 `Binlog Dump` 线程，持续读取新产生的 `Binlog` Event 并通过网络推送给从库。
3. **从库 `IO` 线程（Replica IO Thread）**：接收主库推送的 `Binlog` 事件，按顺序写入本地的**中继日志（Relay Log）**，并更新元数据位点。
4. **从库 `SQL` 线程（Coordinator + Workers）**：读取 `Relay Log` 中的事务事件并在从库本地重放（Apply），使从库数据状态与主库趋于一致。

> 从 MySQL 8.0.22 起，官方文档逐步使用 `SOURCE` / `REPLICA` 术语替代旧的 `MASTER` / `SLAVE`（例如 `SHOW REPLICA STATUS`、`CHANGE REPLICATION SOURCE TO`），8.0 期间旧语法仍兼容，新集群建议统一采用新语法。

## 异步复制 vs 增强半同步复制（Semi-Sync）

| 复制模式 | 提交确认时机 | 数据丢失风险（RPO） | 写性能影响 | 适用场景 |
| :--- | :--- | :--- | :--- | :--- |
| **异步复制（Async）** | 主库写完本地 Binlog 与 Redo 即返回客户端成功 | 主库宕机且磁盘损坏时，未传出的 Binlog 将丢失（RPO > 0） | 几乎无额外网络 RTT 损耗 | 非核心业务、报表/日志库、跨地域容灾从库 |
| **增强半同步（`AFTER_SYNC`）** | 主库写完 Binlog 并推给至少 N 个从库**落盘 Relay Log 且收到 ACK** 后，主库再提交 InnoDB 引擎并响应客户端 | 只要不同时损毁主库和所有 ACK 从库，已提交事务零丢失（RPO = 0） | 每事务增加约 1 次同城机房 RTT（`0.3~1ms`） | **核心交易/金融/电商主从架构标配** |

> 务必使用 MySQL 5.7+ 引入的 **`AFTER_SYNC`**（无损半同步）而非旧版 `AFTER_COMMIT`。在 `AFTER_COMMIT` 下，主库引擎先提交了事务（其他会话已可见），若等待从库 ACK 时主库宕机，新切出的主库没有该条数据，就会产生“幻读回退”现象。

```ini
# 增强半同步复制核心参数（主库与潜在晋升从库均需配置）
[mysqld]
plugin_load_add = 'semisync_source.so;semisync_replica.so'
rpl_semi_sync_source_enabled = ON
rpl_semi_sync_replica_enabled = ON
# 等待从库 ACK 超时时间（毫秒），超时后自动降级为异步避免主库完全写死
rpl_semi_sync_source_timeout = 1000
rpl_semi_sync_source_wait_for_replica_count = 1
rpl_semi_sync_source_wait_point = AFTER_SYNC
```

## GTID 全局事务标识配置实战

传统复制依赖 `Binlog文件名 + Position` 偏移量，故障切主重新挂载从库时极易找错位点导致数据错乱或主键冲突。**GTID（Global Transaction Identifier）** 为每个提交的事务分配全局唯一标识 `source_uuid:transaction_id`，使拓扑变更实现自动寻址。

```ini
# 主从所有节点 my.cnf 必配 GTID 与复制基础项
[mysqld]
server_id = 101                     # 集群内每个节点必须全局唯一（如按 IP 末段规划）
log_bin = /data/mysql/binlog/mysql-bin
binlog_format = ROW
binlog_row_image = FULL
gtid_mode = ON
enforce_gtid_consistency = ON
log_replica_updates = ON            # 级联复制与高可用切主必需（8.0 默认开启）
relay_log_recovery = ON             # 从库异常崩溃重启后自动丢弃损坏 Relay Log 并重拉
# 从库额外开启只读保护，防止业务误连从库写入污染数据
read_only = ON
super_read_only = ON
```

使用 GTID 自动建链步骤：

```sql
-- 1. 主库创建专用复制账号
CREATE USER 'repl_user'@'10.0.10.%' IDENTIFIED WITH caching_sha2_password BY 'ReplStrong#2026';
GRANT REPLICATION SLAVE ON *.* TO 'repl_user'@'10.0.10.%';

-- 2. 从库通过 GTID 自动定位建立复制（先通过物理/逻辑备份初始化基准数据）
STOP REPLICA;
CHANGE REPLICATION SOURCE TO
  SOURCE_HOST = '10.0.10.11',
  SOURCE_PORT = 3306,
  SOURCE_USER = 'repl_user',
  SOURCE_PASSWORD = 'ReplStrong#2026',
  SOURCE_AUTO_POSITION = 1,
  GET_SOURCE_PUBLIC_KEY = 1;
START REPLICA;

-- 3. 核验复制线程状态与延迟
SHOW REPLICA STATUS\G
```

## 基于 `WRITESET` 的多线程并行复制（MTS）

主库可以几百个线程并发写入，如果从库只有单个 `SQL` 线程串行回放，必然导致延迟越滚越大。MySQL 8.0 支持基于 **`WRITESET`** 的依赖追踪：主库在写 Binlog 时对每行修改的主键/唯一键计算哈希集合，只要两个事务修改的行互不冲突，哪怕在主库并非同一组提交，从库也能并发回放！

```ini
# 主库配置：开启 WRITESET 依赖追踪，为从库提供最大并行度
[mysqld]
binlog_transaction_dependency_tracking = WRITESET
transaction_write_set_extraction = XXHASH64
binlog_transaction_dependency_history_size = 25000

# 从库配置：开启多线程并行回放并保证提交顺序一致
[mysqld]
replica_parallel_type = LOGICAL_CLOCK
replica_parallel_workers = 8           # 通常设为从库 CPU 核数的 50%~100%
replica_preserve_commit_order = ON     # 保证事务在从库按主库顺序提交，消除 GTID 空洞
```

## 主从延迟根因排查与读写分离强一致方案

当监控告警 `Seconds_Behind_Source` 持续升高时，按以下清单逐项定位：

1. **主库出现大事务或无索引大 `UPDATE`/`DELETE`**：单条 `DELETE FROM logs WHERE created_at < '...'` 删除百万行在主库跑了 60 秒，提交后一次性传到从库，从库至少也会单线程回放 60 秒以上。对策：拆分为每批 `2000~5000` 行的小事务分批执行。
2. **表缺少主键或唯一索引**：在 `ROW` 格式下，无主键表更新/删除每一行，从库都必须做一次**全表扫描**寻找匹配行，放大延迟成百上千倍！对策：强制所有表建主键。
3. **从库硬件规格低于主库或承担重报表查询**：只读分析大查询占满从库 CPU 与磁盘 I/O，拖慢 SQL 线程应用。对策：将 OLAP 离线查询隔离到独立分析从库。
4. **从库未开启 MTS 并行复制**或开启了过于严格的落盘参数（对纯只读非候选主库，可酌情将 `innodb_flush_log_at_trx_commit=2`、`sync_binlog=0` 换取追平速度，但**高可用候选主库严禁降级双一**）。

### 读写分离防“刚写就读不到”的工程实践

即使延迟只有 `20ms`，用户下单后立刻跳转详情页路由到从库也可能查不到刚提交的订单。生产常用四种强一致读策略：

- **关键路径强制走主库**：通过代理注释（如 `/*+ MASTER */`）或代码注解 `@MasterRoute`，对支付结果、下单回显、权限变更后首次读取强制路由主库。
- **写后短时间粘滞主库（Session/Key 路由）**：写入后在 Redis 记录 `user_id` 标识 TTL `2~3s`，该窗口期内该用户的读请求全部打向主库。
- **半同步 + `WAIT_FOR_EXECUTED_GTID_SET`**：主库写入后返回事务 GTID，从库读取前执行 `SELECT WAIT_FOR_EXECUTED_GTID_SET('gtid', 1)` 等待追平（超时再降级查主库）。
- **监控自动摘除延迟过高的从库**：在 ProxySQL 或中间件层配置 `max_replication_lag = 5`，某只读节点延迟超标自动停止分配读流量。
