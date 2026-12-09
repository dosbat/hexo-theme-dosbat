## 生产环境慢查询日志开启与安全配置

慢查询治理的第一步是建立低开销、可持续的慢 SQL 采集链路。生产环境**无需重启实例**即可通过 `SET GLOBAL` 动态开启，并同步持久化到 `my.cnf` 中（MySQL 8.0 也可使用 `SET PERSIST`）。

```sql
-- 动态开启慢查询日志并持久化（重启不丢失）
SET PERSIST slow_query_log = ON;
SET PERSIST slow_query_log_file = '/data/mysql/logs/mysql-slow.log';
-- 线上 OLTP 业务建议设为 0.5~1.0 秒，核心交易库可收紧至 0.2 秒
SET PERSIST long_query_time = 0.5;
-- 捕获未走索引的查询，但必须配套限流，防止全表扫描瞬间把磁盘打满
SET PERSIST log_queries_not_using_indexes = ON;
SET PERSIST log_throttle_queries_not_using_indexes = 60;
-- 记录慢管理语句（如 ALTER TABLE、OPTIMIZE TABLE）及从库回放慢 SQL
SET PERSIST log_slow_admin_statements = ON;
SET PERSIST log_slow_replica_statements = ON;
-- 仅在行数超过阈值时记录，过滤极小表的“无索引”噪音
SET PERSIST min_examined_row_limit = 1000;
```

> 关键提醒：修改 `GLOBAL` 的 `long_query_time` 对**当前已建立的长连接不生效**，仅对新建连接生效。若应用使用连接池，需等待连接回收或滚动重启应用才能应用新阈值。

## 慢日志分析实战：`mysqldumpslow` 与 `pt-query-digest`

原始慢日志动辄数 GB，切忌肉眼翻找，必须通过指纹归类（把不同参数归一为 `?`）定位 Top N 耗时元凶。

```bash
# 1. 官方自带 mysqldumpslow：按平均耗时排序取 Top 10（s=al 平均锁等待, t 总时间, c 次数）
mysqldumpslow -s t -t 10 /data/mysql/logs/mysql-slow.log

# 按返回行数排序，且仅筛选包含 LEFT JOIN 的慢 SQL
mysqldumpslow -s r -t 10 -g "LEFT JOIN" /data/mysql/logs/mysql-slow.log

# 2. 生产首选 Percona Toolkit 的 pt-query-digest：生成完整吞吐、P95 延迟与执行指纹报告
pt-query-digest \
  --since='2026-12-09 00:00:00' \
  --until='2026-12-09 23:59:59' \
  --limit=20 \
  /data/mysql/logs/mysql-slow.log > /tmp/slow_report_20261209.txt

# 结合 --review / --history 将慢日志指纹直接归档入库，用于按周趋势对比
pt-query-digest --review h=10.0.0.50,D=dba_meta,t=query_review \
  --no-report --limit=0% /data/mysql/logs/mysql-slow.log
```

解读 `pt-query-digest` 报告时，重点关注三类高危 SQL：
1. **总响应时间占比（Response time %）最高**：通常是执行极高频的中等耗时 SQL（例如 50ms 但每分钟跑 5000 次），优化后对整机 CPU 收益最大。
2. **`Rows examine` 与 `Rows sent` 比值悬殊**：如扫描 `500,000` 行仅返回 `10` 行，说明索引选择极差或深分页严重。
3. **`Lock time` 居高不下**：并非 SQL 计算慢，而是行锁/表锁/MDL 锁阻塞所致。

## `EXPLAIN` 核心列深度解读

定位到目标 SQL 后，先用 `EXPLAIN` 查看优化器估算的执行计划。重点盯住 `type`、`key`、`key_len`、`rows`、`filtered` 和 `Extra` 六大核心列。

### `type`（访问类型，性能从优到劣排序）

| `type` 值 | 含义说明 | 生产达标评估 |
| :--- | :--- | :--- |
| `system` / `const` | 主键或唯一索引等值匹配，最多返回 1 行 | 最优 |
| `eq_ref` | 多表 JOIN 时被驱动表使用主键或唯一非空索引关联 | 极佳 |
| `ref` | 普通二级索引等值匹配，可能返回多行 | 良好（OLTP 主流目标） |
| `range` | 索引范围扫描（`BETWEEN`、`IN`、`>`、`<`） | 可接受，需核查扫描行数 |
| `index` | 全二级索引树扫描（通常配合覆盖索引，但仍遍历全索引） | 警戒，大表需优化 |
| `ALL` | 全聚簇索引扫描（全表扫描） | **高危，线上核心表严禁出现** |

### `Extra` 常见高危信号解读

