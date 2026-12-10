## 物理流复制（Streaming Replication）核心链路

PostgreSQL 物理流复制以块级 WAL 字节流为单位，在主库（Primary）与备库（Standby）之间实现近实时字节级完全一致的数据镜像，是读写分离、异地容灾与高可用切换的底层基石：

```text
Primary（主库）                                         Standby（热备库 · Hot Standby）
[Backend 写 WAL] -> [WAL Buffers] -> [pg_wal]          [pg_wal] -> [Startup 进程连续重放 WAL]
                                        |                  ^
                                   [walsender] ===TCP===> [walreceiver]
                                 (实时流式推送 LSN)        (落盘并反馈 write/flush/apply LSN)
```

- **物理复制特性**：整个集群（Cluster）所有数据库、角色、表空间、DDL、索引完全一致；备库配置 `hot_standby = on` 后即可对外承担只读查询。
- **级联复制（Cascading Replication）**：支持 `Primary → Standby A → Standby B` 树状复制，避免十余个只读节点全部直连主库争抢主库网络带宽与 `walsender` 资源。

## 异步复制 vs 同步复制（`synchronous_commit` 5 级权衡）

PostgreSQL 通过 `synchronous_standby_names` 与 `synchronous_commit` 的组合，允许按实例、数据库甚至**单条事务粒度**灵活权衡“RPO 零丢失”与“写入延迟”：

| `synchronous_commit` 级别 | 主库返回 COMMIT 前的等待条件 | RPO 与延迟特征 | 典型适用业务 |
| :--- | :--- | :--- | :--- |
| `off` | 仅写入主库 `WAL Buffers` 即返回（异步刷盘） | 主库宕机最多丢 `3 × wal_writer_delay`（~600ms），无损一致 | 埋点日志、可重建缓存指标 |
| `local` | 仅等待主库本地 `pg_wal` 落盘，不等备库 | 主库机房全毁可能丢未同步 WAL，本地崩溃零丢失 | 普通业务非核心流水（局部覆写降低延迟） |
| `on`（默认） | 主库落盘 + 备库接收并 **fsync 落盘**（未等重放） | **RPO = 0**，备库切换可完整恢复；存在 1 次跨节点 RTT | 绝大多数金融/订单核心写入基线 |
| `remote_write` | 主库落盘 + 备库写入 **OS Page Cache**（未 fsync） | 比 `on` 延迟略低，备库仅进程崩溃不丢，备库宿主机掉电可能丢 | 对写延迟极度敏感的折中方案 |
| `remote_apply` | 主库落盘 + 备库**完成 WAL 重放可读** | **读写分离强一致**（主库刚提交，立刻查同步备库必可见），延迟最高 | 写后即读强一致金融核对事务 |

```ini
# 主库 postgresql.conf — 1 主 2 备 Quorum 同步复制推荐配置（防单备宕机卡死主库写入！）
wal_level = replica
max_wal_senders = 10
max_replication_slots = 10
wal_keep_size = 4GB                        # 兜底保留至少 4GB WAL 供短暂断连备库追赶
# 关键：ANY 1 (...) 表示 2 个备库中任意 1 个确认落盘即提交，兼顾 RPO=0 与单备故障高可用！
synchronous_standby_names = 'ANY 1 (pg_standby_1, pg_standby_2)'
synchronous_commit = on
```

> **血泪警告**：若集群只有 **1 主 1 备**却配置了 `synchronous_standby_names = 'pg_standby_1'`，一旦该唯一备库宕机或网络中断，**主库所有写事务将无限期挂起假死**！单备架构切勿开启强同步，至少 **1 主 2 备 + `ANY 1`**（或借助 Patroni 自动降级异步）才具备生产高可用条件。

## 复制槽（Replication Slot）与防磁盘撑爆红线

物理复制槽与逻辑复制槽会在主库持久化记录下游已确认消费的 `restart_lsn`，强制主库保留之后的所有 WAL 段，避免备库短暂维护后因主库回收了 WAL 而被迫重新全量 `pg_basebackup`。

但复制槽是**线上撑爆主库磁盘的头号元凶**：如果某个 CDC（如 Debezium）或备库下线忘删槽位，主库 `pg_wal` 会无限制暴涨直至磁盘 100% 导致整个数据库崩溃！PG 13+ 必须配置硬上限参数 **`max_slot_wal_keep_size`**：

```ini
# 主库 postgresql.conf — 复制槽安全兜底防线（生产强制配置！）
max_slot_wal_keep_size = 30GB              # 单槽最多允许主库额外滞留 30GB WAL；超限自动令槽失效保主库不死！
idle_replication_slot_timeout = 0          # (PG 18+ 特性；PG 15~17 靠 max_slot_wal_keep_size + 监控告警)
```

