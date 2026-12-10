## PostgreSQL 索引家族全景选型

与多数仅侧重 B+Tree 的关系型数据库不同，PostgreSQL 原生内置了 6 种工业级索引访问方法（Access Methods），分别针对点查范围、半结构化 JSONB/全文检索、多维空间范围以及百亿级时序日志做了极致优化：

| 索引类型 | 底层结构 | 支持操作符 | 典型生产场景 | 写入/空间代价 |
| :--- | :--- | :--- | :--- | :--- |
| **B-Tree**（默认） | Lehman-Yao 高并发 B+Tree | `=`, `<`, `<=`, `>`, `>=`, `BETWEEN`, `IN`, `IS NULL`, 左前缀 `LIKE 'abc%'` | 主键、唯一约束、绝大多数 OLTP 等值/范围查询与 `ORDER BY` 消排序 | 写入均衡，空间适中（PG 13+ 支持去重压缩） |
| **GIN** | 广义倒排索引（Generalized Inverted Index） | `@>`, `<@`, `?`, `?|`, `?&`, `@@` | `JSONB` 键值检索、数组包含查询、`tsvector` 全文检索、`pg_trgm` 模糊匹配 `%abc%` | 查询极快，但写入开销高（可用 `fastupdate` 缓冲） |
| **GiST** | 广义搜索树（平衡 R-Tree 泛化） | `&&`, `@>`, `<@`, `<<`, `>>`, `<->` KNN 最近邻 | PostGIS 地理空间坐标、`tstzrange`/`int4range` 时间段防重叠排除约束、`ltree` | 写入比 GIN 快、体积更小，查询存在一定有损二次复检 |
| **BRIN** | 块范围索引（Block Range Index） | `<`, `<=`, `=`, `>=`, `>` | 按时间/自增 ID 物理顺序追加的百亿行日志/流水大表 | 体积仅为 B-Tree 的 **1/1000**（几 MB 管几 TB），极低写开销 |
| **Hash** | 32 位哈希桶（PG 10+ 已支持 WAL 崩溃安全） | 仅严格等值 `=` | 超长字符串（如长 URL、SHA256 哈希）纯等值点查，索引体积小于 B-Tree | 不支持范围、排序、唯一约束与多列联合 |
| **SP-GiST** | 空间分区广义搜索树（Trie/Quadtree） | 前缀、IP 网段、点集最近邻 | 电话号码前缀、IPv4/IPv6 CIDR 路由匹配、非均衡空间分布 | 适用于高度偏斜的非平衡数据结构 |

## B-Tree 深度实战：去重、覆盖索引与联合排序

PostgreSQL 的堆表并非 InnoDB 那样的聚簇索引（IOT），**所有索引（含主键）均为二级索引**，叶子节点存储 `ctid` 指向堆表物理行。

1. **B-Tree 去重（Deduplication，PG 13+ 默认开启）**：当低基数列（如 `status`、`tenant_id`）存在大量重复键时，叶子节点自动将相同键值合并为单个条目加 `ctid` 压缩列表，索引体积可缩减 `40%~70%`。
2. **覆盖索引与 `INCLUDE` 子句**：通过在 `INCLUDE` 中附加非查询条件列，可将宽查询转为 **Index-Only Scan**（前提是堆表页已被 `VACUUM` 标记为 `all-visible`，否则仍需回表查可见性）：

```sql
-- 1. 联合索引 + INCLUDE 覆盖索引：按租户和创建时间倒序分页，直接覆盖状态与金额列
CREATE INDEX CONCURRENTLY idx_orders_tenant_ctime_inc
    ON public.orders (tenant_id, created_at DESC)
    INCLUDE (status, total_amount);

-- 2. 使用 nulls first / last 匹配业务排序，彻底消除 Sort 算子
CREATE INDEX CONCURRENTLY idx_tasks_priority
    ON public.tasks (status, scheduled_at ASC NULLS LAST);
```

