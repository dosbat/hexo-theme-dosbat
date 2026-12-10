## 声明式分区表（Declarative Partitioning）设计规范

当单表物理体积突破 `50GB~100GB`（或行数过亿、索引无法常驻内存、历史数据有明确按月/按天清理诉求）时，PostgreSQL 10+ 原生**声明式分区表**（在 PG 15/16/17 中已具备极成熟的分区裁剪与并发 `DETACH` 能力）是首选治理手段。

| 分区策略 | 语法关键字 | 典型业务场景 | 核心优势与注意点 |
| :--- | :--- | :--- | :--- |
| **范围分区** | `PARTITION BY RANGE (created_at)` | 订单、流水、审计日志、监控明细 | 配合 `DETACH/DROP` 实现**毫秒级零膨胀清理**历史冷数据，替代高开销 `DELETE` |
| **列表分区** | `PARTITION BY LIST (region / tenant_tier)` | 跨地域合规隔离、大客户独立分区 | 便于将特定大客户挂载至独立高速表空间或单独配置 Autovacuum |
| **哈希分区** | `PARTITION BY HASH (user_id)` | 无明显时间衰减的高并发均匀打散 | 缩小单索引树高度与锁粒度，但不便于按时间快速淘汰旧数据 |

### 关键约束与分区裁剪（Partition Pruning）

- **唯一约束/主键必须包含分区键**：PostgreSQL 不支持跨分区的全局唯一索引，因此主表定义 `PRIMARY KEY` 或 `UNIQUE` 时**必须包含分区列**（如 `PRIMARY KEY (id, created_at)`）。
- **启用静态与运行时分区裁剪**：确保 `enable_partition_pruning = on`（默认开启），且查询条件中的分区键必须**裸列比较**（`created_at >= '2026-05-01' AND created_at < '2026-06-01'`），严禁写成 `date_trunc('month', created_at) = ...` 导致扫描全部几百个分区！

```sql
-- 1. 创建按月 RANGE 声明式分区父表（PG 15+ 推荐规范）
CREATE TABLE public.order_events (
    id          BIGINT GENERATED ALWAYS AS IDENTITY,
    tenant_id   INT NOT NULL,
    event_type  TEXT NOT NULL,
    payload     JSONB NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (id, created_at)
) PARTITION BY RANGE (created_at);

-- 在父表创建索引，PostgreSQL 会自动在所有现有及未来新建子分区上同步创建对应索引
CREATE INDEX idx_order_events_tenant_ctime ON public.order_events (tenant_id, created_at DESC);

-- 2. 创建月度子分区与兜底 DEFAULT 分区（注意：生产慎用 DEFAULT 分区，否则新建分区需全扫它锁表！）
CREATE TABLE public.order_events_2026_05 PARTITION OF public.order_events
    FOR VALUES FROM ('2026-05-01 00:00:00+08') TO ('2026-06-01 00:00:00+08');
CREATE TABLE public.order_events_2026_06 PARTITION OF public.order_events
    FOR VALUES FROM ('2026-06-01 00:00:00+08') TO ('2026-07-01 00:00:00+08');

-- 3. 零锁卸载过期历史分区（PG 14+ 原生 CONCURRENTLY，仅持 4 级锁，绝不阻塞线上读写！）
ALTER TABLE public.order_events DETACH PARTITION public.order_events_2025_05 CONCURRENTLY;
-- 确认无业务引用且归档完成后再安全删除
DROP TABLE public.order_events_2025_05;
```

### 使用 `pg_partman` 自动化分区预建与清理

手工维护月/日分区极易因忘记提前建下月分区导致凌晨零点全站写入报错 `no partition of relation found for row`。生产强烈推荐使用 **`pg_partman`** 扩展配合后台 BGW（或 `pg_cron`）自动提前预建 3~6 个未来分区并按保留期自动卸载归档：

```sql
CREATE EXTENSION IF NOT EXISTS pg_partman;

SELECT partman.create_parent(
    p_parent_table => 'public.order_events',
    p_control      => 'created_at',
    p_interval     => '1 month',
    p_premake      => 4,             -- 永远提前预建未来 4 个月分区，防凌晨断档
    p_default_table => false         -- 不建 DEFAULT 分区，保证自动扩展绝对无锁
);
-- 定期调度执行：SELECT partman.run_maintenance();
```

## `CREATE INDEX CONCURRENTLY` 并发建索引机制与排雷

普通 `CREATE INDEX` 会持有 **5 级 `SHARE` 锁**，在构建大表索引的几十分钟内**彻底阻塞该表全部 `INSERT`/`UPDATE`/`DELETE`**，在线上大表无异于生产事故！生产建删索引必须强制使用 **`CONCURRENTLY`**：

```sql
-- 生产唯一允许的大表在线建索引/删索引语法（仅持有 4 级 SHARE UPDATE EXCLUSIVE 锁）
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_orders_uid_status
    ON public.orders (user_id, status);

DROP INDEX CONCURRENTLY IF EXISTS idx_orders_legacy;
```

