## 执行计划剖析：核心运算符与警示信号

SQL Server 执行计划阅读顺序为**从右向左、从上到下**，箭头粗细反映数据流估计/实际行数。排查慢 SQL 时务必采集**实际执行计划（Actual Execution Plan）**而非仅看预估计划，以核对“预估行数 vs 实际行数”的偏差。

```sql
-- 在 SSMS 会话中输出精确的逻辑读、CPU 耗时与实际执行计划 XML
SET STATISTICS IO, TIME ON;
-- 执行目标 SQL ...
SET STATISTICS IO, TIME OFF;

-- 查看当前实例逻辑读（Logical Reads）消耗最高的 Top 15 查询计划
SELECT TOP (15)
    qs.execution_count,
    qs.total_logical_reads / qs.execution_count AS avg_logical_reads,
    qs.total_worker_time / qs.execution_count / 1000.0 AS avg_cpu_ms,
    qs.total_elapsed_time / qs.execution_count / 1000.0 AS avg_duration_ms,
    SUBSTRING(st.text, (qs.statement_start_offset / 2) + 1,
        ((CASE qs.statement_end_offset WHEN -1 THEN DATALENGTH(st.text) ELSE qs.statement_end_offset END
          - qs.statement_start_offset) / 2) + 1) AS query_text,
    qp.query_plan
FROM sys.dm_exec_query_stats AS qs
CROSS APPLY sys.dm_exec_sql_text(qs.sql_handle) AS st
CROSS APPLY sys.dm_exec_query_plan(qs.plan_handle) AS qp
ORDER BY qs.total_logical_reads DESC;
```

### 高频执行计划运算符与性能红灯

| 运算符 / 警示图标 | 含义与开销特征 | 典型根因与调优方向 |
| :--- | :--- | :--- |
| `Index Seek` | B-Tree 精准定位，最优访问路径 | 确认谓词是 `Seek Predicates` 而非仅靠 `Residual Predicate` 过滤 |
| `Clustered Index Scan` / `Table Scan` | 全表扫描，逻辑读随表体积线性暴涨 | 缺失索引、列上套函数、隐式转换 `CONVERT_IMPLICIT` |
| `Key Lookup` / `RID Lookup` | 非聚集索引定位后再逐行回表 | 将缺失输出列加入 `INCLUDE`，构建覆盖索引 |
| `Sort` / `Hash Match` + 黄色感叹号 | 内存授予不足触发 **Spill to TempDB** | 统计信息过时导致低估行数；更新统计信息或消除不必要排序 |
| `Nested Loops`（大外表驱动） | 适合小结果集驱动大表索引 Seek；若预估 10 行实际 10 万行则瞬间雪崩 | 典型**参数嗅探**或统计信息严重偏斜所致 |
| `Excessive Memory Grant` 警告 | 申请 GB 级内存实际只用几 MB，挤占并发导致 `RESOURCE_SEMAPHORE` 等待 | 常见于过宽的 `NVARCHAR(4000)` 列参与 `Sort`/`Hash` 或高估基数 |

## 参数嗅探（Parameter Sniffing）原理与治理

参数嗅探本质上是 SQL Server 的正常优化特性：存储过程或参数化查询**首次编译**时，优化器会“嗅探”传入的参数值，结合统计信息直方图生成最适合该参数值的执行计划并缓存复用。

### 何时演变为生产灾难？

当数据分布高度倾斜时（例如大租户 `tenant_id = 1` 有 500 万行，小租户 `tenant_id = 99` 仅 20 行）：

- 若计划缓存清空后恰好由小租户 `99` 首次调用，优化器编译出 **`Index Seek + Key Lookup + Nested Loops`** 计划。
- 随后大租户 `1` 复用该缓存计划，执行 500 万次随机回表与嵌套循环，CPU 瞬间拉满 100%，RT 从 50ms 恶化至 60s。

### 五种分层治理方案

| 方案 | 实现方式 | 适用场景与权衡 |
| :--- | :--- | :--- |
| **1. `OPTION (RECOMPILE)`** | 在语句末尾追加提示，每次按实际参数现编译 | 执行频率较低（如每秒 < 20 次）的复杂多条件报表查询；高频 OLTP 慎用（增加 CPU 编译开销） |
| **2. `OPTIMIZE FOR (@p = val)`** | 提示优化器按典型大/常规参数编译 | 明确存在稳定主干业务分布，希望固定生成稳健的 `Hash Join` / `Scan` 计划 |
| **3. 覆盖索引消除路径分叉** | 让大小租户共用同一高效覆盖索引 | **最根本的治本方案**，彻底消除 `Key Lookup` 引发的计划摇摆 |
| **4. 拆分存储过程分支** | 按参数路由至 `sp_QueryBigTenant` / `sp_QuerySmallTenant` | 极高频核心接口，既保计划缓存又兼顾两套最优计划 |
| **5. SQL Server 2022 PSP 优化** | 兼容级别 `160` 自动启用 **Parameter Sensitive Plan Optimization** | 引擎自动按数据量级（小/中/大）为同一参数化查询维护**最多 3 个独立执行计划** |