> 联合索引列排序法则：**等值过滤列在前（高区分度优先） → 范围过滤或排序列在后 → 仅用于返回的投影列放 `INCLUDE`**。注意 `INCLUDE` 列不参与 B-Tree 内部页分裂比较，支持不可排序类型（如 `jsonb`、`bytea`）。

## GIN 与 JSONB 索引实战

PostgreSQL 的 `JSONB`（二进制解析存储）结合 GIN 索引几乎能覆盖半数文档型数据库需求。GIN 在 `JSONB` 上提供两种关键操作符类（Operator Class），选型差异巨大：

| 操作符类 | 支持的操作符 | 索引体积与写入性能 | 适用场景 |
| :--- | :--- | :--- | :--- |
| `jsonb_ops`（默认） | `@>`, `?`, `?|`, `?&`, `@?`, `@@` | 为每个键和值分别建倒排项，**体积较大** | 需要判断键是否存在（`?`）或复杂动态键组合查询 |
| `jsonb_path_ops`（推荐） | 仅 `@>`（包含）及 PG 12+ JSONPath `@?`/`@@` | 仅对完整“路径+值”做哈希，**体积缩小 50%~80%，查询快 2~5 倍** | 明确按嵌套路径等值过滤（如 `payload @> '{"user":{"vip":true}}'`） |

```sql
-- 1. 高性价比 JSONB 路径包含索引（生产首选）
CREATE INDEX CONCURRENTLY idx_events_payload_path
    ON public.events USING gin (payload jsonb_path_ops);

-- 命中索引的查询写法（必须使用 @> 运算符，而非 ->> 提取比较！）
SELECT id, created_at FROM public.events
WHERE payload @> '{"event_type": "payment_paid", "channel": "stripe"}';

-- 2. 高频提取单一 JSONB 字段时，直接建 B-Tree 表达式索引体积最小、速度最快
CREATE INDEX CONCURRENTLY idx_events_order_no
    ON public.events ((payload ->> 'order_no'));

-- 3. 结合 pg_trgm 实现前后双模糊查询 LIKE '%keyword%' 毫秒级走索引
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE INDEX CONCURRENTLY idx_products_name_trgm
    ON public.products USING gin (product_name gin_trgm_ops);
```

> **GIN 写入毛刺治理**：GIN 默认开启 `fastupdate = on`，将新写入暂存至 `Pending List`（上限由 `gin_pending_list_limit` 控制，默认 `4MB`），攒满时由**当前倒霉的业务写会话同步批量合并**，极易造成偶发数秒延迟尖刺。高写入库建议调小 `gin_pending_list_limit = 1MB` 或对极敏感表关闭 `WITH (fastupdate = off)` 并依靠高频率 `Autovacuum` 后台清理。

## GiST 排除约束与 BRIN 超大表压缩

### GiST 防时间段重叠（Exclusion Constraint）

在酒店预订、会议室排期或定价区间生效业务中，常规唯一索引无法防止两个时间段交叉重叠，而 PostgreSQL 独有的 **GiST 排除约束**可在数据库层提供原子级强保证：

```sql
CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE TABLE public.room_bookings (
    id         BIGSERIAL PRIMARY KEY,
    room_id    INT NOT NULL,
    during     TSTZRANGE NOT NULL,
    -- 同一房间（room_id =）的预订时间段（during &&）绝对不允许任何重叠
    EXCLUDE USING gist (room_id WITH =, during WITH &&)
);
```

### BRIN 索引：百亿行时序表的“以小博大”

BRIN 不记录单行指针，而是按物理连续的数据块（默认每 `128` 个 `8KB` 页即 `1MB` 形成一个块范围 `pages_per_range`）仅存储该区间内的 `MIN` 和 `MAX` 值。对于按时间严格递增写入、几乎不随机 `UPDATE` 的审计日志/物联网明细表，BRIN 堪称神兵：

