## 单表 2000 万行临界点与 B+Tree 高度估算

业界常说“MySQL 单表超过 2000 万行就要考虑拆分”，这并非 MySQL 的硬性物理上限，而是由 **InnoDB B+Tree 索引高度、内存命中率与运维窗口**共同决定的工程拐点。我们可以通过默认 `16KB`（`16384 Bytes`）数据页做一次精确估算：

- **非叶子节点容量**：假设主键为 `BIGINT`（`8 Bytes`），InnoDB 子页指针占用 `6 Bytes`，每条索引项共 `14 Bytes`。扣除页头与页尾开销后，单页可存约 `15000 / 14 ≈ 1070` 个指针。
- **叶子节点容量**：若单行记录平均大小为 `1KB`，扣除页元数据后，每页可存约 `15` 行完整数据。
- **3 层 B+Tree 总行数**：`1070（第 1 层） × 1070（第 2 层） × 15（第 3 层叶子） ≈ 1717 万 ~ 2000 万行`。

一旦单表突破 3 层升至 **4 层 B+Tree**，且整表数据量（如 `30GB~100GB`）远超 `Buffer Pool` 可分配热区时，会引发四重连锁问题：① 每次索引查询多一次随机磁盘 I/O；② 二级索引体积膨胀导致 `Buffer Pool` 命中率骤降；③ `ALTER TABLE` 在线加列/加索引耗时从分钟级拉长至数小时；④ `DELETE` 清理历史数据产生巨量 `Undo` 与 `Binlog`，极易引发主从延迟。

| 数据规模与负载特征 | 推荐治理方案 | 核心适用前提与注意事项 |
| :--- | :--- | :--- |
| `< 500 万行` 且 `< 5GB` | **单表 + 索引调优** | 严禁过度设计；优先优化联合索引、覆盖索引与慢查询 |
| `500 万 ~ 5000 万行`（按时间增长） | **原生 `RANGE` 分区表 / 冷热归档** | 查询绝大多数携带时间条件，历史数据按月整体过期淘汰 |
| `5000 万 ~ 数亿行` 且**高并发写入** | **水平分库分表（ShardingSphere / Vitess）** | 存在清晰路由维度（如 `user_id` / `tenant_id`），能接受跨分片受限 |
| **海量日志/分析/时序**（十亿级+） | **异构存储（ClickHouse / Doris / TiDB）** | MySQL 仅保留近期热态 OLTP 数据，分析查询卸载到列存或分布式库 |

## MySQL 原生 `RANGE` 分区表实战与毫秒级清理

对于订单流水、审计日志、消息记录等**强时间属性大表**，如果写并发尚未打爆单机主库，优先使用 MySQL 原生 `RANGE` 分区表——**应用代码零改动**，且清理历史数据时用 `DROP PARTITION` 替代 `DELETE`，直接删除底层独立 `.ibd` 分区文件，耗时仅需**毫秒级**，几乎不产生 Undo 与碎片。

> 核心硬约束（极易踩坑）：MySQL 要求**分区键必须包含在表的每一个主键（`PRIMARY KEY`）和唯一索引（`UNIQUE KEY`）中**。因此通常需要将主键设为复合主键 `(id, created_at)`。

```sql
-- 按月创建 RANGE COLUMNS 分区表（支持 DATETIME/DATE 直接比较，比 TO_DAYS 更直观）
CREATE TABLE t_audit_log (
  id          BIGINT UNSIGNED NOT NULL,
  tenant_id   BIGINT UNSIGNED NOT NULL,
  actor_id    BIGINT UNSIGNED NOT NULL,
  action_type VARCHAR(32)     NOT NULL,
  payload     JSON            DEFAULT NULL,
  created_at  DATETIME        NOT NULL,
  PRIMARY KEY (id, created_at),
  KEY idx_tenant_time (tenant_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
PARTITION BY RANGE COLUMNS (created_at) (
  PARTITION p202609 VALUES LESS THAN ('2026-10-01 00:00:00'),
  PARTITION p202610 VALUES LESS THAN ('2026-11-01 00:00:00'),
  PARTITION p202611 VALUES LESS THAN ('2026-12-01 00:00:00'),
  PARTITION p202612 VALUES LESS THAN ('2027-01-01 00:00:00')
);

-- 1. 验证分区裁剪（Partition Pruning）：partitions 列应仅命中 p202612，严禁全分区扫描！
EXPLAIN SELECT id, action_type FROM t_audit_log
WHERE tenant_id = 1001 AND created_at >= '2026-12-01' AND created_at < '2026-12-10';

-- 2. 提前预建未来 3 个月分区（通过定时调度脚本自动执行，避免写入超界报 Error 1526）
ALTER TABLE t_audit_log ADD PARTITION (
  PARTITION p202701 VALUES LESS THAN ('2027-02-01 00:00:00'),
  PARTITION p202702 VALUES LESS THAN ('2027-03-01 00:00:00')
);

-- 3. 毫秒级淘汰 3 个月前历史分区（先确认无业务依赖及已冷备，切勿对大表用 DELETE）
ALTER TABLE t_audit_log DROP PARTITION p202609;
```

