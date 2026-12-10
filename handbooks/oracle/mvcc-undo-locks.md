## MVCC 多版本读一致性与 SCN 机制

Oracle 是业界最早全面落地 **多版本并发控制（MVCC）** 的关系型数据库，核心承诺是 **"读不阻塞写，写不阻塞读"**（Readers never block writers, writers never block readers）。

其底层依托全局单调递增的逻辑时钟 **SCN（System Change Number）** 与 **Undo 表空间** 协同实现：

1. **语句级读一致性（默认 `READ COMMITTED`）**：当一条 `SELECT` 语句启动时，Oracle 记录当前时刻的全局快照号 `Query SCN`。
2. **ITL 事务槽校验**：扫描数据块时，检查块头 `ITL（Interested Transaction List）` 槽位及行头锁字节（Lock Byte）。若某数据块的最新修改 SCN ≤ `Query SCN` 且已提交，则直接读取当前块（Current Mode）。
3. **CR 块（Consistent Read Block）构造**：若发现该数据块存在未提交事务，或最新提交的 SCN > `Query SCN`，Oracle 会在 `Buffer Cache` 中克隆该块，并顺着行指针前往 **Undo Segment** 逐层回滚应用前镜像（Before Image），直到构造出一个 SCN ≤ `Query SCN` 的历史一致读版本（CR 块）。
4. **延迟块清除（Delayed Block Cleanout）**：当大批量 `UPDATE/DELETE` 修改的数据块在 `COMMIT` 前已被 `DBWn` 刷盘，提交时 Oracle 仅更新 Undo 段头的事务表而不重新读盘清除每个数据块的锁标记；下一次查询访问该块时会自动完成清除——若此时对应 Undo 事务槽已被覆盖，则可能触发 `ORA-01555`。

| 隔离级别 | Oracle 支持情况 | 脏读 | 不可重复读 | 幻读 | 实现机制与说明 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `READ UNCOMMITTED` | 不支持 | — | — | — | Oracle 彻底禁止脏读 |
| `READ COMMITTED`（默认） | 支持 | 否 | 是 | 是 | 每条 SQL 语句获取独立 Query SCN；写冲突等待行锁释放后重读最新提交版本（Write Consistency Restart） |
| `SERIALIZABLE` | 支持 | 否 | 否 | 否 | 事务级快照 SCN；若并发修改同一行，后提交者直接报错 `ORA-08177: can't serialize access for this transaction` |
| `READ ONLY`（扩展） | 支持 | 否 | 否 | 否 | 整个事务锁定开启瞬间的 SCN，适合跨多表的一致性报表导出 |

## Undo 表空间治理与 ORA-01555 剖析

Undo 段同时承载三大核心职责：**事务回滚（Rollback）**、**实例崩溃恢复回滚** 与 **MVCC 读一致性历史版本构造**。

### Undo 区（Extent）的三种状态

- **`ACTIVE`**：包含尚未提交的活跃事务，绝对不可被覆盖。若所有空间均为 `ACTIVE`，新写入直接报 `ORA-30036: unable to extend segment in undo tablespace`。
- **`UNEXPIRED`**：事务已提交，但保留时长尚未超过 `UNDO_RETENTION`（默认 `900` 秒）。普通模式下若表空间紧缺仍会被迫覆盖，从而引发正在运行的长查询报 **`ORA-01555: snapshot too old`**。
- **`EXPIRED`**：已超过保留时长，可随时安全复用。

> 自动调优提示：对于启用了 `AUTOEXTEND ON` 的 Undo 表空间，Oracle 会以 `UNDO_RETENTION` 为下限自动调节 `TUNED_UNDORETENTION`；对于固定大小（`AUTOEXTEND OFF`）的 Undo 表空间，Oracle 会忽略较小的 `UNDO_RETENTION`，按当前空间容量与写入速率尽可能延长保留时间。

```sql
-- 1. 监控 Undo 表空间三态分布（ACTIVE 过高查长事务；UNEXPIRED 频繁被盗用则需扩容）
SELECT tablespace_name, status,
       COUNT(*) AS extent_cnt,
       ROUND(SUM(bytes) / 1024 / 1024, 1) AS size_mb
FROM   dba_undo_extents
GROUP  BY tablespace_name, status
ORDER  BY tablespace_name, status;

-- 2. 检查最近 24 小时 Undo 产出峰值、自动保留时长及 ORA-01555 / 空间不足计数
SELECT TO_CHAR(begin_time, 'MM-DD HH24:MI') AS win_start,
       undoblks,
       txncount,
       maxquerylen AS max_qry_sec,
       tuned_undoretention,
       ssolderrcnt AS ora01555_cnt,
       nospaceerrcnt AS ora30036_cnt
FROM   v$undostat
WHERE  begin_time >= SYSDATE - 1
AND    (ssolderrcnt > 0 OR nospaceerrcnt > 0 OR maxquerylen > 1800)
ORDER  BY begin_time DESC;

-- 3. 排查占用 Undo 最多、运行最久的未提交活跃事务
SELECT s.sid, s.serial#, s.username, s.machine, s.status,
       t.start_time,
       ROUND(t.used_ublk * 8 / 1024, 1) AS undo_mb,
       t.used_urec AS undo_records,
       s.sql_id
FROM   v$transaction t
JOIN   v$session s ON t.ses_addr = s.saddr
ORDER  BY t.used_ublk DESC;
```

## 锁机制详解：TX 行锁、TM 表锁与外键陷阱

Oracle 的锁信息直接存储在数据块行头（而非全局内存锁表），因此**永远不会发生锁升级（No Lock Escalation）**——即使单事务锁定一亿行，也不会额外消耗内存或升级为表锁。