```sql
-- 对 500GB 审计日志表的 created_at 建 BRIN 索引（索引仅占 ~3MB，秒级创建完成）
CREATE INDEX CONCURRENTLY idx_audit_logs_ctime_brin
    ON public.audit_logs USING brin (created_at)
    WITH (pages_per_range = 32, autosummarize = on);

-- 验证物理相关性（correlation 绝对值越接近 1.0，BRIN 过滤效果越好；低于 0.7 不宜用 BRIN）
SELECT attname, correlation
FROM pg_stats
WHERE tablename = 'audit_logs' AND attname = 'created_at';
```

## 部分索引（Partial Index）与表达式索引

**部分索引**通过 `WHERE` 子句只对满足特定条件的子集行建索引，是削减索引体积、加速热点状态流转的最强利器之一：

```sql
-- 1. 仅对未完成订单建索引（占全表不到 2%，索引体积缩小 50 倍，全程驻留内存）
CREATE INDEX CONCURRENTLY idx_orders_pending_only
    ON public.orders (created_at)
    WHERE status IN ('pending', 'paying');

-- 2. 部分唯一索引：软删除表中，仅要求未删除记录的邮箱全局唯一
CREATE UNIQUE INDEX CONCURRENTLY uk_users_email_active
    ON public.users (lower(email))
    WHERE deleted_at IS NULL;

-- 3. 表达式索引查询必须与定义完全一致（如 WHERE lower(email) = 'alice@example.com'）
```

## 索引健康巡检与冗余清理

每多一条无效索引，都会在每次 `INSERT`/非 HOT `UPDATE` 时产生额外 B-Tree 维护与 WAL 写放大。定期清理零扫描索引与重复前缀索引是 DBA 必修课：

```sql
-- 1. 查找长期未被使用（idx_scan = 0）且占用空间较大的非唯一索引
SELECT
    s.schemaname || '.' || s.relname AS table_name,
    s.indexrelname AS index_name,
    pg_size_pretty(pg_relation_size(s.indexrelid)) AS index_size,
    s.idx_scan
FROM pg_stat_user_indexes s
JOIN pg_index i ON i.indexrelid = s.indexrelid
WHERE s.idx_scan = 0
  AND NOT i.indisunique
  AND NOT i.indisprimary
  AND pg_relation_size(s.indexrelid) > 10 * 1024 * 1024
ORDER BY pg_relation_size(s.indexrelid) DESC;

-- 2. 检查因 CONCURRENTLY 中断遗留的无效索引（INVALID 索引只消耗写入、不被查询使用！）
SELECT indexrelid::regclass AS invalid_index, indrelid::regclass AS table_name
FROM pg_index
WHERE NOT indisvalid;
```

## 常见误区与巡检要点

1. **在 `ORDER BY` / `WHERE` 中对索引列做函数或隐式类型转换**：如 `WHERE created_at::date = '2026-01-01'` 或将 `VARCHAR` 编号列与整数比较，均会导致常规 B-Tree 彻底失效；应改写为闭开区间 `created_at >= '2026-01-01' AND created_at < '2026-01-02'`。
2. **`LIKE 'abc%'` 在非 `C` 排序规则下不走默认 B-Tree**：当数据库 `LC_COLLATE` 为 `en_US.UTF-8` 或 `zh_CN.UTF-8` 时，前缀匹配 `LIKE 'abc%'` 无法利用普通 B-Tree，建索引时必须指定操作符类 `varchar_pattern_ops`（如 `ON users (username varchar_pattern_ops)`）。
3. **只看主库 `idx_scan = 0` 就直接删索引**：若读写分离架构中报表或风控查询全部路由至只读备库，该索引在主库 `idx_scan` 永远为 0，但在备库可能是救命索引。删索引前**必须联合核对所有只读备库的 `pg_stat_user_indexes`**。
