## Server 层与存储引擎层架构

![InnoDB 缓冲池与 Redo / Undo / Binlog 两阶段提交流程](/manual-assets/diagrams/mysql-innodb-2pc.svg)

MySQL 采用清晰的两层逻辑架构：**Server 层**负责连接管理、语法解析、查询优化、跨引擎功能（存储过程、触发器、视图以及 `Binlog` 归档日志）；**存储引擎层**负责数据的实际存储与提取，提供插件式接口。生产环境几乎统一使用 `InnoDB`（支持事务、行级锁、MVCC 与外键）。

一条 SQL 从客户端发往 MySQL 实例的完整生命周期如下：

1. **连接器（Connector）**：完成 TCP 握手、身份认证与权限加载。长连接需关注内存累积，必要时定期重连或使用 `mysql_reset_connection`。
2. **分析器（Parser）**：先做词法分析识别关键字、表名、列名，再做语法分析生成抽象语法树（AST）。
3. **优化器（Optimizer）**：基于统计信息与成本模型（Cost-Based Optimizer）决定表连接顺序和最优索引选择。
4. **执行器（Executor）**：校验表级/列级权限，调用 `InnoDB` 引擎接口逐行扫描或写入数据并返回结果集。

> 注意：MySQL 8.0 已彻底移除旧版查询缓存（Query Cache），因为任意表写入都会导致整表缓存失效，在高并发写场景下反而成为锁竞争瓶颈。

## InnoDB 内存结构与刷脏机制

InnoDB 将磁盘数据按页（默认 `16KB`）加载到内存中操作，核心内存区域包括 `Buffer Pool`、`Change Buffer`、`Adaptive Hash Index` 与 `Log Buffer`。

| 内存组件 | 核心职责 | 生产调优关注点 |
| :--- | :--- | :--- |
| `Buffer Pool` | 缓存数据页、索引页、Undo 页与锁信息 | 专用数据库宿主机通常分配物理内存的 `60%~75%`，按 `innodb_buffer_pool_instances` 切分降锁竞争 |
| `Change Buffer` | 缓存**非唯一二级索引**的写操作（INSERT/UPDATE/DELETE），避免随机读盘 | 写多读少且二级索引多时收益极高；全 SSD 环境下默认 `innodb_change_buffer_max_size=25` 即可 |
| `Log Buffer` | 暂存待写入磁盘的 `Redo Log` 缓冲 | 大事务或高并发写入可调至 `32M~64M`，配合 `innodb_flush_log_at_trx_commit=1` 保证提交即落盘 |
| `Adaptive Hash Index` | 对热点 B+Tree 页自动构建内存哈希索引 | 高并发读写混合且存在 `btr_search_latch` 争抢时，可评估关闭 `innodb_adaptive_hash_index=OFF` |

### 改进型 LRU 算法与预读保护

InnoDB 并未使用朴素 LRU，而是将 `Buffer Pool` 链表按 `innodb_old_blocks_pct`（默认 `37%`）划分为 **Young 区（热数据，占 5/8）** 和 **Old 区（冷数据，占 3/8）**：

- 新读入的数据页先插入到 `Old` 区头部，而不是直接进入 `Young` 区。
- 只有当该页在 `Old` 区停留超过 `innodb_old_blocks_time`（默认 `1000ms`）后再次被访问，才会被提升至 `Young` 区头部。
- 这一设计有效防止全表扫描（如 `mysqldump` 或大报表查询）或线性预读一次性冲垮热数据缓存，避免业务命中率断崖式下跌。

### 脏页（Dirty Page）刷新触发条件

当内存页被修改后与磁盘页不一致即成为脏页，由后台 `Page Cleaner` 线程异步刷盘。以下四种场景会触发刷脏，需重点防备后两种引起的抖动：

1. **Redo Log 写满触发 Checkpoint**：系统必须推进 `checkpoint` 腾出空间，此时会阻塞所有更新操作，表现为 RT 突发尖刺。
2. **Buffer Pool 空闲页不足**：淘汰脏页前必须先落盘；可通过 `innodb_max_dirty_pages_pct`（默认 90%）和 `innodb_max_dirty_pages_pct_lwm`（默认 10%）平滑控制脏页比例。
3. **后台周期空闲刷盘**：MySQL 认为系统空闲时按 `innodb_io_capacity` 节奏稳步刷脏。
4. **实例正常关闭**：执行 `SHUTDOWN` 时将全部脏页同步落盘，缩短下次启动恢复时间。

```sql
-- 查看当前 Buffer Pool 命中率、脏页比例及 Change Buffer 合并情况
SHOW GLOBAL STATUS WHERE Variable_name IN (
  'Innodb_buffer_pool_pages_total',
  'Innodb_buffer_pool_pages_dirty',
  'Innodb_buffer_pool_read_requests',
  'Innodb_buffer_pool_reads'
);

-- 查看核心内存与刷盘配置
SHOW VARIABLES WHERE Variable_name IN (
  'innodb_buffer_pool_size',
  'innodb_old_blocks_pct',
  'innodb_old_blocks_time',
  'innodb_io_capacity',
  'innodb_io_capacity_max'
);
```

