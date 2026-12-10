## 核心系统监控视图全景（PG 15 / 16 / 17）

PostgreSQL 将引擎内部几乎所有运行状态暴露为标准 SQL 系统视图，无需依赖外挂日志即可做毫秒级实时透视。随着版本演进，PG 16 引入了统一的 I/O 统计视图 `pg_stat_io`，PG 17 将 Checkpoint 指标独立拆分至 `pg_stat_checkpointer`，监控脚本需注意版本适配：

| 系统视图 | 观测维度 | 核心关键指标字段 |
| :--- | :--- | :--- |
| `pg_stat_activity` | 实时连接与活跃会话 | `state`、`wait_event_type`、`wait_event`、`xact_start`、`query_start`、`backend_xmin` |
| `pg_stat_database` | 库级吞吐、缓存与异常 | `xact_commit`、`xact_rollback`、`blks_hit`/`blks_read`、`temp_bytes`、`deadlocks`、`conflicts`、`checksum_failures` |
| `pg_stat_user_tables` | 表级扫描、写入与清理 | `seq_scan`/`idx_scan`、`n_tup_ins/upd/del/hot_upd`、`n_dead_tup`、`last_autovacuum` |
| `pg_stat_io`（PG 16+） | 细粒度后台/客户端 I/O | 按 `backend_type`、`object`、`context` 拆分 `reads`、`writes`、`extends`、`evictions`、`fsyncs` |
| `pg_stat_bgwriter` / `pg_stat_checkpointer` | 刷脏与 Checkpoint 健康 | `checkpoints_timed`/`req`（PG 17 为 `num_timed`/`num_requested`）、`write_time`、`sync_time`、`buffers_clean` |
| `pg_stat_wal` | WAL 生成吞吐与满载 | `wal_records`、`wal_fpi`（全页写数）、`wal_bytes`、`wal_buffers_full` |
| `pg_stat_replication` / `pg_replication_slots` | 复制延迟与槽位积压 | `write/flush/replay_lag`、`pg_wal_lsn_diff`、`active`、`wal_status`、`safe_wal_size` |
| `pg_stat_archiver` | WAL 归档成败与积压 | `archived_count`、`failed_count`、`last_failed_wal`、`last_failed_time` |

## 生产值班一键巡检 SQL 工具箱

DBA 接手告警或日常巡检时，最先运行的 4 条只读诊断 SQL 即可在 30 秒内定位 90% 的瓶颈方向：

```sql
-- 1. 连接状态与等待事件全景（一眼看出是锁冲突、IO 瓶颈还是空闲事务泛滥）
SELECT
    state,
    wait_event_type,
    wait_event,
    count(*) AS conn_cnt,
    max(now() - xact_start) AS max_xact_age,
    max(now() - query_start) AS max_query_age
FROM pg_stat_activity
WHERE backend_type = 'client backend'
GROUP BY 1, 2, 3
ORDER BY conn_cnt DESC;

-- 2. 数据库级核心健康快照（缓存命中率、回滚率、死锁、临时文件与连接占比）
SELECT
    d.datname,
    d.numbackends AS conns,
    round(100.0 * d.blks_hit / NULLIF(d.blks_hit + d.blks_read, 0), 2) AS hit_pct,
    round(100.0 * d.xact_rollback / NULLIF(d.xact_commit + d.xact_rollback, 0), 2) AS rollback_pct,
    d.deadlocks,
    pg_size_pretty(d.temp_bytes) AS temp_bytes,
    age(db.datfrozenxid) AS xid_age
FROM pg_stat_database d
JOIN pg_database db ON db.oid = d.datid
WHERE d.datname NOT LIKE 'template%'
ORDER BY d.numbackends DESC;

-- 3. WAL 归档健康检查与当前 pg_wal 目录积压评估
SELECT
    archived_count,
    failed_count,
    last_archived_wal,
    last_archived_time,
    last_failed_wal,
    last_failed_time,
    (SELECT count(*) FROM pg_ls_waldir()) AS current_wal_files,
    pg_size_pretty((SELECT sum(size) FROM pg_ls_waldir())) AS current_wal_size
FROM pg_stat_archiver;

-- 4. 排查正在拉低全局 xmin 水位（阻碍 Vacuum 回收）的 Top 5 长事务/复制槽
SELECT 'session' AS source, pid::text AS id, usename, state,
       now() - xact_start AS age, age(backend_xmin) AS xmin_age, left(query, 80) AS detail
FROM pg_stat_activity
WHERE backend_xmin IS NOT NULL
UNION ALL
SELECT 'slot', slot_name, slot_type, CASE WHEN active THEN 'active' ELSE 'INACTIVE' END,
       NULL, GREATEST(age(xmin), age(catalog_xmin)), database
FROM pg_replication_slots
WHERE xmin IS NOT NULL OR catalog_xmin IS NOT NULL
ORDER BY xmin_age DESC NULLS LAST
LIMIT 10;
```

## `postgres_exporter` 最小权限部署与采集配置

生产推荐使用 `prometheus-community/postgres_exporter`，遵循**最小权限原则**创建专用监控账号，通过 PostgreSQL 内置只读角色 `pg_monitor`（PG 10+ 原生提供）授权，严禁使用 `postgres` 超级用户：

```sql
-- 创建最小权限监控账号（无需超级用户即可读取全部 pg_stat_* 与目录大小视图）
CREATE ROLE pg_exporter WITH LOGIN PASSWORD 'StrongMonitorPwd!2026' CONNECTION LIMIT 5;
GRANT pg_monitor TO pg_exporter;
-- 如需采集自定义业务表或 pg_stat_statements，确认 pg_monitor 已包含 pg_read_all_stats
```

