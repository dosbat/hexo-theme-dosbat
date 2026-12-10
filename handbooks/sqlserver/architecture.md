## 关系引擎与存储引擎整体架构

![SQL Server 存储引擎与事务日志刷盘架构](/manual-assets/diagrams/sqlserver-architecture.svg)

SQL Server（2019/2022）核心引擎由**协议层（SNI）**、**关系引擎（Query Processor）**、**存储引擎（Storage Engine）**以及底层操作系统抽象层 **SQLOS** 组成。SQLOS 接管了线程协作式调度（Scheduler / Worker）、内存分配（Memory Clerk）与 I/O 异步回调，避免频繁陷入操作系统内核态。

一条 T-SQL 语句从客户端经 TDS（Tabular Data Stream）协议进入实例后的执行链路如下：

1. **SNI 协议层**：解包 TCP/IP 或 Named Pipes 上的 TDS 数据包，交由关系引擎处理。
2. **关系引擎（Parser → Algebrizer → Optimizer）**：词法语法解析、对象名绑定（Algebrizer）、从 Plan Cache 查找可复用计划；未命中则基于统计信息与成本模型（CBO）生成执行计划。
3. **查询执行器（Query Executor）**：通过 OLE DB/内部接口向存储引擎请求数据行或发起 DML 修改。
4. **存储引擎（Access Methods + Buffer Manager + Transaction Manager）**：管理 8KB 数据页读写、Buffer Pool 缓冲池、锁/版本控制及 WAL（Write-Ahead Logging）日志落盘。

## 物理存储结构与 Buffer Pool 刷脏机制

SQL Server 的最小 I/O 单位为 **页（Page，固定 `8KB`）**，连续 8 个物理页组成一个 **区（Extent，`64KB`）**。用户数据库通常包含主数据文件（`.mdf`）、辅助数据文件（`.ndf`）与事务日志文件（`.ldf`）。从 SQL Server 2016 起，用户库默认禁用混合区（Mixed Extent），直接分配**统一区（Uniform Extent）**以减少 SGAM 分配页争用。

| 核心组件 | 职责说明 | 生产调优与监控重点 |
| :--- | :--- | :--- |
| `Buffer Pool` | 缓存 8KB 数据页与索引页，占实例内存主体 | 重点盯防 `Page Life Expectancy (PLE)`，结合每 4GB 缓冲池约 300s 基准评估内存压力 |
| `Plan Cache` | 缓存编译后的执行计划与参数化计划 | 防范即席查询（Ad-hoc）撑爆计划缓存，生产可开启 `optimize for ad hoc workloads` |
| `Log Buffer` | 暂存待落盘的事务日志记录（每库独立，最大 `60KB` 块） | 提交事务或缓冲区满触发 `Log Writer` 同步落盘，若 `WRITELOG` 等待飙升需排查 `.ldf` 磁盘延迟 |
| `Checkpoint` | 后台批量将脏页顺序刷新至 `.mdf/.ndf` 并推进恢复点 | SQL Server 2016+ 默认启用**间接检查点（Indirect Checkpoint，`TARGET_RECOVERY_TIME = 60s`）**平滑 I/O 尖峰 |
| `Lazy Writer` | 内存吃紧时扫描时钟链表淘汰冷页并将脏页写盘 | 若 `Lazy writes/sec` 持续大于 `20`，通常表明 `Max Server Memory` 不足或存在全表扫描 |

```sql
-- 1. 查看各数据库占用 Buffer Pool 内存与脏页分布
SELECT
    CASE database_id WHEN 32767 THEN 'ResourceDB' ELSE DB_NAME(database_id) END AS db_name,
    COUNT(*) * 8 / 1024 AS buffer_pool_mb,
    SUM(CASE WHEN is_modified = 1 THEN 1 ELSE 0 END) * 8 / 1024 AS dirty_mb
FROM sys.dm_os_buffer_descriptors
GROUP BY database_id
ORDER BY buffer_pool_mb DESC;

-- 2. 查看各 NUMA 节点的 PLE（Page Life Expectancy）与关键内存计数器
SELECT object_name, counter_name, instance_name, cntr_value
FROM sys.dm_os_performance_counters
WHERE (counter_name = 'Page life expectancy' AND object_name LIKE '%Buffer Node%')
   OR (counter_name IN ('Buffer cache hit ratio', 'Lazy writes/sec', 'Checkpoint pages/sec'));
```

## WAL 事务日志、VLF 碎片与 ADR 加速恢复

SQL Server 严格遵循 **WAL（Write-Ahead Logging，预写式日志）**原则：任何数据页修改在内存中成为脏页后，其对应的日志记录必须先通过 `Log Writer` 持久化到 `.ldf` 磁盘文件，事务才允许返回提交成功。

### 虚拟日志文件（VLF）与循环截断

物理 `.ldf` 文件在内部被划分为若干个**虚拟日志文件（Virtual Log File，VLF）**。日志空间以 VLF 为粒度循环复用：当处于头部的 VLF 内所有事务均已提交、对应脏页已刷盘且不再被备份/AG/复制依赖时，该 VLF 状态从 `2`（活动）变为 `0`（可重用，即日志截断 Truncation）。

- **VLF 过多（> 1000）的危害**：显著拖慢数据库启动恢复（Crash Recovery）、日志备份速度与 Always On 日志重做效率。
- **根因**：日志文件初始容量过小且按小步长（如默认 `64MB` 或旧版 `10%`）频繁自动增长。
- **治理**：预分配合理初始大小（如 `4GB~16GB`），设置固定大步长（`512MB~2GB`）；对于历史 VLF 碎片库，可在维护窗口通过 `DBCC SHRINKFILE` 收缩后一次性 `MODIFY FILE` 扩容重置。