## 三大核心日志对比

MySQL 的高可靠与事务特性依赖 `Redo Log`、`Undo Log` 与 `Binlog` 三大日志协同工作：

| 维度 | Redo Log（重做日志） | Undo Log（回滚日志） | Binlog（归档日志） |
| :--- | :--- | :--- | :--- |
| 所属层级 | `InnoDB` 引擎层 | `InnoDB` 引擎层 | `Server` 层（所有引擎通用） |
| 日志性质 | **物理逻辑日志**（记录某表空间某页的偏移修改） | **逻辑日志**（记录反操作 SQL 语义，如 INSERT 对应 DELETE） | **逻辑日志**（记录行镜像或原始语句） |
| 写入方式 | 固定大小文件组**循环写**（WAL 顺序追加） | 存储在独立 `Undo Tablespace` 回滚段中，由 Purge 线程清理 | 达到 `max_binlog_size` 自动切换新文件**追加写** |
| 核心用途 | 保证事务持久性（Durability）与宕机 `crash-safe` | 保证事务原子性（Rollback）与支撑 `MVCC` 多版本读 | 主从复制（Replication）与 PITR 时间点恢复 |

### Binlog 的三种格式选择

- **`STATEMENT`**：记录原始 SQL。日志体积小，但 `NOW()`、`UUID()`、`LIMIT` 无排序等不确定语句易导致主从数据不一致。
- **`ROW`（生产强制推荐）**：记录每一行修改前后的完整镜像。彻底避免主从不一致，也是 `MySQL 8.0` 默认格式，配合 `binlog_row_image=MINIMAL` 或 `FULL`（误删恢复及 CDC 解析需保持 `FULL`）使用。
- **`MIXED`**：折中模式，常规语句用 `STATEMENT`，遇不确定函数自动切 `ROW`，但在审计与 CDC 场景不透明，生产较少采用。

## Redo Log 与 Binlog 两阶段提交（2PC）

一条 `UPDATE` 语句执行时，必须保证引擎层的 `Redo Log` 与 Server 层的 `Binlog` 逻辑一致；否则一旦宕机，主库恢复出的数据与从库同步的数据就会出现偏差。MySQL 通过内部 XA **两阶段提交（Two-Phase Commit）**解决这一问题：

```text
1. Executor 调用 InnoDB 找到记录，加载到 Buffer Pool 并记录 Undo Log
2. InnoDB 更新内存中的行数据，将修改写入 Redo Log，并标记状态为 PREPARE
3. InnoDB 通知 Executor 执行完成，可以提交事务
4. Executor 生成该事务的 Binlog，并写入磁盘（sync_binlog=1）
5. Executor 调用 InnoDB 提交接口，将 Redo Log 状态更新为 COMMIT（提交完成）
```

### 异常宕机恢复判定规则

实例崩溃重启执行 Crash Recovery 时，扫描处于 `PREPARE` 状态的 `Redo Log` 事务（通过公共 `XID` 关联 `Binlog`）：

- **在步骤 2 与步骤 4 之间崩溃**：`Redo Log` 处于 `PREPARE`，`Binlog` 尚未写完或无对应 `XID` -> 直接**回滚**事务，主从一致。
- **在步骤 4 与步骤 5 之间崩溃**：`Redo Log` 处于 `PREPARE`，但 `Binlog` 中已存在完整 `XID` 与提交标记 -> 直接**自动提交**事务，因为从库可能已经拉走该 Binlog，提交可确保主从完全一致。

```ini
# 生产环境保证 2PC 严格落盘的“双一”核心参数（my.cnf）
[mysqld]
innodb_flush_log_at_trx_commit = 1
sync_binlog = 1
binlog_format = ROW
binlog_row_image = FULL
# MySQL 8.0.30+ 推荐使用 innodb_redo_log_capacity 替代旧的 innodb_log_file_size
innodb_redo_log_capacity = 4G
```

## 常见误区与巡检要点

1. **误把 Change Buffer 收益套用到唯一索引**：唯一索引写入前必须校验唯一性，引擎必须把对应数据页读入内存判断冲突，因此唯一索引无法享受 `Change Buffer` 延迟合并优化；在写密集的日志/流水表中，若业务层已保证唯一性，优先建普通二级索引而非唯一索引。
2. **忽视 Redo Log 容量过小**：若 `innodb_redo_log_capacity` 设置过小（如默认 `100M`），高写入吞吐下会频繁触发强制 `Checkpoint`，导致周期性写入卡顿。生产 OLTP 实例通常建议配置为 `2G~8G`。
3. **长事务拖垮 Undo 清理**：即使事务已经提交，只要系统中存在更早开启的未提交读事务，Purge 线程就无法回收历史 Undo 版本，导致 `Undo Tablespace` 膨胀和查询扫描链条变长。务必开启 `innodb_undo_log_truncate=ON` 并监控长事务。