**`CONCURRENTLY` 内部两次全表扫描机制与两大避坑点**：
1. 无法在显式事务块（`BEGIN ... COMMIT`）中执行——使用 Flyway / Liquibase / Alembic 等迁移工具时需标记非事务执行（如 Liquibase `runInTransaction="false"`）。
2. **中断会留下 `INVALID` 无效索引**：若构建期间遭遇唯一键冲突、死锁或手动取消，索引元数据已存在但标记为 `indisvalid = false`。**无效索引不会服务查询，却会拖慢后续每次写入！**必须检查 `pg_index` 并先 `DROP INDEX CONCURRENTLY` 清理后再重建（PG 12+ 也支持 `REINDEX INDEX CONCURRENTLY` 无锁修复膨胀或无效索引）。

## PostgreSQL 15/16/17 零锁 DDL 变更规范清单

生产执行任何 DDL，必须在同一会话中强制设置 **`lock_timeout` 与 `statement_timeout`**，配合退避重试脚本防止“8 级锁排队雪崩”拖垮全库：

```sql
-- 生产 DDL 黄金保护前缀（3 秒抢不到锁立刻主动失败，绝不堵死业务连接池！）
SET lock_timeout = '3s';
SET statement_timeout = '10s';
```

| 变更场景 | 危险做法（锁表/重写全表） | 生产零锁安全做法（PG 11~17 最佳实践） |
| :--- | :--- | :--- |
| 新增带默认值的列 | PG 10 旧版重写全表 | PG 11+ **常量默认值**（如 `DEFAULT 0`、`DEFAULT now()` 仅易变函数除外）秒级元数据变更不重写表；注意 `DEFAULT random()` 等 `VOLATILE` 函数仍会重写全表！ |
| 新增 `NOT NULL` 约束 | `ALTER TABLE t ALTER COLUMN c SET NOT NULL;`（持 8 级锁全表扫描验证！） | **两步零锁法**：① `ALTER TABLE t ADD CONSTRAINT chk_c_nn CHECK (c IS NOT NULL) NOT VALID;`（毫秒级仅校验新写入）；② `ALTER TABLE t VALIDATE CONSTRAINT chk_c_nn;`（仅持 4 级锁不阻塞读写！PG 12+ 随后执行 `SET NOT NULL` 可秒级复用该约束跳过全扫） |
| 新增外键 / `CHECK` 约束 | 直接 `ADD CONSTRAINT fk_...`（持 6 级锁全扫并堵写） | 同上采用 **`NOT VALID` + `VALIDATE CONSTRAINT`** 两步走 |
| 修改字段类型 | `ALTER COLUMN col TYPE BIGINT` 或 `VARCHAR(50)` 缩短（全表重写 + 8 级锁） | ① `VARCHAR(50)` 扩容至 `VARCHAR(200)` 或改 `TEXT` 为**纯元数据秒改（零重写）**；② 改 `INT → BIGINT` 等不兼容类型需“新增列 + 触发器/应用双写 + 分批回填 + 切换列名” |
| 删旧列 | 直接 `DROP COLUMN` 后立刻期望回收磁盘 | `DROP COLUMN` 仅打逻辑隐藏标记，**秒级完成但不释放物理空间**；先确保应用代码不再 `SELECT *` 或引用该列再删 |
| 建分区表全局索引 | 直接在父表执行 `CREATE INDEX CONCURRENTLY`（语法不支持！） | 先在父表建 `CREATE INDEX idx_p ON ONLY parent (...)`（仅建元数据外壳），再对每个子分区逐一 `CREATE INDEX CONCURRENTLY`，最后逐一 `ALTER INDEX idx_p ATTACH PARTITION idx_child` |

## 常见误区与巡检要点

1. **在迁移工具默认事务里放 DDL 且不设 `lock_timeout`**：Flyway/Prisma/Django Migrations 一旦在长事务或高峰期执行 `ALTER TABLE`，8 级锁排队 10 秒即可把全站连接打满。务必在迁移连接参数或脚本首行强制注入 `SET lock_timeout = '3s';`，失败后间隔 5 秒重试 3 次。
2. **过度拆分数千个微小子分区**：虽然 PG 15+ 分区裁剪性能极佳，但单表挂载超过 `1000` 个分区仍会显著抬升 `Planning Time`、系统目录缓存与连接私有内存开销；通常单分区控制在 `10GB~50GB`、活跃分区总数控制在数百个以内最为稳健。
3. **在分区父表保留 `DEFAULT` 分区却持续往里写入**：一旦有数据落入 `DEFAULT` 分区，后续尝试 `CREATE TABLE ... PARTITION OF` 新增正常范围分区时，PostgreSQL 必须扫描整个 `DEFAULT` 分区确认无重叠数据并持有 8 级锁。务必用 `pg_partman` 提前预建并监控避免使用 `DEFAULT` 分区。
