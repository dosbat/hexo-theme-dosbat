## 表分区（RANGE RIGHT）与 SWITCH 毫秒级归档

SQL Server 表分区的核心价值往往并非单纯加速查询，而是**百亿级历史数据的零锁秒级清理（Sliding Window）**与**分区级索引在线维护**。生产按日期字段分区时，**强制推荐使用 `RANGE RIGHT`**（边界值归属右侧新分区），语义直觉清晰（例如边界 `'2026-12-01'` 恰好对应整个 12 月的数据 `[2026-12-01, 2027-01-01)`）。

### 分区设计三铁律

1. **所有索引必须对齐（Storage-Aligned）**：聚集索引、主键与非聚集索引都应包含分区列并绑定同一分区方案（Partition Scheme）；否则无法执行元数据级 `SWITCH` 操作。
2. **保留首尾空分区（Empty Boundary Partitions）**：确保 `SPLIT` 新月分区与 `MERGE` 旧月分区前，目标区间**不含任何数据行**，避免触发海量物理行搬移与巨额事务日志写入。
3. **配合 `LOCK_ESCALATION = AUTO`**：将锁升级限制在单个分区（HoBT）内，归档老分区绝不影响在线写入热分区。

```sql
-- 1. 定义按月 RANGE RIGHT 分区函数与分区方案
CREATE PARTITION FUNCTION PF_OrderDate_Monthly (DATETIME2(0))
AS RANGE RIGHT FOR VALUES (
    '2026-10-01', '2026-11-01', '2026-12-01', '2027-01-01'
);

CREATE PARTITION SCHEME PS_OrderDate_Monthly
AS PARTITION PF_OrderDate_Monthly
ALL TO ([PRIMARY]);  -- 如需冷热盘分离，可映射至 [FG_202610], [FG_202611] 等独立文件组

-- 2. 滑动窗口（Sliding Window）秒级归档最老分区（纯元数据变更，毫秒完成）
-- 前提：dbo.Orders_Staging 结构、索引、约束、文件组与原表完全一致且为空表
ALTER TABLE dbo.Orders SWITCH PARTITION 2 TO dbo.Orders_Staging;
TRUNCATE TABLE dbo.Orders_Staging;  -- 瞬间回收全部空间，几乎不写日志

-- 3. 合并已清空的旧边界点，并为下月预分配新空边界点
ALTER PARTITION FUNCTION PF_OrderDate_Monthly() MERGE RANGE ('2026-10-01');
ALTER PARTITION SCHEME PS_OrderDate_Monthly NEXT USED [PRIMARY];
ALTER PARTITION FUNCTION PF_OrderDate_Monthly() SPLIT RANGE ('2027-02-01');
```

## 索引碎片诊断、重组（REORGANIZE）与在线重建（REBUILD）

随机写入、键更新和页拆分会导致逻辑页顺序与物理磁盘顺序背离（外部碎片），以及数据页填充不满（内部碎片，拉低 Buffer Pool 缓存密度）。现代 NVMe SSD 环境下，**切忌盲目每晚全库 `REBUILD`**——重建不仅吃满 I/O、生成海量事务日志（甚至拖垮 Always On AG 备库重做队列），还会清空计划缓存引发次日早高峰 CPU 编译风暴。

### 生产级分层治理策略

| 索引页数（`page_count`） | 碎片率（`avg_fragmentation_in_percent`） | 推荐维护动作 | 原理解析 |
| :--- | :--- | :--- | :--- |
| `< 1000`（< 8MB 小表） | 任意 | **跳过不维护** | 小表常驻内存且多为混合/少量区，碎片几乎无性能影响 |
| `>= 1000` | `< 10%`（SSD 可放宽至 `< 30%`） | **跳过，仅按需更新统计信息** | 避免无意义的日志写放大与缓存失效 |
| `>= 1000` | `10% ~ 30%`（SSD：`30% ~ 50%`） | **`ALTER INDEX ... REORGANIZE`** | 纯在线轻量级单线程换页，**不更新统计信息**，支持随时中断保留进度 |
| `>= 1000` | `> 30%`（SSD：`> 50%`） | **`ALTER INDEX ... REBUILD WITH (ONLINE = ON, RESUMABLE = ON)`** | 重建全新紧凑 B-Tree 并**自动全扫描更新该索引统计信息** |

