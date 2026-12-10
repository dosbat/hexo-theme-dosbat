## 锁粒度、锁模式与锁升级机制

SQL Server 锁管理器支持多粒度加锁层级：`RID/KEY`（行） → `PAGE`（8KB 页） → `OBJECT`（整表/分区），并借助**意向锁（`IS` / `IX` / `SIX`）**自顶向下快速探测冲突，避免遍历数百万行锁。

| 锁模式 | 缩写 | 典型操作 | 兼容性要点 |
| :--- | :--- | :--- | :--- |
| 共享锁（Shared） | `S` | 默认 `READ COMMITTED` 下的 `SELECT` 读操作 | 与 `S`/`IS` 兼容，与 `X`/`IX` 互斥 |
| 更新锁（Update） | `U` | `UPDATE`/`DELETE` 搜索定位阶段，防止双 `S` 锁同时升 `X` 锁引发转化死锁 | 与 `S` 兼容，但与另一个 `U` 锁互斥 |
| 排他锁（Exclusive） | `X` | 数据修改（`INSERT`/`UPDATE`/`DELETE`）直至事务提交释放 | 与除 `NOLOCK` 外所有锁冲突 |
| 架构稳定/修改锁 | `Sch-S` / `Sch-M` | 查询编译持 `Sch-S`；DDL（`ALTER TABLE` / `INDEX REBUILD`）持 `Sch-M` | `Sch-M` 阻塞一切读写（含 `NOLOCK`），大表 DDL 易引发雪崩 |

### 锁升级（Lock Escalation）触发条件与控制

单个行锁占用约 `96 Bytes` 内存。当单条语句在单个索引/堆表上持有的行锁或页锁数量达到 **5,000 个**（或锁内存超过非 AWE 内存的 40%），SQL Server 会尝试将数千个行锁/页锁**直接升级为整表排他锁（`OBJECT X`）**，导致整张表瞬间阻塞。

- **批量更新拆分**：大批量 `DELETE/UPDATE` 务必按 `TOP (2000)` 分批提交，确保单批远低于 5,000 锁阈值。
- **分区表改为分区级升级**：默认升级到 `TABLE` 级别，分区表强烈建议显式调整为 `AUTO`（仅升级到单个分区 `HoBT` 级）。

```sql
-- 将分区表锁升级策略调整为分区级（AUTO），避免清理历史分区锁死热分区
ALTER TABLE dbo.OrderHistory SET (LOCK_ESCALATION = AUTO);

-- 安全分批删除示例：控制单事务锁数量在 2000 以内并避免日志暴涨
DECLARE @Rows INT = 1;
WHILE @Rows > 0
BEGIN
    DELETE TOP (2000)
    FROM dbo.AuditLog
    WHERE created_at < DATEADD(DAY, -90, SYSUTCDATETIME());
    SET @Rows = @@ROWCOUNT;
    WAITFOR DELAY '00:00:00.050';
END;
```

## 隔离级别对比与 RCSI 读已提交快照隔离

与 MySQL InnoDB、PostgreSQL、Oracle 默认“读写互不阻塞”不同，**SQL Server 本地新建数据库默认采用悲观锁模式的 `READ COMMITTED`**——写事务持有 `X` 锁直到提交，并发 `SELECT` 申请 `S` 锁会被直接阻塞；反之，全表扫描长查询也会短暂阻塞写入。

| 隔离级别 | 底层机制 | 脏读 | 不可重复读 | 幻读 | 读写互相阻塞 | 生产定位 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `READ UNCOMMITTED` (`NOLOCK`) | 不加共享锁 | 允许 | 允许 | 允许 | 否 | **严禁核心业务使用**（可能读到重复行、漏行或 Error 601） |
| `READ COMMITTED`（默认悲观） | 读加 `S` 锁，读完行即释放 | 禁止 | 允许 | 允许 | **是** | 传统高并发 OLTP 阻塞与死锁重灾区 |
| **`RCSI`**（库级乐观开关） | 行版本存储于 `tempdb`（14B 指针），语句级快照 | 禁止 | 允许 | 允许 | **否** | **现代 OLTP 生产强烈推荐**（Azure SQL 默认开启） |
| `SNAPSHOT` | 事务级行版本快照 + 写写更新冲突检测（Error 3960） | 禁止 | 禁止 | 禁止 | **否** | 适合需要事务内多次读取一致视图的报表/对账逻辑 |
| `REPEATABLE READ` / `SERIALIZABLE` | 共享锁持至事务结束 / 范围键锁（Range Lock） | 禁止 | 禁止 | 仅后者禁止 | **严重阻塞** | 仅用于极短的金融/库存关键代码段 |

### 生产开启 RCSI 的标准操作

开启 `READ_COMMITTED_SNAPSHOT` 后，客户端代码**无需修改任何事务隔离级别声明**，原有的 `READ COMMITTED` 查询会自动切换为无锁行版本快照读：

