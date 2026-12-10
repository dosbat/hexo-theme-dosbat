## SOP 1：事务 ID（XID）逼近回卷与拒绝写入紧急处置

**故障现象**：告警提示 `age(datfrozenxid) > 10 亿`（严重时 > 18 亿），或日志报 `WARNING: database "appdb" must be vacuumed within ... transactions`，最极端情况实例已抛出 `ERROR: database is not accepting commands to avoid wraparound data loss` 彻底停写。

### 止血与处置步骤

1. **第一步（未停写前最关键）：先扫清阻塞 Freeze 的三大障碍**——只要存在长事务、孤立复制槽或未决 2PC 事务，直接跑 `VACUUM FREEZE` 也无法推进 `relfrozenxid`！

```sql
-- 1. 揪出拉低全局 xmin 的元凶（长事务 / 备库反馈槽 / 遗留 2PC）
SELECT pid, usename, state, now() - xact_start AS age, age(backend_xmin) AS xmin_age, left(query, 60)
FROM pg_stat_activity WHERE backend_xmin IS NOT NULL ORDER BY age(backend_xmin) DESC LIMIT 5;

SELECT slot_name, slot_type, active, GREATEST(age(xmin), age(catalog_xmin)) AS slot_xmin_age
FROM pg_replication_slots WHERE xmin IS NOT NULL OR catalog_xmin IS NOT NULL;

SELECT gid, prepared, owner, database FROM pg_prepared_xacts;

-- 2. 确认后清理阻塞源（先联系业务评估，紧急保命直接终止）
SELECT pg_terminate_backend(<blocker_pid>);
SELECT pg_drop_replication_slot('<dead_slot_name>');
-- ROLLBACK PREPARED '<stale_gid>';
```

2. **第二步：对最老的表（含 TOAST 表）无停机加速执行 `VACUUM (FREEZE, VERBOSE)`**：

```sql
-- 找出 age(relfrozenxid) 最大的表，临时在会话内关闭限速全速冻结
SET vacuum_cost_delay = 0;
SET maintenance_work_mem = '4GB';
-- PG 14+ 若索引极大且极度危急，可加 INDEX_CLEANUP FALSE 跳过索引清理先保命！
VACUUM (FREEZE, VERBOSE, INDEX_CLEANUP FALSE) public.huge_old_table;
```

3. **第三步（若已触发硬拒绝写入）**：立即停服（先暂停 Patroni `patronictl pause` 防误切换），切换至操作系统 `postgres` 用户进入**单用户模式（Single-User Mode）**执行全库冻结，完成后重启恢复：

```bash
systemctl stop postgresql@16-main
sudo -u postgres /usr/lib/postgresql/16/bin/postgres --single -D /var/lib/postgresql/16/data appdb
# 在 backend> 交互提示符下输入：
# VACUUM FREEZE;
# 完成后按 Ctrl+D 退出，重新拉起实例并立刻核查 age(datfrozenxid)
```

## SOP 2：WAL 堆积撑爆 `pg_wal` 磁盘应急恢复

**故障现象**：监控告警 `$PGDATA/pg_wal` 所在分区使用率逼近 `95%~100%`，或数据库直接 PANIC 退出报 `No space left on device`。

> **绝对红线：严禁手工 `rm -rf pg_wal/*` 删除任何 WAL 文件！** 删错任意活跃 WAL 会直接导致实例无法崩溃恢复甚至永久丢数损坏！

### 根因排查与安全止血顺序

```sql
-- 1. 同步排查三大 WAL 滞留元凶：失效复制槽、归档失败、超大 max_wal_size/wal_keep_size
SELECT slot_name, active, wal_status, pg_size_pretty(pg_wal_lsn_diff(pg_current_wal_lsn(), restart_lsn)) AS retained
FROM pg_replication_slots;

SELECT failed_count, last_failed_wal, last_failed_time FROM pg_stat_archiver;
SHOW wal_keep_size;
```

- **场景 A（失效复制槽滞留）**：立即 `SELECT pg_drop_replication_slot('dead_cdc_slot');` 并执行 `CHECKPOINT;`，PostgreSQL 会在数秒内自动安全回收数百 GB 旧 WAL。
- **场景 B（`archive_command` 持续失败，如 S3/备份机满）**：检查 `$PGDATA/pg_wal/archive_status/*.ready` 文件数；临时修通归档目标，极端危急时可先挂载扩容磁盘或临时将 `archive_command = '/bin/true'` + `pg_reload_conf()` 放行回收（**事后必须立即重做一次全量基础备份！**）。
- **场景 C（磁盘已 100% 实例宕机起不来）**：严禁删 WAL！应先清理 `/var/log` 或无关文件腾出 `2~5GB` 缓冲空间（或在线云盘热扩容挂载空间），启动实例后再按场景 A/B 合法清理。

## SOP 3：长事务与 `idle in transaction` 阻塞 Vacuum/锁雪崩

**故障现象**：大量业务 SQL 卡死在 `wait_event_type = 'Lock'`，或核心表死元组暴涨、`Autovacuum` 反复空转无法推进回收。

