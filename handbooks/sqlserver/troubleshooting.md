## 生产高频报错速查总表

| 报错代码 / 现象 | 错误含义 | 第一时间定位指令 | 核心止血动作 |
| :--- | :--- | :--- | :--- |
| **Error 9002** | 事务日志已满（Transaction log is full） | 查 `sys.databases` 的 `log_reuse_wait_desc` | 按阻断原因补做 `BACKUP LOG` / 终止长事务 / 临时扩盘加日志 |
| **Error 1205** | 死锁牺牲品（Deadlock victim） | 查 `system_health` 里的 `xml_deadlock_report` | 应用端幂等重试；根治靠统一加锁顺序、覆盖索引或开启 RCSI |
| **Error 1222** | 锁请求超时（Lock request time out） | 跑 Blocking Tree 找 `Head Blocker` | 评估并终止源头长阻塞会话，排查缺索引全表锁与 `Sch-M` DDL |
| **Error 823 / 824 / 825** | 严重物理 I/O 读取错误 / 坏页 / 重试成功 | 查 `msdb.dbo.suspect_pages` 与 ErrorLog | **立刻停写评估磁盘阵列健康**，用干净备份执行单页还原或整库恢复 |
| **TempDB `PAGELATCH_UP`** | 内存分配位图页 `2:1:1`（PFS/GAM/SGAM）争用 | 查 `sys.dm_os_waiting_tasks` 的 `resource_description` | 扩容至 8 个等大 TempDB 文件，消除显式 DDL 改临时表 |
| **Error 18456** | 登录失败（Login failed） | 核查 SQL ErrorLog 里的 `State` 码 | 按 State 精确区分密码错（State 8）、禁用（State 7）、缺库权限（State 38） |

## 场景一：Error 9002 事务日志爆满急救 SOP

业务突然全部写入报错 `The transaction log for database 'OrderDB' is full due to '...'`。**绝对禁止在未搞清原因前直接切 `SIMPLE` 模式（会立刻破坏日志链并导致 AG/日志传送中断）！**

```sql
-- 第一步：查看日志无法截断的精确元凶与日志占用比例
SELECT
    d.name,
    d.recovery_model_desc,
    d.log_reuse_wait_desc,
    CAST(ls.used_log_space_in_percent AS DECIMAL(5,2)) AS log_used_pct,
    CAST(ls.total_log_size_in_bytes / 1048576.0 AS DECIMAL(10,1)) AS total_log_mb
FROM sys.databases AS d
CROSS APPLY sys.dm_db_log_space_usage AS ls
WHERE d.name = N'OrderDB';

-- 第二步：检查是否存在未提交的陈年活动事务（最常见元凶）
DBCC OPENTRAN (N'OrderDB');
```

按 `log_reuse_wait_desc` 精准对症止血：

- **`LOG_BACKUP`**：说明处于 `FULL` 模式但日志备份作业失败或久未运行。立刻执行一次 `BACKUP LOG [OrderDB] TO DISK = ... WITH COMPRESSION` 即可瞬间释放 VLF。若磁盘已 0 字节可用，可临时将日志备份到另一块空闲磁盘或高速网络共享。
- **`ACTIVE_TRANSACTION`**：用 `DBCC OPENTRAN` 找到阻塞会话 SPID，核查其 SQL 与事务状态；经业务确认后执行 `KILL <spid>` 释放（注意大事务未开 ADR 时回滚耗时较长，可用 `KILL <spid> WITH STATUSONLY` 查看进度）。
- **`AVAILABILITY_REPLICA` / `REPLICATION`**：检查 AG 辅助副本是否断连卡顿，或事务复制 Log Reader Agent 是否挂死；极端保命时可先在备用空盘添加一个临时辅助日志文件（`.ldf`）恢复写入，故障排除后再 `DBCC SHRINKFILE (EMPTYFILE)` 卸载临时日志文件。

## 场景二：Error 823 / 824 / 825 物理坏页与 I/O 损坏处置

- **Error 823**：操作系统直接返回硬 I/O 失败（磁盘离线、RAID 卡故障、坏道）。
- **Error 824**：OS 读出了数据页，但 SQL Server 校验页头 `CHECKSUM` 失败，证实发生了静默数据损坏（Torn Page / Bit Rot）。
- **Error 825**：读取重试后勉强成功，属于**硬件即将彻底崩盘的最高级预警**（默认仅写日志不中断业务，必须配置 SQL Agent 告警拦截！）。

```sql
-- 1. 立即查看受损页清单（event_type: 1=823/824, 2=Bad Checksum, 3=Torn Page）
SELECT
    DB_NAME(database_id) AS db_name,
    file_id, page_id, event_type, error_count, last_update_date
FROM msdb.dbo.suspect_pages;

-- 2. 查明坏页属于哪张表、哪个索引（若是非聚集索引，直接 DROP + CREATE 即可无损自愈！）
DBCC TRACEON (3604);
DBCC PAGE (N'OrderDB', 1, 148290, 0);  -- 查看 Metadata: ObjectId 与 IndexId

-- 3. 若损坏页属于聚集索引/数据页（Enterprise 版支持在线单页精准还原，无需停库！）
RESTORE DATABASE [OrderDB] PAGE = '1:148290'
FROM DISK = N'\\NAS01\SQLBackup\OrderDB\Full\OrderDB_Full_20261210.bak'
WITH NORECOVERY;
-- 随后按序补齐最新差异与全部日志（含最新尾日志），最后 WITH RECOVERY 即修复该页
```