```sql
-- 检查当前各库快照隔离配置状态
SELECT name, is_read_committed_snapshot_on, snapshot_isolation_state_desc
FROM sys.databases
WHERE database_id > 4;

-- 在维护窗口开启 RCSI（需要瞬间独占数据库连接，建议先切停应用或带超时回滚）
ALTER DATABASE [OrderDB] SET READ_COMMITTED_SNAPSHOT ON WITH ROLLBACK IMMEDIATE;
```

> 关键注意点：开启 RCSI 后，每条被更新的数据行需额外追加 **14 字节版本指针**（可能触发少量页拆分），且旧版本写入 `tempdb`（启用 ADR 后存入本库 PVS）。务必提前确保 `tempdb` 磁盘容量充足并监控长事务。

## 实时锁阻塞链定位（Blocking Tree）

生产突发大面积超时，第一步应精准找出处于最顶端的 **源头阻塞者（Head Blocker）**，切勿盲目 `KILL` 处于中间层的受害会话：

```sql
-- 递归定位阻塞树与最顶层源头会话（Head Blocker）
WITH BlockingTree AS (
    SELECT
        r.session_id,
        r.blocking_session_id,
        r.wait_type,
        r.wait_time / 1000.0 AS wait_sec,
        r.status,
        s.login_name,
        s.host_name,
        s.program_name,
        st.text AS sql_text
    FROM sys.dm_exec_sessions AS s
    LEFT JOIN sys.dm_exec_requests AS r ON s.session_id = r.session_id
    OUTER APPLY sys.dm_exec_sql_text(r.sql_handle) AS st
    WHERE s.is_user_process = 1
)
SELECT
    b.session_id,
    b.blocking_session_id,
    CASE WHEN b.blocking_session_id = 0 OR b.blocking_session_id IS NULL THEN 'HEAD_BLOCKER' ELSE 'BLOCKED' END AS role_type,
    b.wait_type,
    b.wait_sec,
    b.login_name,
    b.host_name,
    b.program_name,
    ISNULL(b.sql_text, ib.event_info) AS current_or_last_sql
FROM BlockingTree AS b
OUTER APPLY sys.dm_exec_input_buffer(b.session_id, NULL) AS ib
WHERE b.blocking_session_id > 0
   OR b.session_id IN (SELECT blocking_session_id FROM BlockingTree WHERE blocking_session_id > 0)
ORDER BY b.blocking_session_id, b.wait_sec DESC;
```

## 死锁图（Deadlock Graph）抓取与剖析

SQL Server 的后台 `Lock Monitor` 线程默认每 `5 秒` 检测一次循环等待（若近期刚发生过死锁则动态缩短检测间隔），并选择**回滚日志量最小**的事务作为牺牲品（Victim），向客户端抛出 **Error 1205**。

SQL Server 内置的 `system_health` 扩展事件会话默认持续捕获每一次死锁的完整 XML 死锁图，无需提前开启 Trace Flag `1222` 即可回溯：

```sql
-- 直接从内置 system_health 环形缓冲提取最近发生的 XML 死锁图
SELECT TOP (10)
    XEvent.query('(event/data/value/deadlock)[1]') AS DeadlockGraph,
    XEvent.value('(event/@timestamp)[1]', 'datetime2') AS EventTimeUTC
FROM (
    SELECT CAST(target_data AS XML) AS TargetData
    FROM sys.dm_xe_session_targets AS st
    JOIN sys.dm_xe_sessions AS s ON s.address = st.event_session_address
    WHERE s.name = 'system_health' AND st.target_name = 'ring_buffer'
) AS Data
CROSS APPLY TargetData.nodes('RingBufferTarget/event[@name="xml_deadlock_report"]') AS XEventData(XEvent)
ORDER BY EventTimeUTC DESC;
```

### 高频死锁模式与根治手段

1. **Key Lookup 读写互锁死锁**：会话 A 按非聚集索引 `SELECT`（先拿索引 `S` 锁再回表申请聚集索引 `S` 锁），同时会话 B `UPDATE` 同一行（先拿聚集索引 `X` 锁再更新非聚集索引申请 `X` 锁）。**根治**：用 `INCLUDE` 覆盖索引消除回表，或直接开启 **RCSI**。
2. **反序更新多表/多行死锁**：会话 A 先改订单再改库存，会话 B 先改库存再改订单。**根治**：在代码层强制统一所有事务的表与主键更新顺序（如按 `id ASC` 排序后逐条更新）。
3. **无索引外键导致级联扫描死锁**：删除父表记录时，若子表外键列无索引，引擎会对子表全表加锁校验外键引用。**根治**：生产规范强制为所有外键列建立非聚集索引。
4. **滥用 `WITH (NOLOCK)` 掩盖阻塞**：`NOLOCK` 虽能跳过行锁，但在页拆分时可能漏读已提交记录或重复读到同一行两次，甚至触发 `Error 601` 报错。切勿将其作为防阻塞银弹，正确方案是开启 **RCSI** 并优化索引。
