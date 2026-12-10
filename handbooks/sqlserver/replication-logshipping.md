## 高可用与数据同步三大技术全景对比

生产环境中并非所有场景都必须部署高成本的 Always On AG。在跨版本同步、局部表级分发、低带宽异地容灾与防误操作延时备库场景下，**事务复制（Transactional Replication）**与**日志传送（Log Shipping）**仍是不可替代的核心利器。

| 对比维度 | Always On AG | 事务复制（Transactional Replication） | 日志传送（Log Shipping） |
| :--- | :--- | :--- | :--- |
| 保护粒度 | 数据库级（多库打包切换） | **对象级（表/视图/存储过程，支持行列过滤）** | 单数据库级 |
| 版本与许可要求 | 完整版需 Enterprise（Standard 仅 Basic AG 限 1 库且不可读） | Standard / Enterprise 均可 | **Standard / Enterprise 均可，成本极低** |
| 数据延迟（RPO） | 同步 0 秒 / 异步秒级 | 亚秒级 ~ 数秒级 | 分钟级（典型 1~15 分钟，支持故意延迟防误删） |
| 备库读写与自定义索引 | 备库只读，索引与主库完全一致 | 订阅端可读写，**可独立建报表专属索引** | `STANDBY` 模式下可只读（还原时断开连接） |
| 跨大版本/异构升级 | 仅支持滚动升级，跨版本受限 | **天然支持跨版本零停机迁移**（如 2014 → 2022） | 支持向高版本离线迁移（不可降级） |
| 自动故障转移 | 原生支持（WSFC / Pacemaker） | 不支持 | 不支持（需人工或脚本提升） |

## 事务复制架构、核心代理与延迟治理

事务复制采用经典的 **发布者（Publisher）— 分发者（Distributor）— 订阅者（Subscriber）**三角色架构。生产高并发环境强烈建议将 `distribution` 库部署在**独立分发服务器**上，避免分发库与主业务库争抢 I/O。

### 三大后台代理（SQL Agent）工作链路

1. **快照代理（Snapshot Agent）**：初始化阶段生成发布表的 Schema（`.sch`）与全量基线数据（`.bcp`），放入快照共享目录。
2. **日志读取器代理（Log Reader Agent）**：持续扫描发布库事务日志（`.ldf`），仅提取标记为复制的已提交事务命令，写入分发库 `MSrepl_commands` 与 `MSrepl_transactions` 表。
3. **分发代理（Distribution Agent）**：从分发库读取命令并按序回放到订阅库；支持**推送订阅（Push，负载在分发者）**与**拉取订阅（Pull，负载在订阅者，多订阅推荐）**。

```sql
-- 1. 发布库前置约束：所有参与事务复制的表必须具备主键（Primary Key）
SELECT SCHEMA_NAME(t.schema_id) + '.' + t.name AS tables_without_pk
FROM sys.tables AS t
WHERE OBJECTPROPERTY(t.object_id, 'TableHasPrimaryKey') = 0
  AND t.is_ms_shipped = 0;

-- 2. 在发布库插入金丝雀令牌（Tracer Token），精确拆分“发布→分发”与“分发→订阅”两段延迟
USE [OrderDB];
EXEC sys.sp_posttracertoken @publication = N'Pub_OrderCore';

-- 3. 在分发库查看未分发命令积压与最新 Tracer Token 耗时
USE [distribution];
SELECT TOP (10)
    a.name AS dist_agent,
    p.publication,
    s.UndelivCmdsInDistDB,
    s.DelivCmdsInDistDB
FROM MSdistribution_agents AS a
JOIN MSpublications AS p ON a.publication = p.publication
CROSS APPLY (
    SELECT COUNT(*) AS UndelivCmdsInDistDB, 0 AS DelivCmdsInDistDB
    FROM MSrepl_commands AS c
    WHERE c.publisher_database_id = a.publisher_database_id
) AS s
ORDER BY s.UndelivCmdsInDistDB DESC;
```

### 事务复制三大生产避坑要点

1. **禁止大批量单事务更新 100 万行**：一条 `UPDATE dbo.Orders SET flag = 1` 拆解到事务日志中会产生 100 万条独立的 `sp_MSupd_dboOrders` 存储过程调用，瞬间造成订阅端长达数小时的复制积压！大批量更新务必分批提交，或在架构允许时改用**存储过程执行复制（Replicated Stored Procedure Execution）**仅传递一条调用指令。
2. **订阅端报错 20598（Row not found）切勿盲目跳过**：通常是有人误在订阅端手动删除了数据，导致更新找不到行。可使用 `tablediff.exe` 核对差异行补齐，而不要随意给分发代理加 `-SkipErrors 20598` 掩盖长期数据漂移。
3. **日志读取器宕机卡死发布库日志截断**：一旦 Log Reader Agent 停止运行，发布库的 `log_reuse_wait_desc` 会变为 `REPLICATION`，导致 `.ldf` 持续膨胀。务必为所有复制代理配置失败告警与自动重启重试。

## 日志传送（Log Shipping）与防误删延时容灾

日志传送通过 SQL Server Agent 定时调度三个极简作业，实现零依赖、极低成本、高度可靠的异步容灾：

1. **备份作业（主库）**：每 `N` 分钟（如 5 分钟）将主库事务日志备份（`.trn`）写入共享目录。
2. **复制作业（辅助库）**：将共享目录中新增的 `.trn` 文件拉取至辅助服务器本地磁盘（防网络中断）。
3. **还原作业（辅助库）**：将本地 `.trn` 文件按 LSN 顺序以 `WITH NORECOVERY`（纯灾备，推荐）或 `WITH STANDBY`（只读查询模式）持续应用到辅助库。

### 防人为误删（Logical Corruption）的杀手锏：延时还原

AG 与事务复制会把误执行的 `DROP TABLE` / 无 `WHERE` 的 `DELETE` 在毫秒内同步到全部副本；而日志传送允许在还原作业中设置 **`@restore_delay = 120`（延迟 2 小时应用日志）**。一旦主库发生逻辑误删，DBA 可直接从延时备库快速捞回 2 小时内的完好数据！

```sql
-- 1. 监控日志传送主辅状态与备份/还原超期告警（在主库或监控服务器执行）
EXEC master.dbo.sp_help_log_shipping_monitor;

-- 2. 检查主库最近一次备份与辅助库最近一次还原之间的时间差
SELECT
    primary_database,
    last_backup_date,
    last_restored_date,
    DATEDIFF(MINUTE, last_restored_date, last_backup_date) AS lag_minutes
FROM msdb.dbo.log_shipping_monitor_secondary;

-- 3. 紧急灾难切换（Failover）：主库彻底损毁时，先补应用所有残余 .trn，最后切为 ONLINE
RESTORE LOG [OrderDB]
FROM DISK = N'E:\LS_Copy\OrderDB_20261210_024500.trn'
WITH NORECOVERY;
-- 全部日志应用完毕后，执行以下语句恢复读写对外提供服务
RESTORE DATABASE [OrderDB] WITH RECOVERY;
```

> 关键警告：**绝不要对已启用日志传送的数据库额外穿插独立的普通事务日志备份计划**！否则新生成的 `.trn` 会推进日志链 LSN，导致日志传送辅助库报错 `Error 4305（LSN 过晚，缺少中间日志）` 而彻底断链。临时手工备份日志必须使用非日志传送专用的全量 `WITH COPY_ONLY`。