**分区表运维避坑要点**：
- **慎设兜底 `MAXVALUE` 分区**：如果预建脚本失灵导致数据写入了 `pmax`，后续必须用 `REORGANIZE PARTITION` 拆分 `pmax`，这会触发整分区数据拷贝与锁表；更稳妥的做法是不设 `pmax` 并提前 3 个月自动建分区 + 每日巡检告警剩余分区数 `< 2`。
- **控制单表分区总数**：单表分区数建议不超过 `50~100` 个（如按月保留 24~36 个分区），过多分区会导致 `open_files_limit` 与元数据内存飙升。

## 水平分库分表架构：ShardingSphere 与 Vitess 选型

当单库写入 TPS、磁盘容量或高并发热点彻底触及单机天花板时，必须实施**水平分库分表**。主流架构选型对比如下：

| 方案 | 架构形态 | 性能损耗 | 多语言支持 | 运维与弹性扩容复杂度 |
| :--- | :--- | :--- | :--- | :--- |
| **ShardingSphere-JDBC** | 应用内嵌轻量级驱动（Java） | 极低（无额外网络跳数） | 仅 Java 生态 | 分片规则变更需同步配置中心；扩容需借助数据迁移工具 |
| **ShardingSphere-Proxy** | 独立数据库代理层（MySQL 协议） | 增加 1 跳网络（约 `0.3~1ms`） | 全语言通用（Go/Python/Node/Java） | 代理层需做高可用集群，统一管控连接与路由 |
| **Vitess** | 云原生 MySQL 分片编排集群（CNCF 毕业） | 增加 VTGate 1 跳 | 全语言通用 | 原生支持在线 `Reshard` 平滑扩容与 VReplication，但架构学习曲线陡峭 |
| **TiDB / OceanBase** | 原生分布式关系型数据库 | 分布式事务多 RTT | 全语言兼容 MySQL 协议 | 免手动选分片键与扩缩容，适合新建超大规模核心业务 |

### 分片键选择与“基因法”解决多维单点路由

以电商订单表为例，业务既要按 `user_id` 查个人订单，又要按 `order_id` 查单笔详情。如果直接按 `user_id % 16` 分表，按 `order_id` 查询就会变成**全分片广播（Scatter-Gather）**，放大 16 倍负载。工程上的标准解法是**基因法（Gene Bit Embedding）**：生成 `order_id` 时将 `user_id` 的低 6 位（最多支持 64 个分片）嵌入 `order_id` 尾部，这样无论传入 `user_id` 还是 `order_id`，取低位哈希都能精准落到**唯一目标分片**。

```yaml
# ShardingSphere 分库分表核心规则示例（2 库 × 每库 8 表 = 16 分片）
rules:
  - !SHARDING
    tables:
      t_order:
        actualDataNodes: ds_${0..1}.t_order_${0..7}
        databaseStrategy:
          standard:
            shardingColumn: user_id
            shardingAlgorithmName: db-mod
        tableStrategy:
          standard:
            shardingColumn: user_id
            shardingAlgorithmName: tbl-mod
    bindingTables:
      - t_order,t_order_item          # 绑定表：确保主表与明细表落入同一分库分表，避免笛卡尔积 JOIN
    shardingAlgorithms:
      db-mod:
        type: INLINE
        props:
          algorithm-expression: ds_${(user_id % 16).intdiv(8)}
      tbl-mod:
        type: INLINE
        props:
          algorithm-expression: t_order_${user_id % 8}
```

## 分布式全局唯一主键选型对比

分库分表后不能再依赖单表 `AUTO_INCREMENT`，且主键设计必须兼顾**全局唯一、趋势递增（防止 InnoDB 聚簇索引频繁页分裂）与高可用**：