```sql
-- 1. 主库查看流复制实时延迟（写、刷盘、重放三级延迟与积压字节数）
SELECT
    application_name,
    client_addr,
    state,
    sync_state,
    pg_size_pretty(pg_wal_lsn_diff(pg_current_wal_lsn(), sent_lsn))   AS send_lag,
    pg_size_pretty(pg_wal_lsn_diff(pg_current_wal_lsn(), replay_lsn)) AS replay_lag_bytes,
    write_lag,
    flush_lag,
    replay_lag
FROM pg_stat_replication;

-- 2. 检查所有复制槽的健康状态与 WAL 积压体积（重点排查 active = false 或 wal_status = 'unreserved'/'lost'）
SELECT
    slot_name,
    slot_type,
    active,
    wal_status,
    pg_size_pretty(pg_wal_lsn_diff(pg_current_wal_lsn(), restart_lsn)) AS retained_wal,
    pg_size_pretty(safe_wal_size) AS safe_remaining
FROM pg_replication_slots
ORDER BY pg_wal_lsn_diff(pg_current_wal_lsn(), restart_lsn) DESC;
```

## 逻辑复制（Logical Replication）实战与限制

基于发布/订阅（Publication / Subscription）模型的逻辑复制，通过 `wal_level = logical` 解码 WAL 转为行级逻辑变更流，支持**跨大版本零停机升级（如 PG 14 → PG 17）、按表部分同步、多库汇聚及 CDC 接入 Kafka/ClickHouse**。PG 16+ 更原生支持**从只读备库直接创建逻辑复制槽**，彻底卸除主库解码压力！

```sql
-- 1. 发布端（Publisher，需 wal_level = logical）创建发布（支持行过滤 WHERE 与列过滤，PG 15+）
CREATE PUBLICATION pub_orders_dw
    FOR TABLE public.orders (id, tenant_id, status, total_amount, created_at)
    WHERE (status <> 'draft');

-- 2. 订阅端（Subscriber，需先手工同步建好表结构）创建订阅并自动全量初始化 + 增量追平
CREATE SUBSCRIPTION sub_orders_dw
    CONNECTION 'host=10.0.1.10 port=5432 dbname=appdb user=rep_logical password=StrongPwd sslmode=require'
    PUBLICATION pub_orders_dw
    WITH (copy_data = true, streaming = parallel); -- PG 16+ 支持大事务并行流式应用
```

> **逻辑复制四大避坑限制**：① 默认**不自动同步 DDL**（加列/建表需先在订阅端执行再改发布端）；② 默认**不同步 Sequence 序列当前值**（跨版本切换前必须手动同步序列或使用 PG 17+ 同步脚本）；③ 参与 `UPDATE`/`DELETE` 的表必须有**主键或 `REPLICA IDENTITY FULL`**，否则主库直接报错拒绝修改；④ 切主时需确保逻辑槽同步到备库（PG 17 原生新增 `sync_replication_slots = on` 自动实现物理备库故障转移槽同步！）。

## 热备查询冲突（Hot Standby Conflict）治理

当只读备库正在执行一条 5 分钟的报表查询时，主库恰好 `VACUUM` 清理了该报表仍需读取的旧元组并同步到备库，备库重放 WAL 时就会产生冲突，最终取消备库查询并报错 `canceling statement due to conflict with recovery`。权衡配置如下：

```ini
# 备库 postgresql.conf — 平衡报表稳定性与复制延迟
max_standby_streaming_delay = 60s          # 允许备库最多延迟重放 WAL 60s 等待长查询结束（-1 表示无限等，慎用）
hot_standby_feedback = on                  # 备库向主库上报当前最老事务 xmin，通知主库先别 Vacuum 对应旧版本
# 注意：开启 hot_standby_feedback 后，若备库有长事务会导致主库表膨胀！只读慢报表应独立拆库。
```

## 常见误区与巡检要点

1. **忘记配置 `max_slot_wal_keep_size` 裸跑 CDC 逻辑槽**：Debezium 或 Flink CDC 偶发异常停服一夜，极易让主库 `pg_wal` 暴涨数百 GB 直接打爆磁盘停服。务必在所有启用复制槽的集群显式设定 `max_slot_wal_keep_size`。
2. **主从复制链路使用 `trust` 或超级用户**：应创建专用最小权限复制账号（`CREATE ROLE replicator WITH REPLICATION LOGIN PASSWORD '...'`），且仅在 `pg_hba.conf` 中放行备库内网固定 IP 的 `hostssl replication` 接入。
3. **跨机房逻辑复制大表初始化未调大 `max_sync_workers_per_subscription`**：表复制初始化阶段默认仅 2 并发，百万行以上表群可临时将订阅端 `max_logical_replication_workers` 调至 `8~16` 加速全量追平。
