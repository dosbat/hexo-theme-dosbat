## 事务 ACID 与四种隔离级别

事务是保证业务数据一致性的最小工作单元，具备 **ACID** 四大特性：原子性（Atomicity，依赖 `Undo Log`）、一致性（Consistency，业务与数据库约束共同保障）、隔离性（Isolation，依赖 `MVCC` 与锁机制）及持久性（Durability，依赖 `Redo Log`）。

并发事务之间可能引发三类经典异常：
- **脏读（Dirty Read）**：读到其他事务尚未提交的数据，对方回滚后本事务读到了无效状态。
- **不可重复读（Non-Repeatable Read）**：同一事务内两次读取同一行，期间被其他已提交事务 `UPDATE/DELETE` 导致结果不一致。
- **幻读（Phantom Read）**：同一事务内按相同范围条件两次查询，期间其他事务 `INSERT` 了新满足条件的行，导致结果集行数变化。

| 隔离级别 | 脏读 | 不可重复读 | 幻读 | InnoDB 默认行为与生产选型 |
| :--- | :---: | :---: | :---: | :--- |
| `READ UNCOMMITTED`（读未提交） | 可能 | 可能 | 可能 | 几乎不加读锁，严禁用于生产 |
| `READ COMMITTED`（读已提交，RC） | 避免 | 可能 | 可能 | 每条语句生成新 Read View；无 Gap Lock（除唯一/外键检查），**高并发大厂广泛采用以减少死锁** |
| `REPEATABLE READ`（可重复读，RR） | 避免 | 避免 | 快照读避免；当前读通过 Next-Key Lock 避免 | **MySQL 默认隔离级别**；事务首次快照读生成固定 Read View |
| `SERIALIZABLE`（串行化） | 避免 | 避免 | 避免 | 普通 `SELECT` 隐式加共享锁，并发吞吐极低，仅特殊强一致对账使用 |

```sql
-- 查看当前会话与全局隔离级别
SELECT @@transaction_isolation, @@global.transaction_isolation;

-- 生产切为 RC 隔离级别时必须确保 binlog_format = ROW
SET GLOBAL transaction_isolation = 'READ-COMMITTED';
```

## MVCC 底层原理与 Read View 快照读

InnoDB 的非锁定一致性读（普通 `SELECT`）依托 **MVCC（多版本并发控制）** 实现“读不阻塞写、写不阻塞读”。每行聚簇索引记录内部都维护三个隐藏列：

- `DB_TRX_ID`（6 字节）：最近一次插入或修改该行的事务 ID。
- `DB_ROLL_PTR`（7 字节）：回滚指针，指向 `Undo Log` 中该行的上一个历史版本，串联形成**版本链**。
- `DB_ROW_ID`（6 字节）：无主键且无非空唯一索引时自动生成的隐藏行 ID。

### Read View 的可见性判断逻辑

执行快照读时，InnoDB 创建一个 `Read View` 视图，包含四个关键字段：
- `m_ids`：生成视图瞬间，系统中所有**活跃（未提交）**事务 ID 集合。
- `min_trx_id`：`m_ids` 中的最小值（低水位）。
- `max_trx_id`：生成视图时系统将要分配给下一个新事务的 ID（高水位）。
- `creator_trx_id`：创建该 `Read View` 的当前事务自身 ID。

访问某行记录时，从最新版本沿 `DB_ROLL_PTR` 顺链比对 `trx_id`：
1. `trx_id == creator_trx_id`：本事务自己修改的，**可见**。
2. `trx_id < min_trx_id`：生成视图前已提交，**可见**。
3. `trx_id >= max_trx_id`：生成视图后才开启的事务修改，**不可见**，继续沿回滚指针找老版本。
4. `min_trx_id <= trx_id < max_trx_id`：若 `trx_id` 在 `m_ids` 活跃集合中说明当时未提交，**不可见**；若不在集合中说明已提交，**可见**。

> **RR 与 RC 的本质区别**：`RC` 在事务内的**每一次普通 `SELECT`** 都会重新生成一份新的 `Read View`；而 `RR` 仅在事务内**第一次普通 `SELECT`** 时生成一份 `Read View` 并复用到事务结束。需要警惕的是，若在 RR 事务中先快照读，随后执行了 `UPDATE`（当前读）修改了其他事务刚提交的行，该行 `DB_TRX_ID` 会变为当前事务 ID，导致后续快照读“看见”新数据（即所谓当前读触发的幻读现象）。

## 当前读与 InnoDB 行锁体系

`SELECT ... FOR UPDATE`、`SELECT ... LOCK IN SHARE MODE`（8.0 推荐 `FOR SHARE`）以及所有 `INSERT` / `UPDATE` / `DELETE` 都属于**当前读**，必须读取最新已提交版本并加锁。

InnoDB 在 `RR` 级别下的核心行级锁类型：

- **Record Lock（记录锁）**：锁住单条索引记录本身。
- **Gap Lock（间隙锁）**：锁住两条索引记录之间的开区间 `(a, b)`，防止其他事务往间隙中插入数据（仅在 `RR` 及以上生效；间隙锁之间**互相兼容**，仅阻塞插入意向锁 `Insert Intention Lock`）。
- **Next-Key Lock（临键锁）**：Record Lock + Gap Lock 的组合，锁定左开右闭区间 `(a, b]`，是 `RR` 级别下索引扫描的**默认加锁单位**。

