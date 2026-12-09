## 生产环境建表硬性规范

良好的表结构设计决定了 MySQL 未来三年的运维成本。以下为经过大厂验证的 OLTP 建表基线：

1. **强制单调自增代理主键**：统一使用 `BIGINT UNSIGNED NOT NULL AUTO_INCREMENT`（切忌用 `INT` 面临 21 亿溢出风险，更严禁拿无序 `UUID` 字符串当主键——随机插入会导致 B+Tree 频繁**页分裂**、聚簇索引碎片暴涨且二级索引体积急剧膨胀）。
2. **统一字符集与排序规则**：库、表、连接一律采用 `CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`（MySQL 8.0 默认且完整支持 4 字节 Emoji，较旧版 `utf8mb4_general_ci` 排序性能更优且无跨表 JOIN 隐式转码风险）。
3. **所有字段显式 `NOT NULL` 并设合理 `DEFAULT`**：`NULL` 值在 InnoDB 页中需要额外的 NULL 标志位图，`COUNT(col)` 会忽略 `NULL`，且 `NULL` 参与比较和唯一索引语义极易埋坑（例如唯一索引允许插入多个 `NULL`）。
4. **精确类型与大字段垂直拆分**：金额用 `BIGINT`（存“分”）或 `DECIMAL(18, 2)`，严禁 `FLOAT`/`DOUBLE`；状态枚举用 `TINYINT UNSIGNED`；时间优先 `DATETIME(3)` 或 `TIMESTAMP`（注意 2038 年上限）；`TEXT`/`BLOB`/`JSON` 等超长字段拆至独立扩展表，避免撑大主表行宽、减少单页行数、拉低 `Buffer Pool` 命中率。
5. **严禁使用外键与触发器**：高并发下外键会产生额外的隐式共享锁与死锁，且阻碍后续分库分表；引用完整性交由应用层事务保证。

