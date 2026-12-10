## 分区表选型与本地索引（Local Index）治理

当单张业务表体积突破 **50GB 或 1 亿行**时，全表统计信息收集耗时剧增、索引高度膨胀、历史数据 `DELETE` 产生巨量 Undo/Redo 与碎片。引入 **Oracle Partitioning** 可实现三大生产收益：**分区裁剪（Partition Pruning，只扫目标分区）**、**毫秒级 `DROP/TRUNCATE PARTITION` 清理历史数据（零 Undo 产生）** 与 **分区分层冷热存储**。

| 分区策略 | 划分依据 | 典型业务场景 | 生产设计要点 |
| :--- | :--- | :--- | :--- |
| `INTERVAL RANGE`（自动间隔范围，推荐） | 按时间列（`created_at`）自动按月/按天动态建分区 | 订单、交易流水、日志、埋点表 | 彻底告别手工预建下月分区遗漏导致 `ORA-14400` 写入报错 |
| `HASH`（哈希分区） | 按高基数列（如 `user_id`/`order_id`）取模打散 | 解决 RAC 并发插入右倾热块争用 | 分区数**必须是 2 的幂次**（如 `16`、`32`、`64`），保证数据均匀分布 |
| `LIST`（列表分区） | 按枚举值（如 `region_code`、`tenant_id`）划分 | 多租户 SaaS、按省份/大区隔离业务 | 12.2+ 支持 `AUTOMATIC LIST` 自动为新枚举值建分区 |
| `RANGE-HASH` / `RANGE-LIST`（组合分区） | 一级按时间范围，二级按哈希或租户切分 | 百亿行超大流水表兼顾历史清理与高并发写 | 既支持按月秒级 `DROP PARTITION`，又打散单月内的写入热点 |

### Local Index vs Global Index 铁律

- **优先全部使用 `LOCAL`（本地索引）**：每个分区拥有独立索引段，执行 `DROP/TRUNCATE/EXCHANGE PARTITION` 时仅同步删除对应本地索引段，**绝不导致整表索引失效**。注意：唯一本地索引的列中**必须包含分区键**。
- **审慎使用 `GLOBAL`（全局索引）**：跨全部表分区的单一索引（如不包含时间分区键的全局唯一主键）。若对含全局索引的表执行 `DROP PARTITION` 忘记加 `UPDATE GLOBAL INDEXES`，会导致整个全局索引瞬间变为 **`UNUSABLE`**，引发线上查询大面积报错 `ORA-01502`！12c+ 的 `UPDATE GLOBAL INDEXES` 已优化为异步延迟维护（瞬间完成且索引保持 `VALID`，由后台自动清理孤立条目）。

```sql
-- 1. 生产标准：按月自动间隔分区表 + 本地组合索引 + 开启增量统计信息
CREATE TABLE app_trade_log (
  trade_id    NUMBER(19)    NOT NULL,
  account_id  NUMBER(19)    NOT NULL,
  trade_amt   NUMBER(18, 2) NOT NULL,
  status      VARCHAR2(16)  NOT NULL,
  created_at  TIMESTAMP(3)  NOT NULL,
  CONSTRAINT pk_trade_log PRIMARY KEY (trade_id, created_at) USING INDEX LOCAL
)
PARTITION BY RANGE (created_at)
INTERVAL (NUMTOYMINTERVAL(1, 'MONTH'))
(
  PARTITION p_2026_01 VALUES LESS THAN (TIMESTAMP '2026-02-01 00:00:00')
)
TABLESPACE app_data_ts;

CREATE INDEX idx_trade_acct_dt ON app_trade_log (account_id, created_at) LOCAL TABLESPACE app_idx_ts;

-- 2. 毫秒级安全清理 1 年前过期历史分区（含全局索引时务必加 UPDATE GLOBAL INDEXES）
ALTER TABLE app_trade_log DROP PARTITION FOR (TIMESTAMP '2025-01-15 00:00:00') UPDATE GLOBAL INDEXES;

-- 3. 使用 EXCHANGE PARTITION 实现零锁瞬时历史数据归档至归档表
ALTER TABLE app_trade_log EXCHANGE PARTITION p_2025_02 WITH TABLE app_trade_log_arc_202502
  WITHOUT VALIDATION UPDATE GLOBAL INDEXES;
```

