## 核心实时活动会话巡检（DMV / DMF）

SQL Server 的动态管理视图（DMV）与函数（DMF）直接暴露引擎内部内存、线程、锁、I/O 与执行计划状态。生产一线排查性能突发抖动时，首选基于 `sys.dm_exec_requests` 捕获当前所有活跃请求快照（社区亦广泛搭配 `sp_WhoIsActive`）：

```sql
-- 生产一线实时活跃请求全景巡检（等价轻量版 sp_WhoIsActive）
SELECT
    r.session_id,
    r.blocking_session_id AS blk_by,
    DB_NAME(r.database_id) AS db_name,
    r.status,
    r.command,
    r.wait_type,
    r.wait_time / 1000.0 AS wait_sec,
    r.wait_resource,
    r.cpu_time / 1000.0 AS cpu_sec,
    r.total_elapsed_time / 1000.0 AS elapsed_sec,
    r.logical_reads,
    r.writes,
    mg.requested_memory_kb / 1024 AS req_mem_mb,
    mg.granted_memory_kb / 1024 AS grant_mem_mb,
    s.host_name,
    s.login_name,
    s.program_name,
    SUBSTRING(st.text, (r.statement_start_offset / 2) + 1,
        ((CASE r.statement_end_offset WHEN -1 THEN DATALENGTH(st.text) ELSE r.statement_end_offset END
          - r.statement_start_offset) / 2) + 1) AS running_stmt
FROM sys.dm_exec_requests AS r
JOIN sys.dm_exec_sessions AS s ON r.session_id = s.session_id
LEFT JOIN sys.dm_exec_query_memory_grants AS mg ON r.session_id = mg.session_id
OUTER APPLY sys.dm_exec_sql_text(r.sql_handle) AS st
WHERE r.session_id <> @@SPID
  AND s.is_user_process = 1
ORDER BY r.total_elapsed_time DESC;
```

## Wait Stats 等待统计分析体系

SQL Server 性能调优的黄金法则是 **“遵循等待统计（Follow the Waits）”**：每当工作线程因锁、磁盘 I/O、内存、网络或日志同步而挂起时，SQLOS 都会精确累加到 `sys.dm_os_wait_stats`。分析前必须剔除 `SLEEP_TASK`、`BROKER_EVENTHANDLER`、`LAZYWRITER_SLEEP` 等无害后台空闲等待。

```sql
-- 过滤良性空闲等待后，输出 Top 15 核心性能瓶颈等待类型
WITH Waits AS (
    SELECT
        wait_type,
        wait_time_ms / 1000.0 AS wait_sec,
        (wait_time_ms - signal_wait_time_ms) / 1000.0 AS resource_sec,
        signal_wait_time_ms / 1000.0 AS signal_sec,
        waiting_tasks_count,
        100.0 * wait_time_ms / SUM(wait_time_ms) OVER () AS pct
    FROM sys.dm_os_wait_stats
    WHERE wait_type NOT IN (
        N'SLEEP_TASK', N'SLEEP_SYSTEMTASK', N'LAZYWRITER_SLEEP', N'RESOURCE_QUEUE',
        N'SQLTRACE_BUFFER_FLUSH', N'SQLTRACE_INCREMENTAL_FLUSH_SLEEP', N'XE_TIMER_EVENT',
        N'XE_DISPATCHER_WAIT', N'FT_IFTS_SCHEDULER_IDLE_WAIT', N'LOGMGR_QUEUE',
        N'CHECKPOINT_QUEUE', N'REQUEST_FOR_DEADLOCK_SEARCH', N'BROKER_TO_FLUSH',
        N'BROKER_TASK_STOP', N'BROKER_EVENTHANDLER', N'WAITFOR', N'HADR_FILESTREAM_IOMGR_IOCOMPLETION',
        N'DIRTY_PAGE_POLL', N'SP_SERVER_DIAGNOSTICS_SLEEP', N'QDS_PERSIST_TASK_MAIN_LOOP_SLEEP',
        N'QDS_ASYNC_QUEUE', N'QDS_CLEANUP_STALE_QUERIES_TASK_MAIN_LOOP_SLEEP', N'SOS_WORK_DISPATCHER'
    )
      AND waiting_tasks_count > 0
)
SELECT TOP (15)
    wait_type,
    CAST(wait_sec AS DECIMAL(14, 2)) AS total_wait_sec,
    CAST(resource_sec AS DECIMAL(14, 2)) AS resource_wait_sec,
    CAST(signal_sec AS DECIMAL(14, 2)) AS signal_wait_sec,
    waiting_tasks_count,
    CAST(pct AS DECIMAL(5, 2)) AS wait_pct
FROM Waits
ORDER BY wait_sec DESC;
```

### 生产高频 Wait Type 根因对照表