- **`Using index`**：覆盖索引，无需回表，极佳。
- **`Using index condition`**：触发索引下推（ICP），引擎层提前过滤，良好。
- **`Using where`**：Server 层对存储引擎返回的行做了二次过滤；若伴随 `type=ALL` 则说明缺乏索引。
- **`Using filesort`**：无法利用索引有序性完成 `ORDER BY`，需在内存 `sort_buffer_size` 或磁盘临时文件中排序，高频 SQL 应通过调整联合索引消除。
- **`Using temporary`**：创建了内部临时表（常见于 `GROUP BY`、`DISTINCT` 与 `ORDER BY` 列不一致），大结果集极易落盘引发磁盘 I/O 飙升。
- **`Using join buffer (hash join)`**：MySQL 8.0.18+ 在无索引等值关联时自动启用 Hash Join，虽比旧版 BNL 快，但核心表仍应补充关联列索引。

## `EXPLAIN ANALYZE` 真实执行耗时剖析

`EXPLAIN` 仅展示优化器基于统计信息的**估算值**，当数据分布倾斜或统计信息滞后时，估算可能严重失真。MySQL 8.0.18 起提供 `EXPLAIN ANALYZE`，它会**真正执行 SQL** 并打印每个算子的真实耗时与行数：

```sql
-- 注意：EXPLAIN ANALYZE 会真实执行语句，请勿在生产高峰对超慢大表或写语句直接运行
EXPLAIN ANALYZE
SELECT o.id, o.order_no, u.username
FROM orders o
JOIN users u ON o.user_id = u.id
WHERE o.status = 2 AND o.created_at >= '2026-12-01'
ORDER BY o.created_at DESC
LIMIT 20;
```

示例输出拆解：
```text
-> Limit: 20 row(s)  (cost=1245.20 rows=20) (actual time=18.421..18.510 rows=20 loops=1)
    -> Nested loop inner join  (cost=1245.20 rows=340) (actual time=18.419..18.504 rows=20 loops=1)
        -> Filter: (o.`status` = 2)  (cost=1120.10 rows=340) (actual time=18.390..18.445 rows=20 loops=1)
            -> Index range scan on o using idx_created_at (reverse)
               (actual time=0.052..15.901 rows=48210 loops=1)
        -> Single-row index lookup on u using PRIMARY (id=o.user_id)
           (actual time=0.002..0.002 rows=1 loops=20)
```
上例中，优化器估算只需扫 `340` 行，但 `actual rows=48210` 暴露了真实扫描量高达 4.8 万行，问题根源在于缺少 `(status, created_at)` 联合索引，改建联合索引后耗时可从 `18.5ms` 降至 `< 1ms`。

## 高频复杂 SQL 调优实战模式

### 1. 深分页（`LIMIT 100000, 20`）延迟关联与游标翻页

`LIMIT 100000, 20` 会先回表取出 `100020` 条完整行再丢弃前 10 万条。两种工业级改写方案：

```sql
-- 方案 A：延迟关联（子查询仅走覆盖索引取 20 个主键，再回表 20 次）
SELECT t.*
FROM orders t
INNER JOIN (
  SELECT id
  FROM orders
  WHERE status = 2
  ORDER BY created_at DESC, id DESC
  LIMIT 100000, 20
) tmp ON t.id = tmp.id;

-- 方案 B：游标/书签分页（推荐用于 App 瀑布流与后台导出，彻底消除 OFFSET）
SELECT id, order_no, amount, created_at
FROM orders
WHERE status = 2 AND id < 89421005
ORDER BY id DESC
LIMIT 20;
```

### 2. `IN`、`EXISTS` 与大表 JOIN 驱动表优化

- **小表驱动大表**：JOIN 时应让过滤后结果集更小的表作为驱动表，且**被驱动表的关联列必须建有索引**。注意 `LEFT JOIN` 中左表固定为驱动表，切勿把几千万行大表放左边再对右表做无效过滤；若在 `WHERE` 中对右表列加非空条件，`LEFT JOIN` 会退化为 `INNER JOIN`。
- **`IN` vs `EXISTS`**：MySQL 8.0 优化器对半连接（Semi-Join）已大幅增强，多数场景会自动物化或转换。经验法则仍是：子查询结果集小时优先 `IN`（且单个 `IN` 列表建议不超过 `500~1000` 个元素）；外层表小而子查询表巨大且关联列有索引时用 `EXISTS`。
- **拆解超多表 JOIN**：线上 OLTP 严禁超过 3~4 张核心大表实时 JOIN，应通过合理冗余字段或在应用层分步批量 `IN` 查询组装，减少锁持有时间与优化器选错执行计划的概率。
