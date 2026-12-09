## B+Tree 索引底层结构

InnoDB 使用 **B+Tree** 作为默认索引数据结构，所有数据按 `16KB` 大小的页（Page）组织：

- **非叶子节点**：仅存放索引键值与子节点页指针，单页可容纳上千个指针（以 `BIGINT` 主键 `8B` + 指针 `6B` 计，单页约存 `1170` 个索引项）。
- **叶子节点**：存放实际数据或主键值，且相邻叶子节点通过**双向链表**相连，极大提升范围查询（`BETWEEN`、`>`、`<`）与顺序扫描效率。
- **树高控制**：三层 B+Tree 即可轻松支撑约 `1170 * 1170 * 16 ≈ 2190 万` 行记录（假设单行 `1KB`），任意主键查询最多只需 `1~3` 次磁盘 I/O（根节点与上层非叶子节点通常常驻 `Buffer Pool`）。

## 聚簇索引与二级索引、回表与覆盖索引

InnoDB 表的数据文件本身就是按主键组织的 B+Tree，称为**聚簇索引（Clustered Index）**；其余手动创建的索引统称**二级索引（Secondary Index / 辅助索引）**。

| 索引类型 | 叶子节点存放内容 | 数量限制 | 查询路径 |
| :--- | :--- | :--- | :--- |
| 聚簇索引（主键） | 完整的整行数据记录（含隐藏列 `DB_TRX_ID`、`DB_ROLL_PTR`） | 每表有且仅有 1 个 | 单次 B+Tree 搜索直接拿到整行 |
| 二级索引 | 索引列的值 + **对应的主键值** | 可建多个（建议单表不超过 5 个） | 若所需列不在索引中，需持主键再查聚簇索引（**回表**） |

> 如果表未显式定义主键，InnoDB 会依次选择第一个所有列均 `NOT NULL` 的唯一索引；若仍不存在，则会生成一个全局共享的 6 字节隐藏自增 `ROW_ID`，高并发插入时易在全局 `dict_sys` 序列上产生锁争抢。因此生产表必须显式定义单调自增主键。

### 覆盖索引与索引下推（ICP）

1. **覆盖索引（Covering Index）**：查询所需的所有字段（`SELECT` 列与 `WHERE` 条件列）全部包含在二级索引的叶子节点中（含隐式附带的主键列），无需回表即可直接返回结果，`EXPLAIN` 的 `Extra` 列显示 `Using index`。
2. **索引下推（Index Condition Pushdown, ICP）**：MySQL 5.6 引入的优化。在联合索引 `(a, b)` 执行 `WHERE a = 1 AND b LIKE '%foo'` 时，原本引擎层只按 `a = 1` 取出主键回表后再交由 Server 层过滤 `b`；开启 ICP 后，存储引擎在遍历二级索引时先过滤 `b LIKE '%foo'`，剔除不符合条件的记录再回表，显著减少随机 I/O，`EXPLAIN` 的 `Extra` 列显示 `Using index condition`。

```sql
-- 假设存在表 orders(id, user_id, status, amount, created_at)
-- 联合索引：KEY idx_user_status_amount (user_id, status, amount)

-- 1. 覆盖索引：仅取 id/user_id/status/amount，无需回表（Extra: Using index）
EXPLAIN SELECT id, status, amount
FROM orders
WHERE user_id = 10086 AND status = 2;

-- 2. 触发 ICP：跳过 status 的部分条件直接由引擎在索引层过滤
EXPLAIN SELECT *
FROM orders
WHERE user_id = 10086 AND status > 1 AND amount = 9900;
```

## 联合索引设计法则与最左前缀原则

联合索引 `(a, b, c)` 在 B+Tree 中按 `a` 排序，`a` 相同时按 `b` 排序，`a, b` 都相同时按 `c` 排序。设计联合索引必须牢记四条核心排序原则：

1. **等值条件列优先，范围条件列靠后**：一旦遇到范围查询（`>`、`<`、`BETWEEN`、`LIKE 'abc%'`），其右侧列的索引有序性失效（注：`IN` 属于多点等值匹配，不中断右侧列使用；`>=` / `<=` 在边界等值点上仍可利用右侧列）。
2. **区分度（选择性）高的列放前面**：等值条件列之间，优先把基数（Cardinality）高、过滤性强的列放在左侧，快速缩小扫描行数。
3. **兼顾 `ORDER BY` / `GROUP BY` 消除文件排序**：合理排列索引顺序，避免 `Using filesort` 或 `Using temporary`。例如 `WHERE tenant_id = ? AND status = ? ORDER BY created_at DESC`，建立 `(tenant_id, status, created_at)` 即可既过滤又天然有序。
4. **控制索引冗余与宽度**：已存在 `(a, b)` 就不需要再单独建 `(a)`；单条索引总长度越短，单页可存索引项越多，B+Tree 越矮。

## 索引失效的 10 大经典场景

上线评审 SQL 时，务必逐项对照以下高频失效陷阱：