### SQL Server 2019/2022 加速数据库恢复（ADR）

传统 ARIES 恢复在存在超长事务时，Undo 阶段需反向扫描海量日志导致故障切换（Failover）耗时数十分钟。开启 **ADR（Accelerated Database Recovery）**后，引擎在数据库内维护**持久化版本存储（PVS，Persisted Version Store）**与逻辑还原（Logical Revert）：

- 无论回滚事务运行了多久，回滚与崩溃恢复均接近**瞬时完成**。
- 日志截断不再被单个长活动事务无限卡死，显著降低 `.ldf` 暴涨风险。

```sql
-- 检查当前库 VLF 数量、活动状态及日志无法截断的等待原因
SELECT
    d.name AS db_name,
    d.recovery_model_desc,
    d.log_reuse_wait_desc,
    d.is_accelerated_database_recovery_on AS adr_enabled,
    COUNT(v.vlf_sequence_number) AS total_vlfs,
    SUM(CASE WHEN v.vlf_status = 2 THEN 1 ELSE 0 END) AS active_vlfs
FROM sys.databases AS d
CROSS APPLY sys.dm_db_log_info(d.database_id) AS v
WHERE d.database_id > 4
GROUP BY d.name, d.recovery_model_desc, d.log_reuse_wait_desc, d.is_accelerated_database_recovery_on
ORDER BY total_vlfs DESC;

-- 生产库开启 ADR 与间接检查点（需在业务低峰评估 PVS 空间开销）
ALTER DATABASE [OrderDB] SET ACCELERATED_DATABASE_RECOVERY = ON;
ALTER DATABASE [OrderDB] SET TARGET_RECOVERY_TIME = 60 SECONDS;
```

## TempDB 多文件设计与元数据抗争用

整个 SQL Server 实例共享唯一的 `tempdb`，承担临时表（`#tmp`）、表变量、排序/哈希溢出（Spill）、在线索引重建以及 RCSI/Snapshot 行版本存储（Version Store）。高并发下极易在分配位图页 **PFS / GAM / SGAM** 上爆发严重的 `PAGELATCH_UP` 争用。

| 优化项 | 生产基线规范 | 原理解析 |
| :--- | :--- | :--- |
| 数据文件数量 | 逻辑 CPU ≤ 8 核时 1:1 配置；> 8 核先配 **8 个等大文件**，确认仍有 `PAGELATCH` 再按 +4 递增 | 借助比例填充（Proportional Fill）把新对象页分配打散到多个文件的独立 PFS/GAM/SGAM 页 |
| 文件大小与增长 | 所有 `.mdf/.ndf` 必须**初始等大且固定步长增长**（如每文件初始 `2GB`，增长 `512MB`） | 防止比例填充偏向单一剩余空间最大的文件，重新制造单点争用 |
| 独立高速存储 | 强烈建议部署在本地低延迟 NVMe SSD（无需跨机房同步） | `tempdb` 重启即重建，追求极致低 I/O 延迟而非持久容灾 |
| 内存优化元数据 | SQL Server 2019+ 并发创建/销毁临时表极高时启用 `TEMPDB_METADATA_MEMORY_OPTIMIZED` | 将 `sysobjvalues` 等系统目录表移入 In-Memory OLTP，彻底消除系统表页闩锁争用 |

```sql
-- 调整 TempDB 数据文件保持等大与固定增长（示例：4 文件各 2GB）
ALTER DATABASE [tempdb] MODIFY FILE (NAME = N'tempdev', SIZE = 2048MB, FILEGROWTH = 512MB);
ALTER DATABASE [tempdb] ADD FILE (NAME = N'tempdev2', FILENAME = N'T:\TempDB\tempdev2.ndf', SIZE = 2048MB, FILEGROWTH = 512MB);
ALTER DATABASE [tempdb] ADD FILE (NAME = N'tempdev3', FILENAME = N'T:\TempDB\tempdev3.ndf', SIZE = 2048MB, FILEGROWTH = 512MB);
ALTER DATABASE [tempdb] ADD FILE (NAME = N'tempdev4', FILENAME = N'T:\TempDB\tempdev4.ndf', SIZE = 2048MB, FILEGROWTH = 512MB);

-- SQL Server 2019/2022 开启内存优化 TempDB 元数据（需重启实例生效）
ALTER SERVER CONFIGURATION SET MEMORY_OPTIMIZED TEMPDB_METADATA = ON;
```

## 常见架构误区与避坑清单

1. **在生产库定时执行 `DBCC SHRINKDATABASE`**：收缩数据文件会将尾部页倒序搬移到文件头部，瞬间造成 **90%+ 的逻辑碎片**并消耗海量日志，随后业务写入又会触发文件自动增长，陷入“收缩→高碎片→再增长”的恶性循环。
2. **沿用旧版百分比自动增长（如 `10%`）**：当数据库膨胀到 `500GB` 时，一次 `10%` 增长需扩展 `50GB`，若未开启 IFI（Instant File Initialization）或发生在 `.ldf` 上（日志不支持 IFI），清零写盘将冻结整个库长达数分钟。
3. **忽视 TempDB 版本存储监控**：开启 RCSI 后，一旦有业务会话持有一个挂起数小时的长事务，`tempdb` 的 Version Store 将无法回收并撑爆磁盘。务必监控 `sys.dm_tran_version_store_space_usage`。