```yaml
# postgres_exporter 环境变量与自定义 queries.yaml 关键扩展采集示例
# 启动环境变量：
# DATA_SOURCE_URI="127.0.0.1:5432/postgres?sslmode=require"
# DATA_SOURCE_USER="pg_exporter"
# PG_EXPORTER_AUTO_DISCOVER_DATABASES="true"
# PG_EXPORTER_EXTEND_QUERY_PATH="/etc/postgres_exporter/queries.yaml"

pg_wraparound:
  query: |
    SELECT datname,
           age(datfrozenxid) AS xid_age,
           mxid_age(datminmxid) AS mxid_age
    FROM pg_database
    WHERE datallowconn
  metrics:
    - datname: { usage: "LABEL", description: "Database name" }
    - xid_age: { usage: "GAUGE", description: "Transaction ID age approaching 2.1B wraparound" }
    - mxid_age: { usage: "GAUGE", description: "MultiXact ID age" }

pg_wal_backlog:
  query: |
    SELECT count(*) AS wal_file_count,
           coalesce(sum(size), 0) AS wal_total_bytes
    FROM pg_ls_waldir()
  metrics:
    - wal_file_count: { usage: "GAUGE", description: "WAL files in pg_wal" }
    - wal_total_bytes: { usage: "GAUGE", description: "Total bytes in pg_wal" }
```

## 生产级 Prometheus 分级告警阈值基线

| 监控指标 | Warning（P2 警告） | Critical（P1 紧急致电） | 核心排障方向 |
| :--- | :--- | :--- | :--- |
| 实例存活 `pg_up` | — | `== 0` 持续 `30s` | 检查 OOM Killer、磁盘满、Patroni 切主事件 |
| 连接池使用率 `numbackends / max_connections` | `> 75%` 持续 `2m` | `> 90%` 持续 `1m` | 查连接泄漏、慢查阻塞或 PgBouncer 池上限 |
| 活跃慢查询 / `idle in transaction` | 持续 `> 60s`（超过 3 条） | 持续 `> 300s` 或锁等待 `> 30s` | `pg_blocking_pids()` 定位锁链并终止阻塞源 |
| 事务 ID 回卷年龄 `xid_age` | `> 500,000,000`（5 亿，23%） | `> 1,000,000,000`（10 亿，46%） | 排查被阻塞的 Autovacuum、孤立复制槽或手动 `VACUUM FREEZE` |
| 流复制延迟 `replay_lag` / 字节差 | `> 10s` 或 `> 256MB` | `> 60s` 或 `> 2GB` | 备库 IO 瓶颈、备库长查询冲突或网络带宽打满 |
| 失效复制槽状态 `slot active == 0` | 断开 `> 10m` | 断开 `> 30m` 或保留 WAL `> 10GB` | 立即核查下游 CDC/备库，必要时 `pg_drop_replication_slot` 防撑爆磁盘 |
| WAL 归档失败 `increase(failed_count[5m])` | `> 0` | 持续失败 `> 15m` | 查 `pgBackRest` 凭证、对象存储连通性与本地 `pg_wal` 余量 |
| 表死元组比例 / 缓存命中率 | 命中率 `< 97%` 或大表死元组 `> 20%` | 命中率 `< 92%` 或磁盘使用率 `> 85%` | 评估表膨胀（`pg_repack`）、慢查全表扫描与扩容 |
| 数据库回滚率 `xact_rollback` | `> 5%` 持续 `5m` | `> 15%` 持续 `2m` | 应用死锁/约束冲突暴增、序列化失败未限流或发版 Bug |

```yaml
# Prometheus Alertmanager 核心告警规则片段（postgresql-alerts.yml）
groups:
  - name: postgresql-critical
    rules:
      - alert: PostgreSQLXIDWraparoundRisk
        expr: pg_wraparound_xid_age > 1000000000
        for: 5m
        labels: { severity: critical }
        annotations:
          summary: "PG {{ $labels.instance }} 库 {{ $labels.datname }} XID 年龄突破 10 亿"
          description: "当前 age={{ $value }}，请立即检查 Autovacuum 阻塞源并执行定向 VACUUM FREEZE。"

      - alert: PostgreSQLInactiveReplicationSlot
        expr: pg_replication_slots_active == 0
        for: 15m
        labels: { severity: critical }
        annotations:
          summary: "PG {{ $labels.instance }} 复制槽 {{ $labels.slot_name }} 已断开超 15 分钟"
          description: "未消费的 WAL 正在持续堆积，面临 pg_wal 磁盘写满停服风险！"
```

## 常见误区与巡检要点

1. **盲信 `blks_hit` 缓存命中率 99% 就以为无性能问题**：`blks_hit` 仅统计 `Shared Buffers` 命中情况，全表扫描如果反复扫内存里的热表同样呈现 `99.9%` 命中率，却把 CPU 跑满 100%！必须将缓存命中率与 **`pg_stat_statements` 总耗时、CPU 负载及 `wait_event`** 联合判读。
2. **漏监控 `pg_stat_database.checksum_failures`**：生产初始化集群务必在 `initdb` 时开启 `--data-checksums`（PG 17+ 仍建议显式开启）并在监控中对 `checksum_failures > 0` 设 P1 立即告警，它能在底层存储静默比特翻转扩散前第一时间预警硬件损坏。
3. **未设置 `postgres_exporter` 抓取超时与连接限制**：当数据库已发生严重卡顿或锁满时，若监控抓取无 `statement_timeout` 限制，采集 SQL 自身可能堆积并加速耗尽连接。务必在监控账号级别固化：`ALTER ROLE pg_exporter SET statement_timeout = '5s';`。