- **`TX`（Transaction Lock，事务行锁）**：任何 `INSERT/UPDATE/DELETE` 或 `SELECT ... FOR UPDATE` 都会在受影响行上施加排他行锁（Mode 6）。冲突等待事件为 `enq: TX - row lock contention`；若是唯一键冲突等待，则表现为 Mode 4 等待；若数据块 ITL 槽位不足无法扩展（`PCTFREE` 过小），表现为 `enq: TX - allocate ITL entry`。
- **`TM`（DML Table Lock，表级意向锁）**：执行 DML 时自动在表上加 Mode 3（Row-X）意向锁，防止并发 `DDL`（如 `DROP TABLE`/`ALTER TABLE` 需 Mode 6 Exclusive 锁）破坏表结构。
- **无索引外键引发的致命全表锁（`enq: TM - contention`）**：当子表存在外键指向父表主键，且**子表外键列未创建索引**时，一旦父表执行 `DELETE` 或更新主键值，Oracle 必须对整个子表施加 Mode 4/5 级 TM 锁以校验引用完整性，瞬间阻塞子表所有并发写入！**生产铁律：所有外键列必须 100% 建索引。**

```sql
-- 1. 一键定位阻塞树（Blocking Tree）：找出源头阻塞者与全部被阻塞会话
SELECT LPAD(' ', (LEVEL - 1) * 3) || s.sid || ',' || s.serial# AS sid_tree,
       s.username, s.machine, s.status, s.event,
       s.seconds_in_wait AS wait_sec,
       s.sql_id,
       (SELECT object_name FROM dba_objects WHERE object_id = s.row_wait_obj#) AS locked_obj
FROM   v$session s
WHERE  s.blocking_session IS NOT NULL
   OR  s.sid IN (SELECT blocking_session FROM v$session WHERE blocking_session IS NOT NULL)
START  WITH s.blocking_session IS NULL
CONNECT BY PRIOR s.sid = s.blocking_session;

-- 2. 自动化巡检缺失索引的外键（上线前必查项！）
SELECT c.owner, c.table_name, c.constraint_name,
       LISTAGG(cc.column_name, ',') WITHIN GROUP (ORDER BY cc.position) AS fk_cols
FROM   dba_constraints c
JOIN   dba_cons_columns cc ON c.owner = cc.owner AND c.constraint_name = cc.constraint_name
WHERE  c.constraint_type = 'R'
AND    c.owner NOT IN ('SYS', 'SYSTEM')
AND    NOT EXISTS (
  SELECT 1 FROM dba_ind_columns ic
  WHERE  ic.table_owner = c.owner
  AND    ic.table_name  = c.table_name
  AND    ic.column_name = cc.column_name
  AND    ic.column_position = cc.position
)
GROUP  BY c.owner, c.table_name, c.constraint_name;
```

## 死锁（ORA-00060）检测与 Trace 解读

当会话 A 持有行 1 等待行 2、同时会话 B 持有行 2 等待行 1 时形成死锁环。Oracle 会在约 **3 秒内**自动检测死锁，**仅回滚引发闭环的那一条语句**（注意：不是回滚整个事务！），向该会话抛出 `ORA-00060: deadlock detected while waiting for resource`，并在 `alert.log` 与诊断目录生成完整 `.trc` 追踪文件。

阅读死锁 `.trc` 文件核心只需看 **Deadlock Graph** 中的 `Hold / Wait` 锁模式组合：

```text
Deadlock graph:
                       ---------Blocker(s)--------  ---------Waiter(s)---------
Resource Name          process session holds waits  process session holds waits
TX-000a0012-00003c41        45     312     X             52     418           X
TX-00070004-00001a99        52     418     X             45     312           X
```

| 死锁图模式（Hold / Wait） | 典型根因 | 针对性根治方案 |
| :--- | :--- | :--- |
| `TX` Hold=`X`, Wait=`X` | 经典应用层双向乱序更新同一批记录 | 业务代码对批量更新的 ID 列表**按升序排序后再加锁更新** |
| `TX` Hold=`X`, Wait=`S`（Mode 4） | 并发插入相同唯一索引/主键，或并发插入冲突的 Bitmap 索引，或数据块 ITL 槽不足 | 检查唯一键幂等逻辑；剔除 OLTP Bitmap 索引；调高热点表 `INITRANS 16` 与 `PCTFREE 20` |
| `TM` Hold=`SX`, Wait=`SSX` | **子表外键缺失索引**导致父表删除触发子表级锁相互死锁 | 为子表外键列补建 B-Tree 索引（可 `ONLINE` 创建） |

## 常见误区与生产巡检要点

1. **误以为 `ORA-00060` 会自动回滚整个事务**：Oracle 只回滚报错的那一条 SQL，事务中之前已执行的 DML 仍持有行锁！应用层捕获 `ORA-00060` 后**必须显式执行 `ROLLBACK`**，否则长驻悬空锁会迅速阻塞其他线程。
2. **用 `FOR UPDATE` 却忘了加 `WAIT n` 或 `SKIP LOCKED`**：高并发抢单/库存扣减使用无超时 `SELECT ... FOR UPDATE` 极易拖垮连接池；应改为 `SELECT ... FOR UPDATE WAIT 3` 快速失败，或任务队列表使用 `FOR UPDATE SKIP LOCKED` 无阻塞并发消费。
3. **对整个库盲目开启 `RETENTION GUARANTEE`**：若为 Undo 表空间强制开启 `RETENTION GUARANTEE`，当空间满时宁可让业务写入报 `ORA-30036` 失败也绝不覆盖 `UNEXPIRED` 块，生产环境除特殊强审计/闪回窗口要求外应保持默认 `NOGUARANTEE`，优先通过扩容表空间与优化慢查询解决 `ORA-01555`。
