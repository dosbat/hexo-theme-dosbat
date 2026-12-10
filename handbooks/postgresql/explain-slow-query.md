## EXPLAIN (ANALYZE, BUFFERS) 黄金诊断语法

相比 MySQL 扁平表格化的 `EXPLAIN`，PostgreSQL 的 `EXPLAIN` 展示的是**完整火山模型树状物理执行计划**（自底向上、自内向外阅读）。生产排查慢查询时，**不要只看无参数的 `EXPLAIN`**（那只是优化器基于统计信息的猜测），而应结合 `ANALYZE` 与 `BUFFERS` 获取真实耗时、真实行数和精确到 `8KB` 数据页的缓冲池读写开销：

```sql
-- 1. 只读查询诊断黄金模板（包含真实耗时、缓冲区命中/读盘、过滤丢弃行数）
EXPLAIN (ANALYZE, BUFFERS, VERBOSE, SETTINGS)
SELECT o.id, o.total_amount, u.nickname
FROM public.orders o
JOIN public.users u ON u.id = o.user_id
WHERE o.tenant_id = 42
  AND o.status = 'paid'
  AND o.created_at >= now() - interval '7 days'
ORDER BY o.created_at DESC
LIMIT 50;

-- 2. 诊断 UPDATE / DELETE 等写语句时，务必包裹事务并 ROLLBACK，防止真改线上数据！
BEGIN;
EXPLAIN (ANALYZE, BUFFERS)
DELETE FROM public.audit_logs WHERE created_at < '2025-01-01';
ROLLBACK;
```

### 执行计划关键指标逐项解码

```text
Limit  (cost=125.40..125.53 rows=50 width=48) (actual time=1.842..1.905 rows=50 loops=1)
  Buffers: shared hit=186 read=4
  ->  Sort  (cost=125.40..126.85 rows=580 width=48) (actual time=1.840..1.872 rows=50 loops=1)
        Sort Key: o.created_at DESC
        Sort Method: top-N heapsort  Memory: 31kB
        ->  Index Scan using idx_orders_tenant_status on orders o
              (cost=0.43..106.10 rows=580 width=48) (actual time=0.045..1.410 rows=612 loops=1)
              Index Cond: ((tenant_id = 42) AND (status = 'paid'))
              Filter: (created_at >= (now() - '7 days'::interval))
              Rows Removed by Filter: 4820
              Buffers: shared hit=186 read=4
Planning Time: 0.412 ms
Execution Time: 1.985 ms
```

重点盯防以下 5 个信号：
- **`actual time=A..B` 与 `loops=N`**：`A` 为输出第一行的启动耗时，`B` 为该节点单轮总耗时；**该节点真实总耗时 = `B × loops`**（Nested Loop 内层常见 `loops=50000` 导致毫秒级单次查询累积成几十秒！）。
- **`rows` 估算 vs 实际偏差**：若估算 `rows=10` 而实际 `rows=500000`（偏差超 10 倍），优化器往往错选 `Nested Loop` 替代 `Hash Join`，需立即检查统计信息或列相关性。
- **`Rows Removed by Filter`**：如上例过滤丢弃 `4820` 行才留 `612` 行，说明 `created_at` 未纳入联合索引前导条件，回表浪费了大量 `shared hit`。
- **`Buffers: shared hit / read / dirtied / written` & `temp read / written`**：每 1 个 buffer = `8KB`；若出现 `temp written` 或 `Sort Method: external merge Disk: 45120kB`，表明 `work_mem` 不足已落盘排序！
- **`Heap Fetches`**（仅出现在 `Index Only Scan`）：若数值巨大，说明表的 Visibility Map（`_vm`）未及时更新，需要更勤快地 `VACUUM` 才能真正免回表。

## 扫描方式与表连接算子速查

| 算子类别 | 算子名称 | 核心特征与调优触发点 |
| :--- | :--- | :--- |
| 扫描算子 | `Seq Scan` | 全表顺序扫描；小表或筛选率 > 15%~20% 时最快，大表低筛选率出现则缺索引或隐式类型转换 |
| 扫描算子 | `Index Scan` / `Index Only Scan` | 索引点查/范围扫描；`Index Only Scan` 借助 `INCLUDE` + VM 免回表，性能最佳 |
| 扫描算子 | `Bitmap Index Scan` + `Bitmap Heap Scan` | 先按索引收集行号位图排序再去堆表顺序读，大幅减少随机 IO；若出现 `Recheck Cond` + `lossy` 块说明 `work_mem` 偏小导致位图降级为页级 |
| 连接算子 | `Nested Loop` | 外表每行驱动查内表（内表需有高效索引）；外表结果集小时极快，外表估算偏小会酿成灾难 |
| 连接算子 | `Hash Join` | 将小表构建内存哈希表，大表流式探测；适合中等至大数据量等值连接，关注 `Batches: 1`（`>1` 表示溢出临时磁盘） |
| 连接算子 | `Merge Join` | 双方先按连接键排序再归并；适合两侧均已有序（利用 B-Tree）的超大表连接 |

## 统计信息失真与多列相关性治理（Extended Statistics）

PostgreSQL 默认对各列独立采集统计信息（存于 `pg_stats` 的 `n_distinct`、`most_common_vals`、`histogram_bounds`）。当两个列存在强相关性（如 `province = '广东' AND city = '深圳'`）时，优化器按独立概率相乘 `P(A) × P(B)`，导致估算行数严重偏低。使用 **PG 10+ 扩展统计信息（`CREATE STATISTICS`）**可根治此类错估：

