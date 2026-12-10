## 多进程架构与核心后台进程

![PostgreSQL 内存与 WAL/MVCC 架构图](/manual-assets/diagrams/pg-architecture-mvcc.svg)

与 MySQL 单进程多线程模型不同，PostgreSQL 采用经典的**多进程（Process-per-Connection）架构**。主守护进程 `postmaster` 启动后监听端口（默认 `5432`），每当有新客户端连接到达，便 `fork()` 一个独立的 **Backend 后端服务进程**专门服务该会话。进程级隔离带来了极高的故障稳定性（单个后端异常通常不致直接破坏共享内存结构），但也意味着空闲连接会消耗 `5~10 MB` 私有内存与进程调度上下文，因此生产高并发场景必须前置连接池（如 PgBouncer）。

PostgreSQL 实例启动时同时拉起一组分工明确的后台辅助进程：

| 后台进程 | 核心职责 | 生产调优与排障关注点 |
| :--- | :--- | :--- |
| `Checkpointer` | 周期性或 WAL 达阈值时执行 Checkpoint，将脏页批量落盘并推进恢复起点 | 监控 `checkpoints_req`（请求触发占比高说明 `max_wal_size` 偏小）；PG 17 起拆分至 `pg_stat_checkpointer` 视图 |
| `Background Writer` | 后台小批量异步刷脏，为前端请求提前准备干净缓冲页 | 若 `buffers_backend`（PG 17 为 `pg_stat_io` 中 `client backend` writes）过高，说明需调大 `bgwriter_lru_maxpages` |
| `WAL Writer` | 周期性将 `WAL Buffers` 中的日志刷入 `pg_wal` 磁盘文件 | 与 `synchronous_commit = off` 异步提交配合控制最大丢失窗口（默认 `wal_writer_delay = 200ms`） |
| `Autovacuum Launcher/Worker` | 调度并并发清理死元组（Dead Tuples）、冻结老旧 XID 并更新统计信息 | 默认最多 `autovacuum_max_workers = 3`，大实例建议提升至 `5~8` 并降低单表触发阈值 |
| `Archiver` | 按 `archive_command` 或 `archive_library`（PG 15+）将写满的 WAL 段归档至异地/对象存储 | 若归档脚本失败，已写满的 WAL 无法回收，极易在数小时内撑爆 `pg_wal` 所在磁盘 |
| `WAL Sender / Receiver` | 主库发送 WAL 流、备库接收并落盘重放，支撑物理流复制与逻辑复制 | 结合 `pg_stat_replication` 监控 `write/flush/replay_lag` 延迟 |
| `Stats Collector`（PG 15+ 共享内存化） | PostgreSQL 15 起彻底移除独立统计收集进程，改为共享内存累计 | 消除了旧版高并发下 `pgstat.stat` 临时文件刷盘导致的磁盘 IO 尖峰 |

> 提示：一条 SQL 在 Backend 进程内依次经过 **Parser（语法解析）→ Analyzer/Rewriter（语义分析与视图/规则重写）→ Planner/Optimizer（基于代价模型 CBO 生成物理计划）→ Executor（火山模型迭代执行）**。

## 内存模型：双重缓存与局部工作内存

PostgreSQL 内存分为**共享内存（Shared Memory，所有进程共享）**与**本地私有内存（Local Memory，各 Backend 独立分配）**两大域。由于 PostgreSQL 强依赖操作系统 **OS Page Cache**，采用“Shared Buffers + OS Page Cache”双重缓存策略，切忌像 MySQL InnoDB 那样将 75% 内存全部分配给 `shared_buffers`。

