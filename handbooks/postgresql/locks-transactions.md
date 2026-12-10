## 事务隔离级别详解：RC、RR 与真正的 SSI 可串行化

PostgreSQL 严格遵循 SQL 标准并实现了基于 MVCC 的多版本并发控制。与 MySQL InnoDB 默认使用 `REPEATABLE READ`（并通过间隙锁/临键锁抑制幻读）不同，**PostgreSQL 默认隔离级别为 `READ COMMITTED`**，且其 `REPEATABLE READ` 基于严格快照隔离（Snapshot Isolation）天然避免幻读，而 `SERIALIZABLE` 则实现了无阻塞乐观冲突检测的 **SSI（Serializable Snapshot Isolation）**。

| 隔离级别 | 脏读 | 不可重复读 | 幻读 | 写偏斜（Write Skew） | 快照获取时机与生产特征 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `READ UNCOMMITTED` | 不允许 | 可能 | 可能 | 可能 | PostgreSQL 内部直接等同于 `READ COMMITTED`，绝不产生脏读 |
| `READ COMMITTED`（默认） | 不允许 | 可能 | 可能 | 可能 | **每条 SQL 语句开始时**重新获取最新快照；并发 `UPDATE` 同一行会等待并基于最新提交行重新评估 `WHERE`（`EvalPlanQual`） |
| `REPEATABLE READ` | 不允许 | 不允许 | 不允许 | **可能** | **整个事务第一条语句**固定快照；并发更新同一行直接报错 `ERROR: could not serialize access due to concurrent update`（`SQLSTATE 40001`），业务须重试 |
| `SERIALIZABLE`（SSI） | 不允许 | 不允许 | 不允许 | **不允许** | 通过 `SIRead` 谓词锁追踪读写依赖环（rw-antidependency），不阻塞读写，检测到串行化异常环时中止其一并返回 `40001` |

### 写偏斜（Write Skew）与 SSI 实战

典型写偏斜案例：医院排班规定至少留 1 名值班医生，当前 Alice 和 Bob 同时在班。两个 `REPEATABLE READ` 事务分别查询“在班人数 = 2 > 1”，随后事务 A 取消 Alice 排班、事务 B 取消 Bob 排班——因为修改的是**不同行**，互不产生行锁冲突，最终双双提交导致无人值班！

解决方案有两种：
1. **显式加锁（RC 下常用）**：对父级排班记录或聚合行执行 `SELECT ... FOR UPDATE` 强制串行化；
2. **提升至 `SERIALIZABLE`** 并配合客户端针对 `SQLSTATE 40001` 的幂等重试循环：

```sql
-- 在高一致性账务/排班场景开启可串行化隔离（配合应用层 40001 退避重试）
BEGIN ISOLATION LEVEL SERIALIZABLE;
SELECT count(*) FROM on_call_doctors WHERE shift_date = '2026-06-01' AND active = true;
-- 若 count >= 2 则更新当前医生状态
UPDATE on_call_doctors SET active = false WHERE doctor_id = 101 AND shift_date = '2026-06-01';
COMMIT;
-- 并发冲突方在 COMMIT 时将收到：ERROR: could not serialize access due to read/write dependencies among transactions
```

## 8 级表级锁矩阵与 DDL 锁升级风险

PostgreSQL 将表级锁由轻到重细分为 **8 个等级**，任何表访问都会先获取对应级别的表锁，理解这 8 级锁的冲突矩阵是杜绝线上 DDL 雪崩的前提：