```sql
-- 1. 列出超过 2 分钟仍未提交的 idle in transaction 或阻塞其他会话的源头
SELECT
    pid, usename, application_name, client_addr, state,
    now() - xact_start AS xact_age,
    now() - state_change AS idle_since,
    left(query, 80) AS last_sql
FROM pg_stat_activity
WHERE state = 'idle in transaction'
  AND now() - xact_start > interval '2 minutes'
ORDER BY xact_age DESC;

-- 2. 批量安全清理超时超 5 分钟的业务侧空闲事务（排除复制与超级用户）
SELECT pg_terminate_backend(pid)
FROM pg_stat_activity
WHERE state = 'idle in transaction'
  AND usename NOT IN ('postgres', 'replicator')
  AND now() - state_change > interval '5 minutes';
```

**长效根治**：立即通过 `ALTER SYSTEM SET idle_in_transaction_session_timeout = '60s'; SELECT pg_reload_conf();` 全局兜底，并排查微服务中事务注解内混入外部 HTTP RPC 调用或忘记关闭连接的代码缺陷。

## SOP 4：连接数打满（`sorry, too many clients already`）

**故障现象**：应用全线报 `FATAL: sorry, too many clients already`，普通 DBA 账号也无法登库。

```bash
# 1. 使用预留的 superuser_reserved_connections 通道本地直连登库（跳过 PgBouncer/HAProxy！）
sudo -u postgres psql -p 5432

# 2. 按用户、来源 IP 和状态快速聚类，定位连接泄漏方
```

```sql
SELECT usename, application_name, client_addr, state, count(*)
FROM pg_stat_activity
GROUP BY 1, 2, 3, 4
ORDER BY count(*) DESC
LIMIT 15;

-- 3. 紧急剔除异常来源的空闲连接（保留活跃事务，先恢复控制面）
SELECT pg_terminate_backend(pid)
FROM pg_stat_activity
WHERE state = 'idle'
  AND usename = 'leaky_app_user'
  AND now() - state_change > interval '30 seconds';
```

**长效根治**：强制接入 PgBouncer `transaction` 连接池，为每个业务账号单独配置 `ALTER ROLE app_user CONNECTION LIMIT 150;` 防止单服务故障拖垮整库。

## SOP 5：主从流复制中断与 `pg_rewind` 快速修复

**故障现象**：`pg_stat_replication` 缺失备库记录，备库日志报 `ERROR: requested WAL segment ... has already been removed` 或切主后旧主重入报 `timeline divergence`。

- **情况 A（主从时间线分叉，如非正常切主后旧主重入）**：前提是开启了 `data-checksums` 或 `wal_log_hints = on`：

```bash
# 在旧主节点停止服务，使用 pg_rewind 仅同步差异数据块（百 GB 库几秒即可重入，免重拉全量！）
systemctl stop postgresql@16-main
sudo -u postgres /usr/lib/postgresql/16/bin/pg_rewind \
  --target-pgdata=/var/lib/postgresql/16/data \
  --source-server="host=10.0.1.12 port=5432 user=rewind_usr dbname=postgres"
touch /var/lib/postgresql/16/data/standby.signal
systemctl start postgresql@16-main
```

- **情况 B（WAL 已被主库彻底回收且归档仓库也缺失）**：无法继续增量同步，只能在备库使用 Patroni `patronictl reinit <cluster> <standby>` 或 `pg_basebackup` 重新拉取基础备份重建备库。

## SOP 6：在线无锁清理严重表膨胀与索引膨胀（`pg_repack`）

当某张 `200GB` 核心表因历史长事务膨胀至 `80%` 空洞（真实数据仅 `40GB`），直接执行 `VACUUM FULL` 会全表锁死数小时不可接受。生产标准方案是使用 **`pg_repack`**（原理：建立影子新表 + 触发器日志表记录增量变更 → 拷贝活跃数据与建索引 → 毫秒级短暂获取 8 级锁原子交换表名与清理旧表）：

```bash
# 前提：目标表必须拥有主键或非空唯一索引，且磁盘至少有 1.2 倍真实有效数据的剩余空间！
# 1. 目标库安装扩展（仅需一次，客户端与服务端版本必须完全一致）
psql -d appdb -c "CREATE EXTENSION IF NOT EXISTS pg_repack;"

# 2. 限速在线无锁重组单表（-j 4 并行建索引，--wait-timeout 防止最后换名锁等待超时引发排队！）
pg_repack -h 10.0.1.11 -U postgres -d appdb \
  -t public.orders \
  -j 4 \
  --wait-timeout=5 \
  --no-kill-backend

# 3. 仅在线重建膨胀索引（PG 12+ 也可直接用原生 REINDEX INDEX CONCURRENTLY 替代，更轻量！）
pg_repack -h 10.0.1.11 -U postgres -d appdb --only-indexes -t public.orders
```

> **操作警示**：执行 `pg_repack` 会瞬间产生大量 WAL（等同于重写整张有效表），在主从架构下极易打满复制带宽导致从库延迟飙升。务必选择**业务低峰期执行**，盯紧 `pg_stat_replication` 延迟与 `pg_wal` 磁盘余量，并提前确认无长事务在目标表上运行。