```sql
CREATE TABLE `orders` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '主键ID',
  `order_no` VARCHAR(32) NOT NULL DEFAULT '' COMMENT '业务订单号',
  `user_id` BIGINT UNSIGNED NOT NULL DEFAULT 0 COMMENT '买家ID',
  `status` TINYINT UNSIGNED NOT NULL DEFAULT 0 COMMENT '订单状态: 0待支付 1已支付 2已发货 9取消',
  `amount_cents` BIGINT NOT NULL DEFAULT 0 COMMENT '订单总金额（分）',
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_order_no` (`order_no`),
  KEY `idx_user_created` (`user_id`, `created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='核心订单表';
```

## MySQL 8.0 Online DDL 算法对比与 MDL 锁雪崩风险

执行 `ALTER TABLE` 时，MySQL 8.0 支持三种底层算法（强烈建议在语句中显式指定 `ALGORITHM` 与 `LOCK`，避免预期之外的全表拷贝）：

| 算法 | 底层机制 | 是否阻塞读写 DML | 典型支持操作（MySQL 8.0.29+） |
| :--- | :--- | :--- | :--- |
| `INSTANT` | 仅修改数据字典元数据，**毫秒级完成**，不碰数据文件 | 仅起止瞬间取极短 MDL 写锁 | 新增列（8.0.29+ 支持任意位置加列/删列）、改列默认值、重命名表 |
| `INPLACE` | 在引擎内部重建表或二级索引，期间增量变更记录到 `Row Log` 最后合并 | 支持 `LOCK=NONE` 允许并发 DML，但首尾仍需拿 MDL 写锁 | 增删二级索引、修改列顺序、扩长 `VARCHAR`（同长度字节区间内） |
| `COPY` | 新建临时表逐行拷贝数据并重命名 | **阻塞所有写入（`LOCK=SHARED`）**，大表线上严禁直接执行 | 修改字段数据类型（如 `INT` -> `BIGINT`）、修改主键、改字符集 |

### MDL（元数据锁）阻塞雪崩机制

哪怕是一条只需 5 毫秒的 `ALGORITHM=INSTANT` 加列语句，在繁忙主库上也可能**把整个业务拖垮**！原因在于 **MDL 锁队列机制**：

```text
T1：一个慢查询或未提交长事务（会话 A）持有表 orders 的 MDL 读锁（未释放）
T2：DBA 执行 ALTER TABLE orders ADD COLUMN ...（会话 B），申请 MDL 写锁 -> 被 A 阻塞进入等待队列
T3：后续所有新到达的普通 SELECT / UPDATE（会话 C, D, E...），因写锁优先级排在后面 -> 全部被 B 阻塞！
T4：几秒内应用连接池迅速被打满，全站服务雪崩！
```

**防雪崩工程规范**：
- 原生 DDL 必须在**低峰期执行**，且显式设置极短锁超时：`SET SESSION lock_wait_timeout = 3;`——若 3 秒内拿不到 MDL 锁自动放弃并报错，绝不长时间排队堵死业务。
- 变更前务必检查 `information_schema.innodb_trx` 确认目标表无活跃长事务。

## 大表无锁变更工具实战：`gh-ost` 与 `pt-online-schema-change`

对于千万行以上（或超过 `10GB`）的核心表执行需要重建表的 DDL，直接使用原生 `ALTER TABLE` 会引发严重磁盘 I/O 冲高、主从剧烈延迟与 MDL 风险。生产统一使用 **无锁在线变更工具**：

- **`pt-online-schema-change`（Percona）**：在原表上创建 `INSERT/UPDATE/DELETE` **触发器**捕获增量，同时分批拷贝历史数据到影子表，最后原子 `RENAME TABLE`。优点是生态成熟、不依赖 Binlog 格式；缺点是触发器会在高写入主库带来额外行锁争抢，且无法动态限速暂停。
- **`gh-ost`（GitHub，推荐首选）**：**无触发器**！伪装成一台从库直接订阅主库（或从库）的 `ROW` 格式 `Binlog` 回放增量变更，同时小批量拷贝全量到 `_表名_gho` 影子表。支持实时动态限流、暂停/恢复、根据主从延迟与 `Threads_running` 自动退避，以及通过 Unix Socket 在线交互控制切表时机。

```bash
# 1. gh-ost 无锁在线变更生产标准命令（务必先跑 --noop 演练，确认无误再换 --execute）
gh-ost \
  --user="ddl_admin" \
  --password="DdlStrong#2026" \
  --host="10.0.10.11" \
  --port=3306 \
  --database="app_core" \
  --table="orders" \
  --alter="ADD COLUMN channel_code VARCHAR(32) NOT NULL DEFAULT '' AFTER status, ADD INDEX idx_channel(channel_code)" \
  --chunk-size=1000 \
  --max-load="Threads_running=25" \
  --critical-load="Threads_running=80" \
  --max-lag-millis=1500 \
  --replication-lag-query="SELECT 0" \
  --cut-over=atomic \
  --cut-over-lock-timeout-seconds=3 \
  --panic-flag-file=/tmp/ghost.panic.flag \
  --serve-socket-file=/tmp/gh-ost.app_core.orders.sock \
  --initially-drop-old-table \
  --execute

# 运行中可随时通过 socket 动态调慢速率或人工把控切表：
echo "chunk-size=500" | nc -U /tmp/gh-ost.app_core.orders.sock

# 2. pt-online-schema-change 备选实战命令（适用于无 ROW Binlog 场景）
pt-online-schema-change \
  --user=ddl_admin --password='DdlStrong#2026' \
  --host=10.0.10.11,D=app_core,t=orders \
  --alter="ADD INDEX idx_status_created (status, created_at)" \
  --chunk-size=1000 \
  --max-load="Threads_running=25" \
  --critical-load="Threads_running=80" \
  --max-lag=2 \
  --recursion-method=processlist \
  --execute
```

## 冷热数据归档与分区 / 分库分表决策边界

切忌过早引入复杂的分布式分库分表架构（跨分片 JOIN、分布式事务与二级索引失效会大幅抬高研发运维成本）。按数据体量循序渐进演进：

1. **优先索引与冷热归档（单表 1000 万 ~ 5000 万行，体积 < 50GB）**：绝大多数订单、日志、流水表访问高度集中在近 3~6 个月。使用 `pt-archiver` 按天在低峰期将历史冷数据异步迁移至归档库或对象存储/ClickHouse，保持在线主表常年瘦身。
2. **合理使用 `RANGE` 分区表（按月/按天时间切分）**：适合强时间维度的监控流水/日志表。核心价值并非提升查询速度，而是历史数据到期清理时可以直接 **`ALTER TABLE logs DROP PARTITION p202601;`** 实现毫秒级无锁回收磁盘空间（避免 `DELETE` 产生海量 Undo/Binlog 和空间空洞）。注意分区键必须包含在所有主键与唯一索引中。
3. **分库分表触发红线**：只有当单库写入 QPS 突破单机物理极限、单表在线热数据突破 **5000 万~1 亿行且单表体积 > 50~100GB**（三层 B+Tree 开始退化为四层导致随机 I/O 显著上升）且归档无法解决时，才考虑按核心维度（如 `tenant_id` / `user_id`）水平拆分，或直接评估迁移至 TiDB / OceanBase 等原生分布式数据库。

## 生产 DDL 变更发布评审 Checklist

每次大表结构变更上线前，DBA 与研发必须联合确认以下五项基线：

1. **预演验证**：是否在测试/预发环境完整跑通 `ALTER TABLE` 或 `gh-ost --noop`，并核对生成的最终表结构（`SHOW CREATE TABLE`）与预期一致。
2. **磁盘余量核查**：使用 `gh-ost` / `pt-osc` 或 `COPY` 算法重建表时，目标宿主机数据盘剩余空间必须大于 **待变更表体积的 `2.5` 倍**（需同时容纳原表、影子表与增量 Binlog）。
3. **长事务与备份窗口避让**：确认变更时段避开了凌晨全量物理备份与离线 ETL 大查询，提前扫描 `innodb_trx` 确保目标表无未提交长事务。
4. **主从延迟熔断**：开启 `--max-lag-millis` 与 `--critical-load` 阈值，一旦线上核心业务 RT 抖动或从库延迟超标自动暂停拷贝。
5. **回滚预案留存**：`gh-ost` 切表后保留旧表 `_表名_del` 观察数小时确认无业务报错再清理，严禁使用 `--ok-to-drop-table` 切表瞬间直接删除原表。