```sql
-- 1. 低开销扫描大索引碎片情况（使用 LIMITED 模式仅扫父级页，避免 SAMPLED/DETAILED 扫全表）
SELECT
    OBJECT_SCHEMA_NAME(ips.object_id) + '.' + OBJECT_NAME(ips.object_id) AS table_name,
    i.name AS index_name,
    ips.partition_number,
    ips.page_count,
    CAST(ips.avg_fragmentation_in_percent AS DECIMAL(5,2)) AS frag_pct
FROM sys.dm_db_index_physical_stats(DB_ID(), NULL, NULL, NULL, 'LIMITED') AS ips
JOIN sys.indexes AS i
    ON ips.object_id = i.object_id AND ips.index_id = i.index_id
WHERE ips.index_id > 0
  AND ips.page_count >= 1000
  AND ips.avg_fragmentation_in_percent >= 15.0
ORDER BY ips.page_count DESC;

-- 2. SQL Server 2019/2022 生产推荐：可恢复在线索引重建 + 低优先级防阻塞 Sch-M 锁
ALTER INDEX IX_Orders_Tenant_Status_CreatedAt ON dbo.Orders
REBUILD WITH (
    ONLINE = ON (WAIT_AT_LOW_PRIORITY (MAX_DURATION = 2 MINUTES, ABORT_AFTER_WAIT = SELF)),
    RESUMABLE = ON,
    MAX_DURATION = 30 MINUTES,
    MAXDOP = 4,
    SORT_IN_TEMPDB = ON
);
```

> 极高价值技巧：`WAIT_AT_LOW_PRIORITY (ABORT_AFTER_WAIT = SELF)` 可防止在线索引重建在最后切换元数据时申请 `Sch-M` 锁被某个长查询卡住，进而把后续所有正常业务读写全部堵死的**锁队列雪崩**！超时 2 分钟未拿到锁就自动优雅退出，绝不影响线上业务。

## 统计信息维护与过期阈值演进

优化器选择索引与 Join 算法的核心依据是**统计信息直方图（最多 200 阶）**。自 SQL Server 2016（兼容级别 `130+`）起，自动更新统计信息的触发阈值从旧版死板的 `20% + 500 行` 演进为动态公式 `MIN(20% × Rows + 500, SQRT(1000 × Rows))`：对于 1 亿行大表，不再需要等变更 2000 万行，变更约 **31.6 万行**即可自动触发更新。

- **升序键问题（Ascending Key Problem）**：新插入的今日订单时间永远落在直方图最大值之外，易导致优化器估算仅返回 `1 行` 而误选 `Nested Loops`。开启每晚增量统计信息更新，配合 SQL Server 2014+ 新基数估算器（CE）即可大幅缓解。
- **异步更新（`AUTO_UPDATE_STATISTICS_ASYNC = ON`）**：高并发 OLTP 核心库建议开启异步更新，防止业务请求在高峰期同步等待统计信息重算而出现长尾毛刺。

```sql
-- 1. 查看陈旧统计信息（变更行数比例高或超 7 天未更新）
SELECT TOP (20)
    OBJECT_SCHEMA_NAME(s.object_id) + '.' + OBJECT_NAME(s.object_id) AS table_name,
    s.name AS stats_name,
    sp.last_updated,
    sp.rows,
    sp.modification_counter,
    CAST(sp.modification_counter * 100.0 / NULLIF(sp.rows, 0) AS DECIMAL(8,2)) AS mod_pct
FROM sys.stats AS s
CROSS APPLY sys.dm_db_stats_properties(s.object_id, s.stats_id) AS sp
WHERE OBJECTPROPERTY(s.object_id, 'IsUserTable') = 1
  AND sp.modification_counter > 5000
ORDER BY sp.modification_counter DESC;

-- 2. 按需精准更新陈旧统计信息（避免全库无脑 FULLSCAN 压垮 I/O）
UPDATE STATISTICS dbo.Orders (IX_Orders_Tenant_Status_CreatedAt) WITH SAMPLE 30 PERCENT, MAXDOP = 4;
```

## 生产维护计划标配：Ola Hallengren 维护方案

**强烈不建议使用 SSMS 自带的图形化“维护计划向导”**（其默认的“重新组织/重建全部索引”缺乏碎片分级与 AG 日志节流控制）。全球 SQL Server 生产界事实标准是开源的 **Ola Hallengren SQL Server Maintenance Solution（`IndexOptimize` / `DatabaseBackup` / `DatabaseIntegrityCheck`）**：

```sql
-- 生产每日凌晨调用 Ola Hallengren IndexOptimize（智能分级维护 + 仅更新变更统计 + 4 小时窗口熔断）
EXECUTE dbo.IndexOptimize
    @Databases = 'USER_DATABASES',
    @FragmentationLow = NULL,
    @FragmentationMedium = 'INDEX_REORGANIZE',
    @FragmentationHigh = 'INDEX_REBUILD_ONLINE,INDEX_REORGANIZE',
    @FragmentationLevel1 = 30,
    @FragmentationLevel2 = 50,
    @MinNumberOfPages = 1000,
    @UpdateStatistics = 'ALL',
    @OnlyModifiedStatistics = 'Y',
    @SortInTempdb = 'Y',
    @MaxDOP = 4,
    @WaitAtLowPriorityMaxDuration = 2,
    @WaitAtLowPriorityAbortAfterWait = 'SELF',
    @TimeLimit = 14400,
    @LogToTable = 'Y';
```