```sql
-- 1. 创建多列函数依赖与联合基数（ndistinct）及 MCV 扩展统计
CREATE STATISTICS stts_orders_region (dependencies, ndistinct, mcv)
    ON province, city, district
    FROM public.orders;
ANALYZE public.orders;

-- 2. 针对数据极度偏斜的高频热点列，单独提高采样桶数（默认 default_statistics_target = 100）
ALTER TABLE public.orders ALTER COLUMN tenant_id SET STATISTICS 1000;
ANALYZE public.orders;
```

### 并行查询（Parallel Query）核心参数

```ini
# postgresql.conf — 分析/复杂查询并行加速基线（避免 OLTP 点查过度争抢 CPU）
max_worker_processes = 16
max_parallel_workers = 8
max_parallel_workers_per_gather = 4         # 单条 SQL 最多拉起 4 个并行 Worker（默认 2）
max_parallel_maintenance_workers = 4        # 加速 CREATE INDEX 与 VACUUM 并行度
random_page_cost = 1.1                      # NVMe/SSD 务必从默认 4.0 降至 1.1~1.2，否则优化器过度偏好全表扫描！
effective_io_concurrency = 200              # SSD 随机预读并发度（默认 1 为机械盘设定）
```

## `pg_stat_statements` 与 `auto_explain` 慢查治理闭环

与 MySQL 依赖解析慢日志文本不同，PostgreSQL 官方内置扩展 **`pg_stat_statements`** 在共享内存中实时聚合所有参数化 SQL 的执行次数、总耗时、P95/均值、缓冲池命中与临时落盘统计，几乎零开销，是线上慢 SQL 治理的绝对核心：

```ini
# postgresql.conf — 必须重启生效的预加载扩展
shared_preload_libraries = 'pg_stat_statements, auto_explain'
pg_stat_statements.max = 10000
pg_stat_statements.track = all              # 追踪顶层及存储过程内嵌套 SQL（仅顶层用 top）
pg_stat_statements.track_io_timing = on     # 配合 track_io_timing = on 精确区分 CPU 耗时与磁盘 IO 耗时
track_io_timing = on

# 慢日志与自动执行计划留痕（专治偶发抖动、无法复现的线上慢查询）
log_min_duration_statement = 500ms          # 超过 500ms 的 SQL 写入日志
auto_explain.log_min_duration = '1s'        # 超过 1s 的 SQL 自动把实际执行计划写入日志
auto_explain.log_analyze = on
auto_explain.log_buffers = on
auto_explain.log_timing = off               # 高并发下关闭单节点计时以降低 gettimeofday 系统调用开销
auto_explain.sample_rate = 0.2              # 采样 20% 进一步压低开销
```

```sql
-- 在目标库启用扩展（仅需执行一次）
CREATE EXTENSION IF NOT EXISTS pg_stat_statements;

-- 1. Top 15 总耗时占比最高 SQL（最耗 CPU/IO 资源的头号大户，优先治理！）
SELECT
    queryid,
    calls,
    round(total_exec_time::numeric, 1) AS total_ms,
    round(mean_exec_time::numeric, 2) AS mean_ms,
    round(100.0 * total_exec_time / sum(total_exec_time) OVER (), 2) AS pct_total,
    round(100.0 * shared_blks_hit / NULLIF(shared_blks_hit + shared_blks_read, 0), 2) AS hit_pct,
    temp_blks_written,
    left(regexp_replace(query, '\s+', ' ', 'g'), 100) AS sql_snippet
FROM pg_stat_statements
ORDER BY total_exec_time DESC
LIMIT 15;

-- 2. Top 10 产生大量磁盘临时文件（排序/哈希溢出 work_mem）的 SQL
SELECT
    queryid,
    calls,
    pg_size_pretty(temp_blks_written * 8192) AS temp_written_size,
    round(mean_exec_time::numeric, 2) AS mean_ms,
    left(regexp_replace(query, '\s+', ' ', 'g'), 100) AS sql_snippet
FROM pg_stat_statements
WHERE temp_blks_written > 0
ORDER BY temp_blks_written DESC
LIMIT 10;
```

## 常见误区与巡检要点

1. **线上 NVMe 磁盘保留默认 `random_page_cost = 4.0`**：这是 PostgreSQL 最常见的性能大坑！默认值是为 20 年前机械硬盘设定的，优化器会误以为随机读索引页比全表扫描贵 4 倍，导致明明建了高效索引却顽固走 `Seq Scan`。全 SSD/NVMe 环境务必调整为 `1.1`。
2. **用 `OFFSET 1000000 LIMIT 20` 做深分页**：PostgreSQL 必须扫描并丢弃前 100 万行才能返回最后 20 行，耗时随页码线性恶化。应改为**游标/Keyset 分页**（`WHERE (created_at, id) < ($last_ctime, $last_id) ORDER BY created_at DESC, id DESC LIMIT 20`），配合 `(created_at DESC, id DESC)` 联合索引保持 O(1) 毫秒级响应。
3. **仅按 `mean_exec_time` 排慢查忽略高并发“小慢 SQL”**：一条均值仅 `8ms` 但每秒执行 `3000` 次的 SQL 占用的 CPU 远超一天跑一次的 `30s` 报表。优化排序必须始终以 **`total_exec_time`（总耗时占比）** 和 **`shared_blks_read + shared_blks_hit`（总读页量）** 为第一优先级。