> 避坑提示：**千万不要**为了“绕开参数嗅探”盲目在存储过程内部把入参赋值给局部变量（`DECLARE @local = @param`）。局部变量会彻底屏蔽直方图统计信息，迫使优化器使用固定密度估值（Density Vector）或硬编码猜值（如 `<` 猜 30%、`BETWEEN` 猜 9%），往往导致大小租户全部退化为次优计划。

## Query Store（查询存储）与自动计划纠正

自 SQL Server 2016 引入、并在 **SQL Server 2022 默认对新建数据库开启**的 `Query Store`，相当于数据库的“黑匣子（Flight Data Recorder）”，持久保存历史查询文本、多版本执行计划、运行时指标及等待统计（即使实例重启也不丢失）。

```sql
-- 1. 生产环境推荐的 Query Store 配置参数（控制磁盘上限与采集精度）
ALTER DATABASE [OrderDB] SET QUERY_STORE = ON (
    OPERATION_MODE = READ_WRITE,
    CLEANUP_POLICY = (STALE_QUERY_THRESHOLD_DAYS = 30),
    DATA_FLUSH_INTERVAL_SECONDS = 900,
    INTERVAL_LENGTH_MINUTES = 60,
    MAX_STORAGE_SIZE_MB = 2048,
    QUERY_CAPTURE_MODE = AUTO,            -- 忽略偶发极低开销的即席查询，降低开销
    SIZE_BASED_CLEANUP_MODE = AUTO,       -- 逼近上限自动清理旧数据，防切为 READ_ONLY
    MAX_PLANS_PER_QUERY = 200
);

-- 2. 开启自动计划纠正（Automatic Plan Correction，需 Enterprise 版）：检测到计划回归自动回退
ALTER DATABASE [OrderDB] SET AUTOMATIC_TUNING (FORCE_LAST_GOOD_PLAN = ON);
```

### 排查计划回归与手工强制计划（Force Plan）

当核心接口突然抖动时，直接通过 Query Store 对比同一 `query_id` 在不同 `plan_id` 下的平均耗时，并一键锁定历史最优计划（无需改代码或重启应用）：

```sql
-- 查找存在多个执行计划且性能剧烈波动的回归查询
SELECT TOP (10)
    q.query_id,
    p.plan_id,
    COUNT(DISTINCT p.plan_id) OVER (PARTITION BY q.query_id) AS plan_count,
    ROUND(AVG(rs.avg_duration) / 1000.0, 2) AS avg_duration_ms,
    ROUND(AVG(rs.avg_logical_io_reads), 0) AS avg_reads,
    SUM(rs.count_executions) AS total_execs,
    LEFT(qt.query_sql_text, 120) AS sql_snippet
FROM sys.query_store_query AS q
JOIN sys.query_store_query_text AS qt ON q.query_text_id = qt.query_text_id
JOIN sys.query_store_plan AS p ON q.query_id = p.query_id
JOIN sys.query_store_runtime_stats AS rs ON p.plan_id = rs.plan_id
JOIN sys.query_store_runtime_stats_interval AS rsi ON rs.runtime_stats_interval_id = rsi.runtime_stats_interval_id
WHERE rsi.start_time >= DATEADD(DAY, -7, SYSUTCDATETIME())
GROUP BY q.query_id, p.plan_id, LEFT(qt.query_sql_text, 120)
ORDER BY avg_duration_ms DESC;

-- 紧急止血：强制将 query_id = 1042 锁定到最优历史计划 plan_id = 318
EXEC sp_query_store_force_plan @query_id = 1042, @plan_id = 318;

-- 待根治索引或统计信息后解除强制（避免长期锁死在过时结构上）
EXEC sp_query_store_unforce_plan @query_id = 1042, @plan_id = 318;
```

## SQL Server 2019/2022 智能查询处理（IQP）红利

将数据库兼容级别升级至 `150`（2019）或 `160`（2022），无需修改业务代码即可自动获得多项优化器纠偏能力：

- **表变量延迟编译（Table Variable Deferred Compilation）**：不再默认将 `@tbl` 写死估值为 `1 行`，而是等到实际写入行数可见后再编译，彻底解决表变量引发的 `Nested Loops` 灾难。
- **内存授予反馈（Memory Grant Feedback）**：自动记忆上次执行是发生 TempDB 溢出还是过度申请内存，并在后续执行中动态微调内存授予；SQL Server 2022 更支持将反馈结果**持久化到 Query Store**，重启不丢失。
- **标量 UDF 内联（Scalar UDF Inlining）**：将符合条件的 T-SQL 标量函数自动改写为集合关系表达式，消除逐行上下文切换瓶颈。
