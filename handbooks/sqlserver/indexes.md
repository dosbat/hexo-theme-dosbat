## 聚集索引、堆表与非聚集索引原理

SQL Server 的行存表（Rowstore）按物理组织方式分为两类：**堆表（Heap，无聚集索引）**与**聚集索引表（Clustered Index Table）**。每张表最多只能有一个聚集索引，因为其叶子节点直接按索引键顺序存放完整数据行。

| 维度 | 聚集索引（Clustered Index） | 非聚集索引（Nonclustered Index） | 堆表（Heap） |
| :--- | :--- | :--- | :--- |
| 物理存储结构 | B-Tree 叶子页即**完整数据页**，全表数据按键值逻辑有序 | 独立 B-Tree，叶子页存索引键 + **行定位器（Row Locator）** | 无序数据页集合，靠 IAM 页追踪归属 |
| 叶子页行指针 | 无额外指针，直接命中数据 | 若表有聚集索引则存**聚集键**；若表是堆表则存 8 字节 **RID**（文件:页:槽） | 无 |
| 回表代价 | 无回表（一次树遍历即得全部列） | 查询列不在索引中时触发 **Key Lookup** 或 **RID Lookup** | 更新变长列易产生 **Forwarded Records**（额外 I/O 跳转） |
| 生产建议 | 核心业务表**强制建聚集索引**（窄、唯一、单调递增、静态） | 围绕高频 `WHERE / JOIN / ORDER BY` 构建，善用 `INCLUDE` 消除回表 | 仅适合极少数高速批量导入的临时 Staging 表 |

### 聚集索引键设计四原则（N-U-S-E）

由于表的**每一个非聚集索引叶子页都要冗余存储一份聚集索引键**，聚集键的选型直接决定全表存储体积与写入性能：

- **Narrow（窄）**：优先使用 `INT`（4B）或 `BIGINT`（8B），切忌用 `NVARCHAR(128)` 或多列宽组合做聚集键，否则所有二级索引体积成倍膨胀。
- **Unique（唯一）**：若聚集索引未声明 `UNIQUE`，SQL Server 会隐式为重复键附加 4 字节 `uniquifier`，徒增开销。
- **Static（静态不可变）**：修改聚集键值等价于在原位置删除并在新位置插入，且会联动更新该表所有非聚集索引。
- **Ever-Increasing（单调递增）**：使用 `IDENTITY`、`SEQUENCE` 或 `NEWSEQUENTIALID()` 追加写入末端页；严禁直接将随机 `NEWID()`（UUID v4）作为聚集主键，否则必然引发严重**页拆分（Page Split）**与海量日志膨胀。

## 覆盖索引、INCLUDE 包含列与筛选索引

当非聚集索引未包含 `SELECT` 列表中的全部字段时，优化器不得不先在非聚集索引定位聚集键，再逐行回表查找聚集索引（`Key Lookup`）。当返回行数超过一定比例（通常仅占全表 `1%~5%` 临界点，Tipping Point），优化器会直接放弃该非聚集索引，退化为**全表聚集索引扫描（Clustered Index Scan）**。

### `INCLUDE` 包含列的精妙之处

将仅出现在 `SELECT` 中、不参与过滤/排序的列放入 `INCLUDE (...)` 子句：

- **仅存储在 B-Tree 叶子级**，不进入非叶子节点（Root/Intermediate），显著降低索引树高度并减少内存占用。
- **突破键列 900/1700 字节限制**，甚至允许包含 `NVARCHAR(MAX)` 等大字段，彻底消除 `Key Lookup`。

### 筛选索引（Filtered Index）

针对数据高度倾斜的列（如订单表仅 `2%` 处于 `status = 'PENDING'`，其余 `98%` 为历史归档状态），使用 `WHERE` 子句构建筛选索引，体积极小且维护成本近乎为零：

```sql
-- 1. 联合键 + INCLUDE 覆盖索引：等值列放前，范围列放后，输出列放 INCLUDE
CREATE NONCLUSTERED INDEX IX_Orders_Tenant_Status_CreatedAt
ON dbo.Orders (tenant_id, order_status, created_at DESC)
INCLUDE (order_no, total_amount, customer_id)
WITH (ONLINE = ON, FILLFACTOR = 90, DATA_COMPRESSION = PAGE);

-- 2. 筛选索引：仅为极少数待处理工单建立超轻量局部索引
CREATE NONCLUSTERED INDEX IX_Orders_PendingOnly
ON dbo.Orders (created_at)
INCLUDE (order_no, customer_id)
WHERE order_status = 1 AND is_deleted = 0
WITH (ONLINE = ON);
```

> 避坑提示：使用筛选索引时，查询条件必须采用**字面量常量**（如 `WHERE order_status = 1`），若通过参数化变量传入（`@status = 1`），由于编译期无法确定参数是否落入筛选区间，优化器默认**不会选中筛选索引**（除非加 `OPTION (RECOMPILE)`）。

## 缺失索引与冗余/僵尸索引 DMV 诊断

盲目堆砌索引会让每一次 `INSERT/UPDATE/DELETE` 承担多倍写放大与锁开销。生产环境应定期交叉比对“索引使用率”与“缺失索引建议”：

