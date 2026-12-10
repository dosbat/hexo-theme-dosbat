## 索引类型选型与底层陷阱

Oracle 提供比通用开源数据库更丰富的索引类型，核心区别在于存储结构与并发 DML 锁粒度：

| 索引类型 | 内部结构与适用场景 | 生产禁忌与高危陷阱 |
| :--- | :--- | :--- |
| `B-Tree`（默认） | 平衡多路搜索树，叶子节点存 `(Key, ROWID)` 且双向链表串联；适用于高基数 OLTP 点查、范围查询与排序消除 | 索引列上施加函数/隐式类型转换会导致失效；单调递增序列在高并发 RAC 插入时易引发右侧热点块争用（`enq: TX - index contention`） |
| `Bitmap`（位图索引） | 为每个不同键值存储压缩位图（Bit Vector）映射 ROWID，支持多列位图 `AND/OR` 极速合并；适合**低基数只读/数仓（OLAP）表** | **OLTP 严禁使用！** 更新单行会锁住整个位图段对应的成百上千行，高并发写瞬间触发全表级行锁雪崩与索引急剧膨胀 |
| `Function-Based`（函数索引） | 预计算表达式结果并存入 B-Tree（如 `UPPER(email)`、`TRUNC(created_at)`） | 要求查询写法与索引表达式完全匹配；创建后必须收集对应虚拟列的统计信息，否则 CBO 无法准确估算选择率 |
| `Reverse Key`（反向键索引） | 将键值字节顺序反转后再写入 B-Tree，彻底打散单调递增主键的热点块写入 | 反转后破坏有序性，**彻底丧失范围扫描（`BETWEEN`、`>`、`<`）能力**，仅适用于纯等值查找的主键或配合 18c+ `SCALABLE` 序列替代 |
| `Invisible`（不可见索引） | 优化器默认忽略该索引，但 DML 仍同步维护；可在当前会话开启 `optimizer_use_invisible_indexes=TRUE` 灰度验证 | 上线新索引或下线疑似冗余索引前的黄金安全垫：先置为 `INVISIBLE` 观察 7 天无性能退化再 `DROP` |

```sql
-- 1. 生产在线建索引必加 ONLINE，避免阻塞业务 DML（大数据量可加 PARALLEL 提速后切回 NOPARALLEL）
CREATE INDEX idx_ord_cust_status ON app_orders (customer_id, status, created_at)
  TABLESPACE app_idx_ts ONLINE PARALLEL 4;
ALTER INDEX idx_ord_cust_status NOPARALLEL; -- 切记恢复 NOPARALLEL，防止后续普通查询被强制走并行！

-- 2. 函数索引解决大小写不敏感查与稀疏 NULL 值索引（只索引未处理订单，体积缩小 95%）
CREATE INDEX idx_ord_pending_only ON app_orders (
  CASE WHEN status = 'PENDING' THEN order_id ELSE NULL END
) TABLESPACE app_idx_ts ONLINE;

-- 3. 灰度下线无用索引（先隐藏观察一周，再物理删除）
ALTER INDEX idx_ord_legacy INVISIBLE;
```

## CBO 优化器工作原理与常见失效场景

Oracle 的 **基于成本的优化器（Cost-Based Optimizer, CBO）** 按 `Query Transformer`（查询重写：视图合并、子查询展开）→ `Estimator`（成本与基数估算：Selectivity / Cardinality / Cost）→ `Plan Generator`（路径与连接顺序枚举）三阶段生成最优执行计划。

核心估算公式决定了优化器是否选对索引：

- `Selectivity（选择率）`：无直方图时等值条件默认取 `1 / NDV`（不同值数量）；有直方图时按数据倾斜桶精确估算。
- `Cardinality（估算返回行数 E-Rows）` = `Num_Rows × Selectivity`。一旦 E-Rows 与真实行数 A-Rows 偏差超过 1 个数量级，CBO 就会把本该走 `Hash Join` 的大结果集错判为 `Nested Loops`，引发生产雪崩。
- `Clustering Factor（聚簇因子）`：衡量索引键值顺序与表数据块物理存放顺序的吻合度。若聚簇因子接近表的块数（Blocks），回表顺序读效率极高；若接近总行数（Rows），即使走索引范围扫描也会产生大量随机回表 I/O，CBO 会倾向改走全表扫描。

### 八大高频索引失效与 CBO 误判场景

1. **隐式类型转换**：如 `VARCHAR2` 类型的 `phone_no` 列传入数字 `WHERE phone_no = 13800138000`，Oracle 自动改写为 `TO_NUMBER(phone_no) = 13800138000`，导致索引完全失效（执行计划 Predicate Information 中出现 `TO_NUMBER(...)`）。
2. **索引列运算与函数包裹**：如 `WHERE created_at + 1 > SYSDATE` 或 `WHERE TRUNC(created_at) = DATE '2026-04-01'`，应改写为范围条件 `created_at >= DATE '2026-04-01' AND created_at < DATE '2026-04-02'`。
3. **B-Tree 不存储全 NULL 键**：普通单列 B-Tree 索引无法支撑 `WHERE col IS NULL`（除非列有 `NOT NULL` 约束，或改建复合索引 `(col, 1)` 将 NULL 行强制纳入索引）。
4. **统计信息陈旧或缺失**：新导入的千万行大表尚未收集统计信息，或表数据量变化未达默认 `10%` 陈旧阈值（`STALE_PERCENT`），导致 CBO 按过期行数估算计划。
5. **数据严重倾斜未建直方图**：如订单状态 `CLOSED` 占 `99.9%`、`FAILED` 占 `0.1%`，无直方图时 CBO 认为两者各占 `50%`，导致查 `FAILED` 误走全表扫描。
6. **绑定变量窥探（Bind Peeking）锁死劣质计划**：首次硬解析传入大客户 ID 生成全表扫描计划，后续小客户复用该游标全部慢死。Oracle 11g+ 的 **自适应游标共享（ACS）** 会在多次执行后自动分裂子游标，但首次抖动仍需警惕。
7. **多列相关性失真**：如 `WHERE city = 'Shanghai' AND province = 'Shanghai'`，CBO 默认假设列独立，将选择率相乘导致基数严重低估；应创建**扩展统计信息（Extended Statistics）**修复。
8. **建索引后遗忘关闭 `PARALLEL`**：`CREATE INDEX ... PARALLEL 8` 会在数据字典残留 `DEGREE=8`，导致线上高频 OLTP 点查触发 PX 并行进程风暴打爆 CPU。