| 序号 | 失效场景 | 错误示例 | 优化改写方案 |
| :--- | :--- | :--- | :--- |
| 1 | 对索引列使用函数或表达式计算 | `WHERE YEAR(created_at) = 2026` 或 `WHERE id + 1 = 100` | 改为范围查询 `WHERE created_at >= '2026-01-01' AND created_at < '2027-01-01'` |
| 2 | 隐式类型转换（字符串列传数字） | `phone` 为 `VARCHAR`，写 `WHERE phone = 13800138000` | 严格匹配类型：`WHERE phone = '13800138000'` |
| 3 | 隐式字符集/排序规则转换 | 主表 `utf8mb4` JOIN 附表 `utf8mb3` 关联列 | 统一库表与连接字符集及 `collation`（如全站 `utf8mb4_0900_ai_ci`） |
| 4 | 违背最左前缀原则 | 索引 `(a, b, c)`，仅查 `WHERE b = 2 AND c = 3` | 补齐左侧引导列，或为高频独立查询补充合适索引 |
| 5 | `LIKE` 以通配符开头（前导模糊） | `WHERE title LIKE '%mysql%'` | 尽量右模糊 `LIKE 'mysql%'`；全文检索迁移至 Elasticsearch 或倒排索引 |
| 6 | `OR` 条件中存在未建索引列 | `WHERE indexed_a = 1 OR unindexed_b = 2` | 为 `unindexed_b` 建索引触发 `index_merge`，或改写为 `UNION ALL` |
| 7 | 范围查询阻断联合索引右侧列 | 索引 `(a, b, c)`，`WHERE a = 1 AND b > 5 AND c = 3` | 将等值列调至前面建 `(a, c, b)` |
| 8 | 使用 `!=`、`<>`、`NOT IN`、`NOT EXISTS` | `WHERE status != 0`（命中比例过高时优化器弃用索引） | 若目标值枚举少，改写为 `WHERE status IN (1, 2, 3)` |
| 9 | `IS NULL` / `IS NOT NULL` 区分度过低 | 大量记录非空时查 `WHERE remark IS NOT NULL` | 字段设为 `NOT NULL DEFAULT ''`，避免依赖空值判定 |
| 10 | 扫描行数超过优化器回表成本阈值 | 命中表 25%~30% 以上数据并回表取 `SELECT *` | 精简查询列走覆盖索引，或拆分批次条件缩小过滤范围 |

> 特别提示：很多文章笼统宣称“用 `!=` 或 `IS NULL` 一定不走索引”，这并不严谨。本质上取决于 **CBO 成本估算**：当满足条件的数据占比极低（如 1%）或走覆盖索引时，优化器依然可能选择索引范围扫描。

## 前缀索引与区分度计算

当需要对较长的字符串字段（如 `email`、`url`、`order_token`）建立索引时，完整列索引会导致单页键值数量骤减、树高增加。此时可使用**前缀索引** `INDEX idx_email (email(12))`，并提前通过以下 SQL 科学测算最佳前缀长度：

```sql
-- 计算完整列区分度，以及截取前 8 / 12 / 16 / 20 个字符时的区分度
SELECT
  COUNT(DISTINCT email) / COUNT(*) AS full_selectivity,
  COUNT(DISTINCT LEFT(email, 8))  / COUNT(*) AS sel_8,
  COUNT(DISTINCT LEFT(email, 12)) / COUNT(*) AS sel_12,
  COUNT(DISTINCT LEFT(email, 16)) / COUNT(*) AS sel_16,
  COUNT(DISTINCT LEFT(email, 20)) / COUNT(*) AS sel_20
FROM users;

-- 确认达到完整区分度 95% 以上且长度最短后创建前缀索引
ALTER TABLE users ADD INDEX idx_email_prefix (email(16));
```

### 前缀索引的两大局限性

1. **无法触发覆盖索引**：即便只 `SELECT email`，InnoDB 也必须回表核对完整字符串。
2. **无法用于 `ORDER BY` 排序**：索引中只保留了截断值，无法保证完整字段有序。
3. **共同前缀极长场景（如身份证号、带统一域名 URL）**：可考虑**倒序存储**（存 `REVERSE(url)` 并按反转前缀检索）或新增 `CRC32` / `SHA2` 哈希列配合联合查询 `WHERE url_crc = CRC32(?) AND url = ?`。

## 索引治理与冗余清理 SQL

定期排查从未被使用或彼此冗余的二级索引，能有效降低写入放大与 `Buffer Pool` 占用：

```sql
-- 1. 利用 sys 库快速发现冗余索引（如已有 (a,b) 又建了 (a)）
SELECT table_schema, table_name, redundant_index_name, dominant_index_name, sql_drop_index
FROM sys.schema_redundant_indexes
WHERE table_schema NOT IN ('mysql', 'sys', 'performance_schema');

-- 2. 查找自实例启动以来从未被读取过的索引（需确保实例已稳定运行至少一个完整业务周期）
SELECT object_schema, object_name, index_name
FROM sys.schema_unused_indexes
WHERE object_schema NOT IN ('mysql', 'sys', 'performance_schema');

-- 3. 手动刷新表统计信息（当大批量导入或删除后执行计划跑偏时）
ANALYZE TABLE orders;
```

## MySQL 8.0 进阶索引特性

- **倒序索引（Descending Index）**：MySQL 8.0 真正实现了 B+Tree 物理倒序存储。对于 `ORDER BY status ASC, created_at DESC` 这类混合升降序查询，可直接建立 `INDEX idx_status_created (status ASC, created_at DESC)` 彻底消除 `Using filesort`。
- **不可见索引（Invisible Index）**：删除线上历史大表疑似冗余索引前，切忌直接 `DROP INDEX`。应先执行 `ALTER TABLE orders ALTER INDEX idx_old INVISIBLE;` 观察 1~2 个完整业务周期确认无慢查询回退，若出现异常可毫秒级改回 `VISIBLE` 回滚，确认安全后再彻底删除。
- **函数索引（Functional Index）**：对 `JSON` 字段提取值或日期截取高频检索，MySQL 8.0.13+ 支持直接建函数索引，如 `ALTER TABLE users ADD INDEX idx_birth_month ((MONTH(birthday)));`，规避常规表达式导致索引失效的痛点。