| 等级 | 锁模式 | 典型触发 SQL | 主要冲突对象 |
| :--- | :--- | :--- | :--- |
| 1 | `ACCESS SHARE` | `SELECT` | 仅与 **8 级 `ACCESS EXCLUSIVE`** 冲突 |
| 2 | `ROW SHARE` | `SELECT ... FOR UPDATE / FOR SHARE` | 与 7、8 级冲突 |
| 3 | `ROW EXCLUSIVE` | `INSERT` / `UPDATE` / `DELETE` / `MERGE` | 与 5、6、7、8 级冲突 |
| 4 | `SHARE UPDATE EXCLUSIVE` | `VACUUM`（非 FULL）、`ANALYZE`、`CREATE INDEX CONCURRENTLY`、`ALTER TABLE VALIDATE CONSTRAINT` | 与自身及 5~8 级冲突（**不阻塞普通读写！**） |
| 5 | `SHARE` | 普通 `CREATE INDEX`（无 `CONCURRENTLY`） | **阻塞所有写操作（3 级）**，仅允许 `SELECT` |
| 6 | `SHARE ROW EXCLUSIVE` | `CREATE TRIGGER`、部分 `ALTER TABLE`（如 `ADD FOREIGN KEY`） | 阻塞写与自身，允许 `SELECT` |
| 7 | `EXCLUSIVE` | `REFRESH MATERIALIZED VIEW CONCURRENTLY` | 阻塞除 `SELECT` 之外的所有并发操作 |
| 8 | `ACCESS EXCLUSIVE` | `ALTER TABLE`（加/改列）、`DROP TABLE`、`TRUNCATE`、`VACUUM FULL`、`REINDEX`（非 CONCURRENTLY） | **与 1~8 级全部冲突，彻底阻断读写！** |

> **致命“锁队列饥饿（Lock Queueing）”陷阱**：即使一条 `ALTER TABLE ADD COLUMN` 执行本身只需 2 毫秒，只要当前表上有一条已运行 5 分钟的慢 `SELECT`（持 1 级锁），该 `ALTER TABLE` 申请 8 级锁就必须进入等待队列；**而排在该 `ALTER TABLE` 之后到达的所有新 `SELECT`/`INSERT`/`UPDATE`（即使只申请 1/3 级锁）都会被队列前面的 8 级锁全部挡住**，3 秒内瞬间打满整个连接池！因此线上任何 DDL **必须前置 `SET lock_timeout = '3s'`**。

## 行级锁模式与任务队列 `SKIP LOCKED`

PostgreSQL 没有独立的锁内存表存储每一把行锁（避免内存溢出），而是**直接将行锁信息写入元组头部的 `xmax` 与 `t_infomask` 字段**（多事务共享锁则写入 `pg_multixact`），因此理论上支持无限多行同时加锁。

| 行锁子句 | 锁强度 | 阻塞关系与典型用途 |
| :--- | :--- | :--- |
| `FOR UPDATE` | 最强行锁 | 阻塞其他 `UPDATE`/`DELETE` 及所有 `FOR ...` 锁定；用于扣库存、余额扣减等写前独占 |
| `FOR NO KEY UPDATE` | 次强行锁（常规 `UPDATE` 未改主键/唯一键时自动获取） | **不阻塞 `FOR KEY SHARE`**，允许子表并发插入外键引用该父行，大幅提升父子表并发度 |
| `FOR SHARE` | 行共享锁 | 允许多个事务同时读锁，阻塞任意更新/删除 |
| `FOR KEY SHARE` | 最弱行锁（外键约束检查自动获取） | 仅阻塞修改主键或删除该行，允许并发修改该行非键列 |

```sql
-- 生产经典：基于 FOR UPDATE SKIP LOCKED 实现零锁等待的高并发数据库任务队列
WITH picked AS (
    SELECT id
    FROM public.job_queue
    WHERE status = 'pending'
      AND run_at <= now()
    ORDER BY priority DESC, id ASC
    LIMIT 10
    FOR UPDATE SKIP LOCKED
)
UPDATE public.job_queue q
SET status = 'running', worker_id = 'worker-01', started_at = now()
FROM picked
WHERE q.id = picked.id
RETURNING q.*;
```

## 锁阻塞链定位与死锁排查实战

当线上出现请求大面积超时或 `wait_event_type = 'Lock'` 激增时，优先用内置函数 `pg_blocking_pids(pid)`（PG 9.6+ 原生提供）一秒拉出完整阻塞树，切勿手写复杂的 `pg_locks` 自连接猜锁：