> 致命红线：**切勿轻信网上教程直接运行 `DBCC CHECKDB ('OrderDB', REPAIR_ALLOW_DATA_LOSS)`**！该命令本质上是通过**直接粗暴删除受损数据页与索引行**强行抹平一致性，必然造成不可逆数据丢失且可能破坏外键业务完整性。有干净备份时，恢复备份永远是唯一正道！

## 场景三：TempDB `PAGELATCH_UP` 争用与高并发临时表风暴

当大促突发全局变慢，且 `sys.dm_os_waiting_tasks` 中大量会话出现 `wait_type = 'PAGELATCH_UP'` 且 `resource_description` 为 **`2:1:1`（PFS）**、**`2:1:2`（GAM）**或 **`2:1:3`（SGAM）**（首位 `2` 代表 `tempdb`），说明发生了典型 TempDB 分配页热点争用：

```sql
-- 精准定位正在争抢 TempDB 系统分配页（PFS/GAM/SGAM）的活跃会话
SELECT
    wt.session_id,
    wt.wait_type,
    wt.wait_duration_ms,
    wt.resource_description,
    CASE
        WHEN CAST(PARSENAME(REPLACE(wt.resource_description, ':', '.'), 1) AS INT) % 8088 = 1 THEN 'PFS'
        WHEN CAST(PARSENAME(REPLACE(wt.resource_description, ':', '.'), 1) AS INT) % 511232 = 2 THEN 'GAM'
        WHEN CAST(PARSENAME(REPLACE(wt.resource_description, ':', '.'), 1) AS INT) % 511232 = 3 THEN 'SGAM'
        ELSE 'DATA/SYSTEM_TABLE'
    END AS page_type,
    st.text AS sql_text
FROM sys.dm_os_waiting_tasks AS wt
JOIN sys.dm_exec_requests AS r ON wt.session_id = r.session_id
OUTER APPLY sys.dm_exec_sql_text(r.sql_handle) AS st
WHERE wt.wait_type LIKE 'PAGELATCH_%'
  AND wt.resource_description LIKE '2:%'
ORDER BY wt.wait_duration_ms DESC;
```

**三步根治**：① 按架构规范将 `tempdb` 扩充至 `8` 个完全等大的数据文件；② 避免在存储过程创建 `#tmp` 后再单独执行 `CREATE INDEX` 或 `ALTER TABLE`（这会破坏 SQL Server 的临时对象缓存机制，改为建表时内联定义 `PRIMARY KEY` / `INDEX`）；③ SQL Server 2019/2022 开启 `MEMORY_OPTIMIZED TEMPDB_METADATA = ON` 消除系统目录表页争用。

## 场景四：CPU 100%、线程池枯竭与连接风暴急救

当实例出现 `THREADPOOL` 等待或 SSMS 常规登录完全超时无法连入时，切勿直接重启服务（强杀会导致海量未提交事务进入漫长 Crash Recovery）：

1. **走专用管理员通道（DAC）急救接入**：使用 `sqlcmd -S ADMIN:SQL-PROD01,1434 -E` 绕开普通工作线程池，利用预留独立线程与内存瞬间连入实例。
2. **一刀切定位最耗 CPU 实时会话与最大连接来源**：

```sql
-- 1. 定位当前瞬时最消耗 CPU 与并发度最高的活跃查询
SELECT TOP (10)
    r.session_id, r.status, r.cpu_time, r.total_elapsed_time, r.logical_reads,
    r.dop, r.wait_type, s.host_name, s.program_name, LEFT(st.text, 200) AS sql_snippet
FROM sys.dm_exec_requests AS r
JOIN sys.dm_exec_sessions AS s ON r.session_id = s.session_id
OUTER APPLY sys.dm_exec_sql_text(r.sql_handle) AS st
WHERE r.session_id <> @@SPID
ORDER BY r.cpu_time DESC;

-- 2. 按来源主机与应用名聚合连接数，秒揪连接池泄漏或连接风暴源头
SELECT TOP (15)
    s.host_name, s.program_name, s.login_name,
    COUNT(*) AS total_conns,
    SUM(CASE WHEN s.status = 'running' THEN 1 ELSE 0 END) AS active_conns,
    SUM(CASE WHEN s.status = 'sleeping' THEN 1 ELSE 0 END) AS sleeping_conns
FROM sys.dm_exec_sessions AS s
WHERE s.is_user_process = 1
GROUP BY s.host_name, s.program_name, s.login_name
ORDER BY total_conns DESC;
```

3. **分级止血顺序**：先查是否因单条核心 SQL 发生参数嗅探计划回归（通过 Query Store 一键 `sp_query_store_force_plan` 秒级恢复），或临时调降 `MAXDOP` 缓解并行线程风暴；若系某只读报表/异常应用连接风暴引发，优先在应用侧熔断或使用 **Resource Governor** 将报表账号限流至 `MAX_CPU_PERCENT = 20`，保住核心交易链路存活。