| 方案 | 长度与类型 | 趋势递增性 | 核心优缺点与适用场景 |
| :--- | :--- | :--- | :--- |
| **UUIDv4** | `CHAR(36)` / `BINARY(16)` | 完全随机 | **严禁作为 InnoDB 主键**！随机插入导致严重的 B+Tree 页分裂、索引体积暴涨与刷脏抖动 |
| **UUIDv7 / ULID** | `128-bit`（前 48 位毫秒时间戳） | 单调递增 | 天然无中心节点，但 `16 Bytes` 比 `BIGINT` 宽一倍，所有二级索引都会随之膨胀 |
| **Snowflake（雪花算法）** | `64-bit BIGINT` | 强趋势递增 | 本地内存生成 QPS 百万级、无 DB 依赖；需处理**时钟回拨**（如回拨 `<5ms` 自旋等待，超阈值报警切 WorkerID） |
| **号段模式（Leaf-Segment）** | `64-bit BIGINT` | 严格分段递增 | 应用每次向发号 DB 批量申请一段号（如 `step=5000`），配合**双 Buffer 异步预加载**，即便发号库短时不可用业务仍可持续发号 |

```sql
-- 美团 Leaf-Segment 经典号段表设计（配合应用侧双 Buffer 在消耗至 10% 时异步预取下一号段）
CREATE TABLE t_id_segment (
  biz_tag     VARCHAR(64)     NOT NULL COMMENT '业务标识，如 order_id',
  max_id      BIGINT UNSIGNED NOT NULL DEFAULT 1 COMMENT '当前已分配最大号段上限',
  step        INT UNSIGNED    NOT NULL DEFAULT 5000 COMMENT '每次批量拉取步长',
  updated_at  DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (biz_tag)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 发号服务在单事务内原子推进号段，数据库 QPS 极低（10000 TPS 业务仅需 2 QPS）
START TRANSACTION;
UPDATE t_id_segment SET max_id = max_id + step WHERE biz_tag = 'order_id';
SELECT max_id, step FROM t_id_segment WHERE biz_tag = 'order_id';
COMMIT;
```

## 跨分片查询解法与冷热数据定期归档实战

分库分表后严禁在在线库执行跨分片 `JOIN`、无分片键的后台多条件检索以及 `ORDER BY ... LIMIT 100000, 20`（中间件需从每个分片各拉取 `100020` 行到内存归并排序，瞬间打爆 JVM 内存）。生产通用解法是 **CQRS 读写分离 + 异构索引**：

1. **多维检索走 Elasticsearch / ClickHouse**：通过 Canal 订阅所有分片库的 Binlog，汇总写入 ES 支撑商家端多条件模糊搜索、运营后台导出与聚合统计，在线 MySQL 分片只承接带分片键的高并发点查与事务写入。
2. **冷热分离定期归档**：超过 `180` 天已完结的冷订单通过 `pt-archiver` 按主键小批次流式搬迁至低成本归档库或对象存储，控制在线热库体积恒定：

```bash
# 使用 pt-archiver 安全归档 180 天前已终态订单（每次提交 1000 行，自动检测主从延迟并流控）
pt-archiver \
  --source h=10.0.10.10,P=3306,u=archiver,p='ArchPass#2026',D=app_core,t=t_order \
  --dest   h=10.0.10.50,P=3306,u=archiver,p='ArchPass#2026',D=app_archive,t=t_order_archive \
  --where "status IN (3, 4) AND created_at < NOW() - INTERVAL 180 DAY" \
  --limit 1000 \
  --commit-each \
  --txn-size 1000 \
  --check-slave-lag h=10.0.10.11,u=archiver,p='ArchPass#2026' \
  --max-lag 3 \
  --sleep-coef 0.5 \
  --statistics
```

## 大表治理与分片改造避坑 Checklist

- [ ] **拒绝过早分库分表**：先评估索引优化、冷热归档与 `RANGE` 分区是否足以支撑未来 2~3 年业务增长。
- [ ] **分区表已验证裁剪**：核心高频 SQL 经 `EXPLAIN` 确认仅扫描目标分区，且具备提前预建未来分区的监控与巡检。
- [ ] **分片数留足 2 的幂次余量**：按 3~5 年容量一次性规划逻辑分表数（如 `16`/`64`/`256` 表），前期可多表同库部署，后期按库拆分免重哈希。
- [ ] **杜绝跨分片深分页与大事务**：中间件已开启无分片键全路由拦截告警，分布式事务优先通过本地消息表或 Saga 最终一致替代 2PC/XA。
- [ ] **归档后按需回收空间**：`pt-archiver` 删除历史行仅释放页内空间供复用、不缩小 `.ibd` 物理体积；如需归还磁盘，应在低峰使用 `gh-ost` 或 `OPTIMIZE TABLE` 重建表空间。