| Wait Type | 归属子系统 | 根因诊断与首要优化动作 |
| :--- | :--- | :--- |
| `CXPACKET` / `CXCONSUMER` | 并行查询 | 并行线程工作负载不均；检查 `MAXDOP` 与 `Cost Threshold for Parallelism`（默认 5 过低）以及统计信息是否过时 |
| `SOS_SCHEDULER_YIELD` | CPU 调度 | CPU 饱和或高频自旋计算；定位高 `worker_time` SQL、检查 `signal_wait` 占比（> 25% 表明严重缺 CPU） |
| `PAGEIOLATCH_SH` / `EX` | 磁盘数据页 I/O | 物理读盘等待；排查全表扫描缺失索引、内存不足导致 Buffer Pool 频繁换页或存储阵列 IOPS 瓶颈 |
| `WRITELOG` | 事务日志磁盘 | 日志块落盘延迟；核查 `.ldf` 磁盘写延迟（应 < 2ms）、减少高频单行隐式小事务并合并批量提交 |
| `LCK_M_*` (`S`/`X`/`IX`/`Sch-M`) | 锁阻塞 | 锁竞争或长事务；排查 Blocking Tree、开启 RCSI 消除读写阻塞、缩短事务范围 |
| `PAGELATCH_UP` / `EX` | 内存页闩锁 | 典型为 `tempdb` PFS/GAM 争用或递增主键尾页热插（Last-Page Insert Contention） |
| `RESOURCE_SEMAPHORE` | 查询内存授予 | 大排序/哈希查询等待工作空间内存；排查过宽列与统计信息偏斜，防内存授予风暴 |
| `HADR_SYNC_COMMIT` | Always On 同步 | 主库等待同步辅助副本落盘确认；检查跨节点网络 RTT、副本 `.ldf` 磁盘性能或重做队列积压 |
| `ASYNC_NETWORK_IO` | 客户端消费慢 | SQL Server 已产出结果但应用端逐行拉取处理过慢（或拉取百万行未分页），并非数据库本身慢 |

## 磁盘文件延迟与生产告警阈值基线

利用 `sys.dm_io_virtual_file_stats` 可精确量化每个 `.mdf/.ndf/.ldf` 文件的平均读写延迟（毫秒）：

```sql
-- 统计各数据库文件的平均读写 I/O 延迟（自实例启动累计，巡检建议取 5 分钟差值快照）
SELECT
    DB_NAME(vfs.database_id) AS db_name,
    mf.name AS logical_file,
    mf.type_desc,
    LEFT(mf.physical_name, 3) AS drive,
    vfs.num_of_reads,
    vfs.num_of_writes,
    CASE WHEN vfs.num_of_reads = 0 THEN 0 ELSE vfs.io_stall_read_ms / vfs.num_of_reads END AS avg_read_ms,
    CASE WHEN vfs.num_of_writes = 0 THEN 0 ELSE vfs.io_stall_write_ms / vfs.num_of_writes END AS avg_write_ms
FROM sys.dm_io_virtual_file_stats(NULL, NULL) AS vfs
JOIN sys.master_files AS mf
    ON vfs.database_id = mf.database_id AND vfs.file_id = mf.file_id
ORDER BY avg_write_ms DESC, avg_read_ms DESC;
```

| 监控指标 | 健康基线 | Warning（警告） | Critical（紧急告警） |
| :--- | :--- | :--- | :--- |
| CPU 使用率（SQL 进程） | < 65% | 75% 持续 5m | ≥ 90% 持续 3m |
| `Signal Wait` 占总等待比例 | < 15% | 20% ~ 25% | > 25%（CPU 调度队列积压） |
| 数据文件（`.mdf/.ndf`）读写延迟 | < 5 ms（SSD） | 10 ~ 20 ms | > 25 ms |
| 事务日志（`.ldf`）写入延迟 | < 2 ms | 3 ~ 5 ms | > 10 ms（直接拖慢全库 TPS） |
| `Page Life Expectancy (PLE)` | > (BufferPool_GB / 4) × 300s | 跌破基线 50% | 骤降 > 50% 或 < 300s |
| 长事务持续时间 / 锁阻塞时长 | < 10 s | > 30 s | > 60 s 且阻塞会话 > 10 |
| `TempDB` 空间使用率 | < 60% | 75% | ≥ 90% |

## Extended Events（扩展事件）替代 SQL Profiler

**严禁在生产环境直接打开图形化 SQL Server Profiler 抓全量 Trace**——Profiler 底层采用老旧 SQL Trace，在高频 OLTP 实例上可额外吃掉 15%~30% CPU 甚至拖垮实例。生产标准方案是采用极低开销的 **Extended Events（XEvents）**捕获慢查询（> 2 秒）与超时中止事件：

```sql
-- 创建轻量级生产慢查询与客户端超时（Attention）捕获会话，输出到滚动文件
CREATE EVENT SESSION [xe_slow_and_timeout] ON SERVER
ADD EVENT sqlserver.rpc_completed (
    ACTION (sqlserver.client_app_name, sqlserver.client_hostname, sqlserver.database_name, sqlserver.username)
    WHERE (duration > 2000000 OR result = 2)  -- 耗时 > 2s (微秒) 或客户端取消超时
),
ADD EVENT sqlserver.sql_batch_completed (
    ACTION (sqlserver.client_app_name, sqlserver.client_hostname, sqlserver.database_name, sqlserver.username)
    WHERE (duration > 2000000 OR result = 2)
)
ADD TARGET package0.event_file (
    SET filename = N'D:\SQLAudit\xe_slow_and_timeout.xel',
        max_file_size = 100,         -- 单文件 100MB
        max_rollover_files = 10      -- 最多保留 10 个滚动文件（1GB 封顶）
)
WITH (
    MAX_MEMORY = 4096 KB,
    EVENT_RETENTION_MODE = ALLOW_SINGLE_EVENT_LOSS, -- 极端压力下宁丢事件不卡业务
    MAX_DISPATCH_LATENCY = 5 SECONDS,
    STARTUP_STATE = ON
);
ALTER EVENT SESSION [xe_slow_and_timeout] ON SERVER STATE = START;
```

> 巡检避坑：DMV 中的 `sys.dm_os_wait_stats`、`sys.dm_io_virtual_file_stats` 与 `sys.dm_db_index_usage_stats` 均为**自实例启动以来的历史累计值**。切忌直接拿启动 200 天的累计值去诊断今天早上的突发性抖动——应通过 Prometheus `mssql_exporter` 或定时采样表做 **5 分钟差值（Delta）**监控。
