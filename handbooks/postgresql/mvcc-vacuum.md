## MVCC 多版本实现与元组隐藏列

与 MySQL InnoDB 将历史版本写入独立 `Undo Log` 回滚段不同，PostgreSQL 采用**原地多版本堆表（In-place Append-only Heap）**架构：每次 `UPDATE` 本质上等价于 `DELETE + INSERT`——旧元组仍留在原表数据页中并标记过期，新元组作为一条全新记录插入数据页中。这一设计使得事务回滚瞬间完成（仅将事务状态标记为 `ABORTED` 即可，无需回放 Undo），但也带来了 PostgreSQL 运维最核心的课题：**死元组清理（VACUUM）、表膨胀治理与防事务 ID 回卷**。

每条堆表元组头部（`HeapTupleHeaderData`，占 `23` 字节对齐至 `24` 字节）都带有关键系统隐藏列：

| 隐藏列 | 含义说明 | 在 MVCC 与清理中的作用 |
| :--- | :--- | :--- |
| `xmin` | 插入（创建）该元组版本的事务 ID（32 位 `xid`） | 事务快照判断“该版本是否已提交且对我可见”的起点 |
| `xmax` | 删除或更新（使该版本失效）的事务 ID，活跃行通常为 `0`；也复用记录行级锁事务 ID | 若 `xmax` 已提交且早于当前快照，则该元组对当前事务不可见；当所有活跃快照都不再需要它时沦为 **Dead Tuple** |
| `ctid` | 物理位置标识 `(page_no, item_index)`，如 `(12, 5)` | 定位堆表内的物理偏移；`UPDATE` 后旧行的 `ctid` 指向新版本形成更新链 |
| `t_infomask` | 状态位掩码（如 `HEAP_XMIN_COMMITTED`、`HEAP_XMIN_FROZEN`） | 缓存事务提交状态（Hint Bits），避免每次读行都去查 `pg_xact`（CLOG） |

### 可见性映射（VM）与 HOT 更新优化

- **Visibility Map（`_vm` 文件）**：每个数据页对应 2 个比特位——`all-visible`（页内所有元组对全部事务可见，使 **Index-Only Scan** 无需回表验证可见性，且常规 `VACUUM` 可直接跳过该页）与 `all-frozen`（页内所有元组均已冻结，抗回卷 `VACUUM` 也可直接跳过）。
- **HOT（Heap-Only Tuple）更新**：若 `UPDATE` **未修改任何索引列**，且新版本能放入与旧版本**相同的 8KB 数据页**中，则无需修改任何 B-Tree/GIN 索引，仅在页内建立 `ctid` 指针链，并可由后续查询触发轻量级页内剪枝（Page Pruning）。对于高频更新表，适当调低 `fillfactor`（如 `ALTER TABLE orders SET (fillfactor = 80);`）预留 20% 页内空间，可大幅提升 HOT 更新比例、显著抑制索引膨胀。

## 表膨胀与索引膨胀成因及精准评估

当死元组产生速度长期超过 `Autovacuum` 回收速度，或存在长事务导致旧版本无法回收时，堆表和索引文件中会积累大量无法释放的空洞页，造成**表膨胀（Table Bloat）**与**索引膨胀（Index Bloat）**：扫描同样行数需要读取数倍磁盘页，缓冲池命中率骤降，RT 持续恶化。

> 注意：普通的 `VACUUM` 只会把死元组占据的空间标记为“表内可复用”（登记到空闲空间映射 `_fsm` 文件），**通常不会把磁盘空间归还给操作系统**（仅末尾连续全空页会被截断）。而 `VACUUM FULL` 会重写整张表并持有最高级别 `ACCESS EXCLUSIVE` 锁，彻底阻塞所有读写，**生产大表严禁在业务高峰直接执行 `VACUUM FULL`**，应使用 `pg_repack` 在线无锁重组。