```sql
-- 1. 一键定位当前所有被阻塞会话及罪魁祸首（Blocker）详情
SELECT
    blocked.pid                                 AS blocked_pid,
    blocked.usename                             AS blocked_user,
    now() - blocked.query_start                 AS blocked_duration,
    blocked.wait_event_type || ':' || blocked.wait_event AS wait_event,
    left(blocked.query, 100)                    AS blocked_sql,
    pg_blocking_pids(blocked.pid)               AS blocker_pids,
    blocker.state                               AS blocker_state,
    now() - blocker.xact_start                  AS blocker_xact_age,
    left(blocker.query, 100)                    AS blocker_sql
FROM pg_stat_activity blocked
JOIN LATERAL unnest(pg_blocking_pids(blocked.pid)) AS b_pid ON true
JOIN pg_stat_activity blocker ON blocker.pid = b_pid
ORDER BY blocked_duration DESC;

-- 2. 查看具体表/行锁持有与等待对象明细
SELECT
    l.pid,
    a.state,
    l.locktype,
    l.relation::regclass AS target_rel,
    l.mode,
    l.granted,
    now() - a.xact_start AS xact_age
FROM pg_locks l
JOIN pg_stat_activity a ON a.pid = l.pid
WHERE NOT l.granted
   OR l.pid IN (SELECT unnest(pg_blocking_pids(pid)) FROM pg_stat_activity WHERE wait_event_type = 'Lock')
ORDER BY l.granted DESC, xact_age DESC;

-- 3. 紧急止血：先尝试温和取消语句，无效再强制断开阻塞源会话
SELECT pg_cancel_backend(12345);    -- 发送 SIGINT，温和中断当前查询（对 idle in transaction 无效！）
SELECT pg_terminate_backend(12345); -- 发送 SIGTERM，直接断连并回滚未提交事务
```

### 死锁（Deadlock）检测与日志配置

PostgreSQL 并不在每次加锁时做死锁检测，而是在等待超过 `deadlock_timeout`（默认 `1s`）后才唤醒检测器扫描等待环，选中代价较小的一方回滚并抛出 `ERROR: deadlock detected`（`SQLSTATE 40P01`）。生产务必开启详细锁等待日志：

```ini
# postgresql.conf — 死锁与长锁等待可观测性配置
deadlock_timeout = 1s
log_lock_waits = on                         # 锁等待超过 deadlock_timeout 时打印完整持有者与等待者信息
idle_in_transaction_session_timeout = 60s   # 自动踢掉忘记提交/回滚的空闲长事务，防锁表与阻 Vacuum！
lock_timeout = 0                            # 全局保持 0，但在迁移脚本/应用会话按需设为 3s~5s
```

## 常见误区与巡检要点

1. **批量更新未按主键排序导致高频死锁**：两个并发事务各自执行 `UPDATE accounts SET balance = balance - 10 WHERE id IN (2, 1)` 与 `IN (1, 2)`，由于执行顺序不同极易形成循环等锁。凡是批量 `UPDATE`/`SELECT ... FOR UPDATE`，务必在应用层或子查询中**严格按主键 `ORDER BY id ASC` 排序后加锁**。
2. **用 `pg_cancel_backend()` 试图杀掉 `idle in transaction` 会话**：处于 `idle in transaction` 状态的连接当前并无正在执行的 SQL，`pg_cancel_backend` 会直接返回 true 但毫无效果，锁依然稳稳拿着；必须使用 `pg_terminate_backend(pid)` 直接断开会话。
3. **误以为 `SELECT` 永远不会阻塞写入**：常规 `SELECT` 确实不阻塞 `INSERT`/`UPDATE`/`DELETE`，但它持有 `ACCESS SHARE` 锁，会阻塞 `ALTER TABLE`/`DROP`/`TRUNCATE`，进而触发锁队列连锁阻塞全表写入；同时长查询持有老快照还会阻碍 `VACUUM` 推进。