## 表空间规划与在线无损扩容

生产环境应严格分离业务数据表空间、索引表空间、临时表空间（`TEMP`）与回滚表空间（`UNDO`），切忌把业务表塞入 `SYSTEM`/`SYSAUX`/`USERS`。

- **Bigfile vs Smallfile 表空间**：传统 `Smallfile` 单个 8KB 块数据文件上限为 **32GB**（超 32GB 必须不断新增文件）；**Bigfile 表空间**仅含 1 个数据文件，8KB 块上限高达 **32TB**，极大简化 ASM 环境下数十 TB 大库的文件管理与控制文件体积，扩容只需一条 `ALTER TABLESPACE ... RESIZE`。

```sql
-- 1. 创建生产标准 Bigfile 表空间（ASM 环境下开启 OMF 无需手写文件路径）
CREATE BIGFILE TABLESPACE app_data_ts
  DATAFILE '+DATA' SIZE 50G AUTOEXTEND ON NEXT 4G MAXSIZE 4T
  EXTENT MANAGEMENT LOCAL AUTOALLOCATE
  SEGMENT SPACE MANAGEMENT AUTO;

-- 2. Smallfile 表空间安全扩容（新增一个 32G 上限文件，避免把原文件无限撑爆磁盘）
ALTER TABLESPACE app_data_ts ADD DATAFILE '+DATA' SIZE 10G AUTOEXTEND ON NEXT 1G MAXSIZE 32767M;

-- 3. 临时表空间 TEMP 扩容与清理占用过大的排序会话
ALTER TABLESPACE temp ADD TEMPFILE '+DATA' SIZE 16G AUTOEXTEND ON NEXT 1G MAXSIZE 32767M;
-- 查看当前占用 TEMP 超过 1GB 的罪魁祸首 SQL
SELECT s.sid, s.serial#, s.username, u.sql_id,
       ROUND(SUM(u.blocks) * 8 / 1024, 1) AS temp_mb
FROM   v$tempseg_usage u
JOIN   v$session s ON u.session_addr = s.saddr
GROUP  BY s.sid, s.serial#, s.username, u.sql_id
HAVING SUM(u.blocks) * 8 / 1024 > 1024
ORDER  BY temp_mb DESC;
```

## 在线表重组、高水位线（HWM）回收与 LOB 优化

Oracle 表执行大批量 `DELETE` 后，**高水位线（High Water Mark, HWM）不会自动下降**。后续全表扫描（FTS）仍会傻傻扫描直到 HWM 处的所有空数据块，导致一张只剩 1 万行的表全扫耗时竟和 1000 万行时一样长！

### 三种无停机碎片回收与在线转换方案对比

| 运维手段 | 适用版本与场景 | 锁表影响 | 索引状态 |
| :--- | :--- | :--- | :--- |
| `ALTER TABLE ... SHRINK SPACE COMPACT / CASCADE` | ASSM 表空间常规碎片收缩，支持不停机在线降 HWM | `COMPACT` 阶段仅行锁；最终降 HWM 瞬间需短暂表锁 | **自动维护，保持 `VALID`** |
| `ALTER TABLE ... MOVE ONLINE UPDATE INDEXES` | **Oracle 12.2/19c+ 杀手级特性**：跨表空间迁移、开启压缩、重组表/分区及降 HWM | **全程在线不阻塞业务 DML**（仅末尾元数据切换毫秒锁） | **自动在线重建，保持 `VALID`** |
| `DBMS_REDEFINITION`（在线重定义） | 普通非分区大表**零停机在线改造为分区表**、修改列数据类型或大结构重构 | 基于物化视图日志增量同步，仅最终 `FINISH` 毫秒级切换锁 | 完整克隆约束、索引、触发器与权限 |