| 内存参数 | 作用域 | 推荐基线 | 核心机制与避坑 |
| :--- | :--- | :--- | :--- |
| `shared_buffers` | 共享内存 | 物理内存的 `25%`（大内存机上限常见 `32~64GB`） | 默认页大小 `8KB`，采用改进型 **Clock Sweep（时钟扫描）**算法淘汰冷页；过大反而增加 Checkpoint 扫描与双缓存冗余开销 |
| `wal_buffers` | 共享内存 | `-1`（自动为 `shared_buffers` 的 3%，上限 `16MB`）或显式 `16MB~64MB` | 暂存待落盘的 WAL 记录；高并发大事务写入设为 `64MB` 可降低 `WALWriteLock` 竞争 |
| `work_mem` | 单操作私有内存 | 默认 `4MB`，OLTP 生产建议 `16MB~64MB` | 供**每个排序（Sort）或哈希节点（Hash Join/Agg）**单独使用！一条含 5 个哈希连接的 SQL 若有 200 并发，理论峰值可达 `5 × 200 × work_mem`，极易触发 Linux OOM Killer |
| `maintenance_work_mem` | 维护操作私有 | `512MB~2GB` | 供 `VACUUM`、`CREATE INDEX`、`ALTER TABLE ADD FOREIGN KEY` 使用；注意 `autovacuum_work_mem` 可单独覆盖 |
| `effective_cache_size` | 优化器估算参数 | 物理内存的 `65%~75%` | **不实际分配内存**，仅告知 Planner“Shared Buffers + OS Page Cache 总计可用多少缓存”，影响索引扫描与全表扫描的代价选择 |
| `temp_buffers` | 会话临时表私有 | `8MB~32MB` | 仅在使用 `CREATE TEMP TABLE` 的会话内按需分配 |

### 8KB 数据页与 Ring Buffer 保护机制

PostgreSQL 堆表（Heap）与索引均按固定 `8KB`（`BLCKSZ`）分页组织。为了防止 `VACUUM`、大表顺序扫描（Sequential Scan，超过 `shared_buffers` 的 1/4）或批量 `COPY IN` 将热数据全部挤出 `shared_buffers`，PostgreSQL 自动为这类操作启用极小的**环形缓冲区（Ring Buffer）**：顺序扫描仅复用 `256KB` 缓冲页、`VACUUM` 复用 `256KB`（PG 16+ 可通过 `vacuum_buffer_usage_limit` 调优至 `2MB~16MB` 加速清理）、批量写入复用 `16MB`。

## WAL 预写日志与全页写（FPW）

**Write-Ahead Logging（WAL）** 位于 `$PGDATA/pg_wal` 目录（默认每段 `16MB`），是 PostgreSQL 实现 ACID 持久性、崩溃恢复（Crash Recovery）、物理流复制和 PITR 时间点恢复的唯一底层日志基石——PostgreSQL **没有独立的 Binlog，也无需双日志 2PC**。

```text
事务修改流程（WAL 先行原则）：
1. Backend 定位目标 8KB 数据页，将其读入 Shared Buffers（未命中则从 OS Page Cache/磁盘加载）
2. 在内存中就地写入新元组版本（MVCC）并标记该缓冲页为 Dirty，同时生成 WAL 记录写入 WAL Buffers
3. 事务 COMMIT 时：调用 fsync 将该事务及之前所有 WAL 记录强制落盘至 pg_wal（顺序 I/O）
4. 立即向客户端返回 COMMIT 成功；脏数据页留在内存中，由 BGWriter / Checkpointer 异步刷盘
```

### 全页写（Full Page Writes, FPW）防半页撕裂

操作系统页大小通常为 `4KB`，而 PostgreSQL 数据页为 `8KB`。若数据页正在刷盘写完前 `4KB` 时宿主机突然掉电，磁盘上就会残留“前半新、后半旧”的**撕裂页（Torn Page）**，此时仅凭增量逻辑修改记录无法还原一致状态。

因此 PostgreSQL 默认开启 `full_page_writes = on`：**在每次 Checkpoint 之后，任意数据页第一次被修改时，WAL 中会记录该 `8KB` 数据页的完整镜像**；该页在本周期后续修改则只记录增量变更。开启 `wal_compression = zstd`（PG 15+ 原生支持，或 `lz4`）可将 FPW 带来的 WAL 体积膨胀压缩 `50%~70%`，大幅降低主从复制带宽与磁盘写入压力。

## Checkpoint 刷脏机制与抖动平滑

**Checkpoint** 的核心任务是把当前 `Shared Buffers` 中所有脏页全部刷入磁盘数据文件，并在 `pg_control` 中记录最新的 **REDO Point**（下次崩溃恢复只需从此位置向后重放 WAL，之前的旧 WAL 段即可循环复用或归档删除）。