### RR 级别加锁范围速查（关键退化规则）

假设表存在主键 `id`（数据为 `5, 10, 15, 20`）与普通索引 `idx_c`：
1. **唯一索引等值命中**：`WHERE id = 10 FOR UPDATE`，Next-Key Lock `(5, 10]` 退化为单条记录锁 `[10]`。
2. **唯一索引等值未命中**：`WHERE id = 12 FOR UPDATE`，锁定 `(10, 15]` 后退化为间隙锁 `(10, 15)`。
3. **非唯一索引等值查询**：扫描到第一个不满足条件的值才停止，因此既锁命中记录的临键锁，也会在右侧多锁一个间隙锁。
4. **未命中任何索引的更新**：`WHERE unindexed_col = 1` 将走聚簇索引全表扫描，在 `RR` 下给**所有行与所有间隙**加锁，等效于锁全表，极易拖垮线上写入！

## 实战解读死锁日志与规避方案

MySQL 默认开启死锁检测（`innodb_deadlock_detect = ON`），发现等待环路后会立即回滚代价较小（影响 Undo 行数更少）的事务并返回错误 `ERROR 1213 (40001): Deadlock found when trying to get lock`。排查死锁必须第一时间提取最近一次死锁现场：

```sql
-- 1. 查看最近一次死锁详情（重点看 LATEST DETECTED DEADLOCK 区块）
SHOW ENGINE INNODB STATUS\G

-- 2. 查看当前实时锁等待关系（MySQL 8.0 替代旧 information_schema.innodb_lock_waits）
SELECT
  r.trx_id AS waiting_trx_id,
  r.trx_mysql_thread_id AS waiting_thread,
  r.trx_query AS waiting_query,
  b.trx_id AS blocking_trx_id,
  b.trx_mysql_thread_id AS blocking_thread,
  b.trx_query AS blocking_query,
  l.lock_type, l.lock_mode, l.lock_status, l.lock_data
FROM performance_schema.data_lock_waits w
JOIN information_schema.innodb_trx b ON b.trx_id = w.blocking_engine_transaction_id
JOIN information_schema.innodb_trx r ON r.trx_id = w.requesting_engine_transaction_id
JOIN performance_schema.data_locks l ON l.engine_lock_id = w.requesting_engine_lock_id;
```

### 典型死锁日志拆解模板

```text
------------------------
LATEST DETECTED DEADLOCK
------------------------
*** (1) TRANSACTION:
TRANSACTION 42198301, ACTIVE 2 sec inserting
mysql tables in use 1, locked 1
LOCK WAIT 3 lock struct(s), heap size 1128, 2 row lock(s)
INSERT INTO orders(order_no, user_id) VALUES ('ORD2026001', 1001)
*** (1) HOLDS THE LOCK(S):
RECORD LOCKS space id 42 page no 5 n bits 72 index uk_order_no lock_mode X locks gap before rec
*** (1) WAITING FOR THIS LOCK TO BE GRANTED:
RECORD LOCKS space id 42 page no 5 n bits 72 index uk_order_no lock_mode X locks gap before rec insert intention waiting

*** (2) TRANSACTION:
...
*** (2) HOLDS THE LOCK(S):
RECORD LOCKS space id 42 page no 5 n bits 72 index uk_order_no lock_mode X locks gap before rec
*** (2) WAITING FOR THIS LOCK TO BE GRANTED:
RECORD LOCKS space id 42 page no 5 n bits 72 index uk_order_no lock_mode X locks gap before rec insert intention waiting
*** WE ROLL BACK TRANSACTION (2)
```

上面是生产最高发的**并发间隙锁 + 插入意向锁死锁**：事务 1 和事务 2 先执行了 `SELECT ... FOR UPDATE` 或 `DELETE` 一个不存在的唯一键，双方互相兼容地拿到了同一间隙的 `Gap Lock`；接着双方都尝试 `INSERT` 该间隙，各自申请 `insert intention` 锁并等待对方释放间隙锁，形成闭环。

### 生产防死锁五大工程规范

1. **固定加锁顺序**：批量更新多条记录（如转账扣款、库存扣减）前，在应用层按主键 `id` 升序排序后再依次更新。
2. **拆小事务、严禁事务内远程调用**：绝不在数据库事务包裹中调用 HTTP/RPC 接口，缩小持锁时间窗口。
3. **评估使用 `READ-COMMITTED` 隔离级别**：配合 `binlog_format = ROW`，彻底消除普通查询与更新引发的 `Gap Lock`，大幅降低并发死锁率。
4. **避免先删后插/不存在记录加锁**：改用 `INSERT ... ON DUPLICATE KEY UPDATE` 或先普通查询判断，并确保过滤条件精确走索引。
5. **开启全量死锁记录与业务重试**：设置 `innodb_print_all_deadlocks = ON` 将每次死锁落盘到 Error Log 便于复盘；同时业务代码对错误码 `1213` 捕获后进行退避重试（通常 2~3 次）。