```sql
-- 1. 方案 A：19c+ 在线收缩单表/单分区高水位线并平滑更新索引（最推荐！）
ALTER TABLE app_orders ENABLE ROW MOVEMENT;
ALTER TABLE app_orders SHRINK SPACE COMPACT;   -- 高峰期先搬移数据行，零表锁
ALTER TABLE app_orders SHRINK SPACE;           -- 低峰窗口快速下调 HWM 释放空闲区

-- 2. 方案 B：19c+ 直接在线 Move 分区（同时完成降 HWM、消除行迁移并迁移至冷数据表空间）
ALTER TABLE app_trade_log MOVE PARTITION p_2025_06
  TABLESPACE app_cold_ts COMPRESS FOR OLTP ONLINE UPDATE INDEXES;

-- 3. 方案 C：19c+ 普通表一键在线改造为分区表（比 DBMS_REDEFINITION 更简洁！）
ALTER TABLE app_legacy_orders MODIFY
  PARTITION BY RANGE (created_at) INTERVAL (NUMTOYMINTERVAL(1, 'MONTH'))
  (PARTITION p_init VALUES LESS THAN (TIMESTAMP '2026-01-01 00:00:00'))
  ONLINE
  UPDATE INDEXES (
    idx_legacy_cust LOCAL,
    pk_legacy_orders GLOBAL
  );

-- 4. 巡检存在严重高水位线虚胖的候选表（浪费空间 > 500MB 且浪费率 > 40%）
SELECT owner, table_name,
       ROUND(blocks * 8 / 1024, 1) AS alloc_mb,
       ROUND(num_rows * avg_row_len / 1024 / 1024, 1) AS est_data_mb,
       ROUND((blocks * 8 / 1024) - (num_rows * avg_row_len / 1024 / 1024), 1) AS waste_mb
FROM   dba_tables
WHERE  owner = 'APP_USER'
AND    blocks > 65536
AND    (blocks * 8192 - NVL(num_rows * avg_row_len, 0)) > 500 * 1024 * 1024
ORDER  BY waste_mb DESC;
```

## 常见误区与 LOB 段治理要点

1. **老式 `BASICFILE LOB` 空间只增不减**：新建含 `CLOB`/`BLOB`/`JSON` 的表必须强制使用 **`SECUREFILE`** 存储（12c+ 默认，可通过 `db_securefile=PREFERRED` 确认），并开启 `ENABLE STORAGE IN ROW`（小于 4KB 的短文本直接内联存表块避免额外读 LOB 段）；对于历史遗留 `BASICFILE` 大字段表，可通过 `ALTER TABLE t MOVE LOB(payload) STORE AS SECUREFILE (TABLESPACE app_lob_ts DEDUPLICATE COMPRESS MEDIUM) ONLINE;` 在线迁移瘦身。
2. **执行 `SHRINK SPACE` 忘记核查函数索引与触发器**：开启 `ENABLE ROW MOVEMENT` 会改变行的物理 `ROWID`，严禁对业务层缓存持久化了 `ROWID` 的表执行 `SHRINK` 或 `MOVE`；若表上存在函数索引，需优先改用 19c `MOVE ONLINE UPDATE INDEXES`。
3. **跨分区查询未携带分区键导致全分区扫描**：在 AWR 执行计划中看到 `PARTITION RANGE ALL` 且扫描数百个分区时，说明查询条件漏写了分区键或对分区键套了函数（如 `TO_CHAR(created_at, 'YYYYMM') = '202604'`），必须改写为原生时间范围谓词以触发 `PARTITION RANGE SINGLE/ITERATOR` 精准裁剪。