触发 Checkpoint 的条件包括：距上次超过 `checkpoint_timeout`（默认 `5min`）、新增 WAL 接近 `max_wal_size`（默认 `1GB`）、或手动执行 `CHECKPOINT` / 正常关闭实例。若短时间内瞬时刷出海量脏页，会造成磁盘队列打满、业务 RT 尖刺。生产必须通过以下参数平滑 I/O：

```ini
# postgresql.conf — WAL 与 Checkpoint 平滑刷脏生产基线（16C/64G NVMe）
wal_level = replica                   # 支撑物理复制与 PITR；需逻辑复制/CDC 时设为 logical
wal_compression = zstd                # PG 15+ 强烈推荐，显著降低 FPW 带来的 WAL 写放大
max_wal_size = 16GB                   # 扩大 Checkpoint 间隔，减少重复全页写（FPW）
min_wal_size = 4GB                    # 保留可循环复用的 WAL 段，避免频繁创建/删除文件
checkpoint_timeout = 15min            # 延长超时周期至 15~30min（权衡崩溃恢复时长）
checkpoint_completion_target = 0.9    # PG 14+ 默认 0.9，将刷脏均匀分散至 90% 的周期内
checkpoint_warning = 60s              # 若 WAL 驱动的 Checkpoint 间隔小于 60s 则写告警日志
bgwriter_delay = 200ms
bgwriter_lru_maxpages = 400           # 提升后台写进程单轮最大刷脏页数，分担 Checkpointer 压力
bgwriter_lru_multiplier = 4.0
```

```sql
-- 1. 排查 Checkpoint 触发分布与 WAL 写入健康度（PG 17 使用 pg_stat_checkpointer）
-- PG 15 / 16 视图：
SELECT
    checkpoints_timed,
    checkpoints_req,
    round(100.0 * checkpoints_req / NULLIF(checkpoints_timed + checkpoints_req, 0), 2) AS req_pct,
    round(checkpoint_write_time / 1000.0, 1) AS write_sec,
    round(checkpoint_sync_time / 1000.0, 1) AS sync_sec,
    buffers_checkpoint,
    buffers_clean,
    buffers_backend
FROM pg_stat_bgwriter;

-- PG 17 专用视图（Checkpointer 统计已从 pg_stat_bgwriter 拆出）：
SELECT num_timed, num_requested, write_time, sync_time, buffers_written
FROM pg_stat_checkpointer;

-- 2. 查看全局 Shared Buffers 命中率与实时 WAL 生成位置
SELECT
    datname,
    round(100.0 * blks_hit / NULLIF(blks_hit + blks_read, 0), 2) AS cache_hit_ratio_pct
FROM pg_stat_database
WHERE datname NOT LIKE 'template%'
ORDER BY cache_hit_ratio_pct ASC;

SELECT pg_current_wal_lsn(), pg_walfile_name(pg_current_wal_lsn());
```

## 常见误区与巡检要点

1. **盲目调大 `shared_buffers` 至内存 75%**：PostgreSQL 同时使用 OS Page Cache，给 `shared_buffers` 分配过高反而挤压操作系统文件缓存并加重每次 Checkpoint 扫描缓冲池的开销，甚至引起严重双写与 Swap；常规遵循 **25% 物理内存**基线，再通过 `pg_buffercache` 观测热点命中率微调。
2. **忽视 `max_wal_size` 过小引发 FPW 写放大**：默认 `1GB` 在写入繁忙的业务库每 1~2 分钟就强制触发一次 Checkpoint（`checkpoints_req` 占比 > 20%），导致刚写完的页又立刻产生新的 8KB 全页写，形成“WAL 越多 → Checkpoint 越频 → FPW 越多”的恶性正反馈。将 `max_wal_size` 调至 `16GB~32GB` 通常能立竿见影降低 40% 以上磁盘写入。
3. **生产误关 `full_page_writes` 或 `fsync`**：仅当底层文件存储系统具备硬件原子写入保护（如 ZFS `recordsize=8k` 配合电池备份缓存）时才可评估关闭 FPW；绝大多数云盘（EBS/ESSD）与 ext4/XFS 环境下关闭 `full_page_writes` 或 `fsync` 都会在意外宕机后直接导致数据库损坏无法启动。