```sql
-- 1. 巡检死元组占比、上次 Autovacuum 时间与 HOT 更新率（重点盯防大表）
SELECT
    schemaname || '.' || relname AS table_name,
    pg_size_pretty(pg_total_relation_size(relid)) AS total_size,
    n_live_tup,
    n_dead_tup,
    round(100.0 * n_dead_tup / NULLIF(n_live_tup + n_dead_tup, 0), 2) AS dead_pct,
    round(100.0 * n_tup_hot_upd / NULLIF(n_tup_upd, 0), 2) AS hot_upd_pct,
    last_autovacuum,
    autovacuum_count
FROM pg_stat_user_tables
WHERE n_dead_tup > 10000
ORDER BY n_dead_tup DESC
LIMIT 20;

-- 2. 使用官方扩展 pgstattuple 精确测量单表真实膨胀率（采样轻量版 pgstattuple_approx）
CREATE EXTENSION IF NOT EXISTS pgstattuple;
SELECT
    pg_size_pretty(table_len) AS table_size,
    round(approx_tuple_percent::numeric, 2) AS live_pct,
    round(dead_tuple_percent::numeric, 2) AS dead_pct,
    round(approx_free_percent::numeric, 2) AS free_space_pct
FROM pgstattuple_approx('public.orders');

-- 3. 实时查看正在运行的 VACUUM 进度（区分阶段与索引清理轮次）
SELECT
    p.pid,
    a.usename,
    p.relid::regclass AS table_name,
    p.phase,
    round(100.0 * p.heap_blks_scanned / NULLIF(p.heap_blks_total, 0), 2) AS scan_pct,
    p.index_vacuum_count,
    now() - a.query_start AS duration
FROM pg_stat_progress_vacuum p
JOIN pg_stat_activity a ON a.pid = p.pid;
```

## Autovacuum 触发公式与生产调优

一张表满足以下任一公式即触发自动清理（VACUUM）或统计信息刷新（ANALYZE）：

```text
VACUUM 触发阈值  = autovacuum_vacuum_threshold + autovacuum_vacuum_scale_factor × reltuples
                 (默认 = 50 + 0.2 × 估算总行数；对于 1 亿行大表，需攒够 2000 万死元组才触发！)
INSERT 触发阈值  = autovacuum_vacuum_insert_threshold + autovacuum_vacuum_insert_scale_factor × reltuples
                 (PG 13+ 新增，确保纯追加表也能及时标记 all-visible/all-frozen)
ANALYZE 触发阈值 = autovacuum_analyze_threshold + autovacuum_analyze_scale_factor × reltuples
```

默认 `scale_factor = 0.2` 对千万级以上大表极不友好：一次堆积数千万死元组才启动清理，耗时数小时且极易引发 I/O 风暴与表膨胀。生产应实行**“全局收紧 + 热点大表单独覆写”**策略：

```ini
# postgresql.conf — NVMe SSD 生产级 Autovacuum 调优基线
autovacuum = on                               # 生产绝对禁止全局关闭！
autovacuum_max_workers = 6                    # 并发清理 Worker 数（按 CPU 核数 1/4~1/3 评估）
autovacuum_naptime = 15s                      # 巡检间隔从 1min 缩短至 15s，更快响应热点表
autovacuum_vacuum_threshold = 50
autovacuum_vacuum_scale_factor = 0.05         # 全局降至 5%，避免大表长时间不触发
autovacuum_analyze_scale_factor = 0.02        # 统计信息更及时，避免 CBO 选错执行计划
autovacuum_vacuum_cost_limit = 2000           # 提升总 I/O 预算配额（默认仅 200，SSD 严重限速）
autovacuum_vacuum_cost_delay = 2ms            # PG 12+ 默认 2ms，保持平滑不抢占在线业务
autovacuum_work_mem = 1GB                     # 增大死元组 TID 缓存，减少大表索引多轮扫描（PG 17 TidStore 更省内存）
log_autovacuum_min_duration = 5000            # 记录超过 5 秒的自动清理日志，便于复盘瓶颈
```

```sql
-- 针对亿级高频更新核心表（如 orders），将 scale_factor 设为 0 并改用固定死元组阈值
ALTER TABLE public.orders SET (
    autovacuum_vacuum_scale_factor = 0.0,
    autovacuum_vacuum_threshold = 200000,
    autovacuum_analyze_scale_factor = 0.0,
    autovacuum_analyze_threshold = 100000,
    autovacuum_vacuum_cost_limit = 3000,
    fillfactor = 80
);
```