## DBMS_STATS 统计信息治理策略

生产环境严禁使用已废弃的 `ANALYZE TABLE` 命令，必须统一通过 `DBMS_STATS` 配合分区级增量收集治理：

```sql
-- 1. 查看表与分区统计信息是否过期（STALE_STATS = 'YES'）
SELECT owner, table_name, num_rows, blocks, stale_stats,
       TO_CHAR(last_analyzed, 'YYYY-MM-DD HH24:MI') AS last_analyzed
FROM   dba_tab_statistics
WHERE  owner = 'APP_USER'
AND    (stale_stats = 'YES' OR last_analyzed IS NULL)
ORDER  BY num_rows DESC NULLS LAST;

-- 2. 超大分区表开启增量统计信息（仅重新扫描发生变更的新分区，避免全表重算）
BEGIN
  DBMS_STATS.SET_TABLE_PREFS('APP_USER', 'APP_ORDERS', 'INCREMENTAL', 'TRUE');
  DBMS_STATS.SET_TABLE_PREFS('APP_USER', 'APP_ORDERS', 'PUBLISH', 'TRUE');
  -- 大表调低陈旧触发阈值（从默认 10% 降至 2%），提升统计新鲜度
  DBMS_STATS.SET_TABLE_PREFS('APP_USER', 'APP_ORDERS', 'STALE_PERCENT', '2');
END;
/

-- 3. 手动精准收集单表统计信息（AUTO_SAMPLE_SIZE 在 19c 使用高效 HyperLogLog 近似算法）
BEGIN
  DBMS_STATS.GATHER_TABLE_STATS(
    ownname          => 'APP_USER',
    tabname          => 'APP_ORDERS',
    estimate_percent => DBMS_STATS.AUTO_SAMPLE_SIZE,
    method_opt       => 'FOR ALL COLUMNS SIZE AUTO',
    cascade          => TRUE,
    degree           => 4,
    no_invalidate    => FALSE  -- 立即使依赖的劣质游标失效重解析；高峰期可用 AUTO_INVALIDATE 滚动失效
  );
END;
/

-- 4. 为强关联多列创建扩展统计信息（Column Group）
SELECT DBMS_STATS.CREATE_EXTENDED_STATS('APP_USER', 'APP_ORDERS', '(PROVINCE, CITY)') FROM dual;
```

## SPM 执行计划基线（SQL Plan Management）

在数据库版本升级、补丁变更或统计信息刷新后，为了杜绝核心 SQL 执行计划突然跳变（Plan Regression），生产上应使用 **SPM（SQL Plan Baseline）** 将经过验证的高性能执行计划固化锁定，无需修改一行业务代码：

```sql
-- 1. 将共享池中已验证高效的某个游标计划直接加载并固化为 Accepted Baseline
DECLARE
  v_plans PLS_INTEGER;
BEGIN
  v_plans := DBMS_SPM.LOAD_PLANS_FROM_CURSOR_CACHE(
    sql_id          => '8g7k2m4p9x1ab',
    plan_hash_value => 3148920561,
    fixed           => 'YES',   -- 优先使用该固定计划
    enabled         => 'YES'
  );
  DBMS_OUTPUT.PUT_LINE('Loaded plans: ' || v_plans);
END;
/

-- 2. 检查当前生效的 SQL Plan Baselines
SELECT sql_handle, plan_name, enabled, accepted, fixed, reproduced, executions
FROM   dba_sql_plan_baselines
ORDER  BY created DESC;
```

## 常见误区与巡检要点

1. **盲目定期 `REBUILD` 所有 B-Tree 索引**：Oracle B-Tree 索引的已删除空间会自动被后续插入复用，绝大多数 OLTP 索引无需定期重建；仅当索引发生过大规模历史数据 `DELETE` 且不再写入旧键值区间（如单调递增时间列只删旧插新）、导致索引空间空洞率超过 `50%` 时，才执行 `ALTER INDEX ... COALESCE CLEANUP` 或 `REBUILD ONLINE`。
2. **忽视 `NO_INVALIDATE` 参数引发硬解析风暴**：在业务高峰期对核心大表执行 `DBMS_STATS` 若强设 `no_invalidate => FALSE`，会瞬间令数千个并发会话同时硬解析，引发严重的 `library cache lock` 与 `cursor: pin S wait on X` 拥堵；日常收集应保留默认值 `DBMS_STATS.AUTO_INVALIDATE`（在 `_optimizer_invalidation_period` 5 小时窗口内平滑滚动刷新）。
3. **滥用 Hint 硬编码执行计划**：业务 SQL 中写死 `/*+ INDEX(t idx_a) */` 会让表结构演进或数据量翻倍后优化器失去自愈能力；生产上优先通过修复统计信息、补充组合索引或使用 `SPM Baseline` 治理，仅在紧急止血时通过 `SQL Patch` 注入 Hint。