```sql
-- 1. 定位写入开销大但几乎从未被读取的“僵尸索引”（注意：统计信息在实例重启后清零）
SELECT TOP (20)
    OBJECT_SCHEMA_NAME(i.object_id) + '.' + OBJECT_NAME(i.object_id) AS table_name,
    i.name AS index_name,
    i.type_desc,
    ISNULL(u.user_seeks, 0) + ISNULL(u.user_scans, 0) + ISNULL(u.user_lookups, 0) AS total_reads,
    ISNULL(u.user_updates, 0) AS total_writes,
    SUM(ps.used_page_count) * 8 / 1024 AS size_mb
FROM sys.indexes AS i
JOIN sys.dm_db_partition_stats AS ps
    ON i.object_id = ps.object_id AND i.index_id = ps.index_id
LEFT JOIN sys.dm_db_index_usage_stats AS u
    ON i.object_id = u.object_id AND i.index_id = u.index_id AND u.database_id = DB_ID()
WHERE OBJECTPROPERTY(i.object_id, 'IsUserTable') = 1
  AND i.index_id > 1 AND i.is_primary_key = 0 AND i.is_unique_constraint = 0
GROUP BY i.object_id, i.name, i.type_desc, u.user_seeks, u.user_scans, u.user_lookups, u.user_updates
HAVING ISNULL(u.user_seeks, 0) + ISNULL(u.user_scans, 0) + ISNULL(u.user_lookups, 0) < 50
   AND ISNULL(u.user_updates, 0) > 10000
ORDER BY size_mb DESC, total_writes DESC;

-- 2. 按综合收益分值（Impact Score）查看缺失索引建议（切忌无脑照搬，需合并相似列）
SELECT TOP (15)
    ROUND(s.avg_total_user_cost * s.avg_user_impact * (s.user_seeks + s.user_scans), 0) AS impact_score,
    d.statement AS table_name,
    d.equality_columns,
    d.inequality_columns,
    d.included_columns,
    s.user_seeks,
    s.avg_user_impact
FROM sys.dm_db_missing_index_group_stats AS s
JOIN sys.dm_db_missing_index_groups AS g ON s.group_handle = g.index_group_handle
JOIN sys.dm_db_missing_index_details AS d ON g.index_handle = d.index_handle
WHERE d.database_id = DB_ID()
ORDER BY impact_score DESC;
```

## 列存储索引（Columnstore Index）与 HTAP

针对千万级以上的数据仓库、BI 聚合分析与实时运营分析（HTAP），SQL Server 的**列存储索引**采用按列压缩存储（通常实现 **5x~15x 压缩比**）与**批处理模式（Batch Mode Execution，每次向量化处理 ~900 行）**，聚合扫描速度比传统 B-Tree 行存快 10~100 倍。

- **聚集列存储索引（CCI）**：整表以约 `1,048,576` 行一个 **Rowgroup** 压缩存储；零散小批量写入先落入行存 `Delta Store`，凑满阈值后由后台 `Tuple Mover` 压缩为只读 `COMPRESSED` Rowgroup。
- **非聚集列存储索引（NCCI）**：在 OLTP 聚集行存表上叠加只读/可更新的列存储索引，实现**事务处理与实时报表分析（Real-Time Operational Analytics）**共存，并可配合 `WHERE` 筛选仅压缩历史冷数据。

```sql
-- 1. 数据仓库事实表创建聚集列存储索引（SQL Server 2022 支持 ORDER 预排序提升段消除）
CREATE CLUSTERED COLUMNSTORE INDEX CCI_FactSales
ON dw.FactSales
ORDER (sale_date_key, store_id);

-- 2. 查看列存储 Rowgroup 压缩状态与删除行比例（Deleted Rows > 20% 建议 REORGANIZE）
SELECT
    OBJECT_NAME(object_id) AS table_name,
    row_group_id,
    state_desc,
    total_rows,
    deleted_rows,
    CAST(deleted_rows * 100.0 / NULLIF(total_rows, 0) AS DECIMAL(5,2)) AS deleted_pct,
    size_in_bytes / 1024 / 1024 AS size_mb
FROM sys.dm_db_column_store_row_group_physical_stats
WHERE object_id = OBJECT_ID('dw.FactSales')
ORDER BY row_group_id;
```

## 索引失效与性能陷阱清单

1. **非 SARGable 谓词写法**：在索引列上套用函数（`WHERE YEAR(created_at) = 2026`）、算术运算（`WHERE amount * 100 > 500`）或前导通配符（`LIKE N'%abc'`），会导致索引 Seek 退化为全索引 Scan。应改写为范围比较 `created_at >= '2026-01-01' AND created_at < '2027-01-01'`。
2. **隐式数据类型转换（`CONVERT_IMPLICIT`）**：常见于表列为 `VARCHAR(32)`，但 JDBC/.NET ORM 默认以 `NVARCHAR`（Unicode）传参。由于 `NVARCHAR` 优先级高于 `VARCHAR`，SQL Server 会被迫对表列逐行执行 `CONVERT_IMPLICIT(nvarchar, col)`，彻底废掉索引！务必确保应用连接参数（如 JDBC `sendStringParametersAsUnicode=false`）或列类型严格对齐。
3. **盲目给非聚集索引加 `FILLFACTOR = 70`**：仅对存在大量中段随机插入或变长更新的索引适当调低填充因子（如 `85~90`）；单调递增主键保持默认 `100`（或 `0`），否则白白浪费 30% Buffer Pool 内存与扫描 I/O。