## 事务 ID（XID）冻结与防回卷机制

PostgreSQL 内部使用 **32 位无符号整数**作为事务 ID（总空间约 42.9 亿），并在逻辑上视为环形空间：任意时刻最多允许 21.4 亿（`2^31`）个过去事务与 21.4 亿个未来事务。一旦某个历史元组的 `xmin` 距当前最新 XID 超过 `2^31`，该元组会在逻辑上变成“未来事务”，**导致已提交的历史数据瞬间凭空消失（Transaction ID Wraparound）**。

为绝对杜绝数据丢失，PostgreSQL 通过 **FREEZE（冻结）**机制将老旧元组的 `t_infomask` 标记为 `HEAP_XMIN_FROZEN`（对所有事务永久可见），并设立了四道防线：

| 阶段阈值参数 | 默认值 | 触发行为与线上影响 |
| :--- | :--- | :--- |
| `vacuum_freeze_min_age` | `50,000,000`（5000 万） | 常规 VACUUM 扫描页时，将年龄超过 5000 万的元组顺手冻结 |
| `autovacuum_freeze_max_age` | `200,000,000`（2 亿） | 表级 `age(relfrozenxid)` 达到该值时，**强制触发抗回卷清理**（`to prevent wraparound`，即使关闭了 autovacuum 也会强行启动，且不会被普通 DDL 自动礼让取消） |
| `vacuum_failsafe_age`（PG 14+） | `1,600,000,000`（16 亿） | 触发**安全兜底模式**：自动跳过耗时索引清理、忽略 cost 限速全速冻结堆表，争分夺秒避免停服 |
| 硬拒绝写入红线 | 约 `2,144,483,647`（距 21.4 亿余 300 万） | 实例抛出 `ERROR: database is not accepting commands to avoid wraparound data loss`，**彻底拒绝一切写操作**，必须停机进单用户模式紧急执行 `VACUUM FREEZE` |

```sql
-- 每日巡检：按数据库和表检查 XID 年龄（以及 MultiXact ID 年龄 mxid_age）
SELECT
    datname,
    age(datfrozenxid) AS xid_age,
    round(100.0 * age(datfrozenxid) / 2147483647, 2) AS wraparound_pct,
    mxid_age(datminmxid) AS mxid_age
FROM pg_database
ORDER BY xid_age DESC;

-- 定位最老的 10 张表（含 TOAST 表，常被忽略！）
SELECT
    c.oid::regclass AS table_name,
    c.relkind,
    age(c.relfrozenxid) AS xid_age,
    pg_size_pretty(pg_total_relation_size(c.oid)) AS total_size
FROM pg_class c
WHERE c.relkind IN ('r', 't', 'm')
ORDER BY age(c.relfrozenxid) DESC
LIMIT 10;
```

## 常见误区与巡检要点

1. **忽视三大“VACUUM 杀手”阻塞死元组回收**：即便 Autovacuum 满负荷运行，以下三类对象也会牢牢锁死全局最老快照（`xmin` horizon），导致之后产生的所有死元组永远无法回收：① 长时间未提交的事务（尤其是 `idle in transaction`）；② 忘记清理的孤立**逻辑/物理复制槽**（配置了 `hot_standby_feedback = on` 的延迟备库或断连逻辑槽）；③ 遗留未决的两阶段提交事务（`pg_prepared_xacts`）。
2. **只盯 `xid_age` 漏盯 `mxid_age`**：高并发 `SELECT ... FOR SHARE / FOR KEY SHARE`（如频繁外键校验）会高速消耗 MultiXact ID，同样存在回卷风险（`autovacuum_multixact_freeze_max_age` 默认 4 亿），监控必须同时覆盖 `age(datfrozenxid)` 与 `mxid_age(datminmxid)`。
3. **调高 `autovacuum_max_workers` 却忘了调 `autovacuum_vacuum_cost_limit`**：所有 Autovacuum Worker **共享同一个总配额** `autovacuum_vacuum_cost_limit`！若只把 Worker 从 3 调到 9 而配额仍保持 200，每个 Worker 分到的 I/O 限额反而缩小 3 倍，单张大表清理速度直接变慢 3 倍。
