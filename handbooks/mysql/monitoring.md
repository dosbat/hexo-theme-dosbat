## 核心监控指标与计算公式

生产数据库监控应围绕**吞吐（QPS/TPS）、并发线程、内存命中、锁争抢、磁盘与日志刷盘、复制健康**六个维度构建。绝大多数瞬时计数来源于 `SHOW GLOBAL STATUS`（累计值，需在 Prometheus 中用 `rate()` 或 `irate()` 按时间差分计算），深层 SQL 与等待事件剖析来源于 `performance_schema` 与 `sys` 库。

### 关键指标推导公式

1. **QPS（每秒查询数）**：`rate(Questions[1m])`（统计客户端发送的真实语句；若含存储过程内部语句则看 `Queries`）。
2. **TPS（每秒事务数）**：`rate(Com_commit[1m]) + rate(Com_rollback[1m])`（注意：`autocommit=1` 下的单条 DML 也会递增 `Handler_commit` / `Com_insert` 等，可按业务场景兼顾 `Com_insert + Com_update + Com_delete` 衡量写吞吐）。
3. **Buffer Pool 读命中率**：
   `1 - (Innodb_buffer_pool_reads / Innodb_buffer_pool_read_requests)`
   其中 `Innodb_buffer_pool_reads` 是未命中内存被迫读磁盘的次数。线上 OLTP 长期应保持 **`>= 99%`**。
4. **临时表落盘率**：
   `Created_tmp_disk_tables / (Created_tmp_tables + Created_tmp_disk_tables)`
   高于 `15%~20%` 时需检查 `tmp_table_size`、`max_heap_table_size` 及高频大分组 SQL。
5. **Binlog 缓存落盘率**：
   `Binlog_cache_disk_use / (Binlog_cache_use + Binlog_cache_disk_use)`
   持续上升说明大事务超出 `binlog_cache_size`，频繁写临时磁盘文件。

```sql
-- 一键提取核心状态指标（用于巡检或排障现场快照）
SHOW GLOBAL STATUS WHERE Variable_name IN (
  'Uptime', 'Questions', 'Com_commit', 'Com_rollback',
  'Threads_connected', 'Threads_running', 'Threads_created', 'Aborted_connects',
  'Innodb_buffer_pool_read_requests', 'Innodb_buffer_pool_reads',
  'Innodb_buffer_pool_pages_dirty', 'Innodb_buffer_pool_pages_total',
  'Innodb_row_lock_current_waits', 'Innodb_row_lock_waits', 'Innodb_row_lock_time_avg',
  'Innodb_log_waits', 'Created_tmp_tables', 'Created_tmp_disk_tables',
  'Binlog_cache_use', 'Binlog_cache_disk_use', 'Slow_queries'
);
```

## 线程并发、锁等待与 `performance_schema` 巡检

线上故障排查时，必须严格区分 **`Threads_connected`（总连接数）** 与 **`Threads_running`（活跃执行线程数）**：
- `Threads_connected` 偏高通常反映应用连接池过大或闲置连接未回收，只要未逼近 `max_connections` 往往不会直接拖垮 CPU。
- `Threads_running` 骤增（例如长期超过宿主机物理 CPU 核数的 `2~3` 倍）则是**雪崩前兆**，通常由慢查询堆积、行锁阻塞或磁盘 I/O 卡顿引发。

```sql
-- 1. 利用 performance_schema 排查平均耗时最高的 Top 10 SQL 摘要（无需翻慢日志）
SELECT
  SCHEMA_NAME,
  LEFT(DIGEST_TEXT, 100) AS sql_digest,
  COUNT_STAR AS exec_cnt,
  ROUND(SUM_TIMER_WAIT / 1e12, 2) AS total_sec,
  ROUND(AVG_TIMER_WAIT / 1e9, 2) AS avg_ms,
  SUM_ROWS_EXAMINED AS rows_examined,
  SUM_ROWS_SENT AS rows_sent
FROM performance_schema.events_statements_summary_by_digest
WHERE SCHEMA_NAME IS NOT NULL
ORDER BY SUM_TIMER_WAIT DESC
LIMIT 10;

-- 2. 查看 InnoDB 当前行锁等待、Redo 日志等待与刷盘压力
SELECT
  ROUND((1 - (a.VARIABLE_VALUE / NULLIF(b.VARIABLE_VALUE, 0))) * 100, 3) AS bp_hit_pct,
  ROUND((c.VARIABLE_VALUE / NULLIF(d.VARIABLE_VALUE, 0)) * 100, 2) AS dirty_page_pct,
  e.VARIABLE_VALUE AS row_lock_avg_ms,
  f.VARIABLE_VALUE AS redo_log_waits
FROM performance_schema.global_status a
JOIN performance_schema.global_status b ON a.VARIABLE_NAME = 'Innodb_buffer_pool_reads' AND b.VARIABLE_NAME = 'Innodb_buffer_pool_read_requests'
JOIN performance_schema.global_status c ON c.VARIABLE_NAME = 'Innodb_buffer_pool_pages_dirty'
JOIN performance_schema.global_status d ON d.VARIABLE_NAME = 'Innodb_buffer_pool_pages_total'
JOIN performance_schema.global_status e ON e.VARIABLE_NAME = 'Innodb_row_lock_time_avg'
JOIN performance_schema.global_status f ON f.VARIABLE_NAME = 'Innodb_log_waits';
```

## Prometheus `mysqld_exporter` 生产采集配置

生产环境推荐为 `mysqld_exporter` 单独创建最小权限监控账号，避免使用 `root` 暴露凭据。

```sql
-- 在每个 MySQL 实例创建专用监控账号（限定本机或内网监控网段）
CREATE USER 'exporter'@'127.0.0.1' IDENTIFIED BY 'StrongMonitorPass#2026' WITH MAX_USER_CONNECTIONS 5;
GRANT PROCESS, REPLICATION CLIENT, SELECT ON *.* TO 'exporter'@'127.0.0.1';
-- 若不需要对业务库表查元信息，也可收紧为仅授予 performance_schema / sys 的 SELECT 权限
```

配置凭据文件 `/etc/mysqld_exporter/.my.cnf`（权限 `0600`）与启动参数：

```ini
# /etc/mysqld_exporter/.my.cnf
[client]
user = exporter
password = StrongMonitorPass#2026
host = 127.0.0.1
port = 3306
```

```bash
# systemd 启动参数（注意：超多表实例慎开 info_schema.tables，防止扫表拖慢字典锁）
/usr/local/bin/mysqld_exporter \
  --config.my-cnf=/etc/mysqld_exporter/.my.cnf \
  --web.listen-address=":9104" \
  --collect.global_status \
  --collect.global_variables \
  --collect.slave_status \
  --collect.engine_innodb_status \
  --collect.perf_schema.eventsstatements \
  --collect.perf_schema.eventswaits \
  --collect.perf_schema.replication_group_members \
  --no-collect.info_schema.tables
```

对应的 Prometheus 抓取与核心告警规则片段：

```yaml
# prometheus-mysql-alerts.yml
groups:
  - name: mysql-critical-alerts
    rules:
      - alert: MySQLDown
        expr: mysql_up == 0
        for: 30s
        labels:
          severity: critical
        annotations:
          summary: "MySQL 实例不可达或宕机"

      - alert: MySQLHighThreadsRunning
        expr: mysql_global_status_threads_running > 64
        for: 1m
        labels:
          severity: warning
        annotations:
          summary: "活跃执行线程持续过高，请立即排查慢 SQL 与锁阻塞"

      - alert: MySQLReplicationLagHigh
        expr: mysql_slave_status_seconds_behind_master > 30
        for: 2m
        labels:
          severity: critical
        annotations:
          summary: "主从复制延迟超过 30 秒，存在只读脏数据与切换丢数据风险"
```

## 生产分级告警阈值基线表

不同规格实例的 QPS 绝对值差异较大，因此阈值应优先采用**比例、延迟与异常增量**指标，避免无效告警轰炸：

| 监控指标 | 采集来源 / PromQL 表达式 | Warning（预警） | Critical（紧急致电） | 典型处置动作 |
| :--- | :--- | :--- | :--- | :--- |
| 实例存活 | `mysql_up` | - | `== 0` 持续 30s | 检查 OOM / 进程存活 / 触发 HA 切换 |
| 连接使用率 | `Threads_connected / max_connections` | `> 75%` 持续 3m | `> 90%` 持续 1m | 查异常连接源、应用连接池泄漏、必要时扩容 |
| 活跃线程数 | `Threads_running` | `> CPU核数 * 2` | `> CPU核数 * 4` 或 `> 100` | `SHOW PROCESSLIST` 抓活跃慢 SQL 与锁源 |
| Buffer Pool 命中率 | `1 - reads / read_requests` | `< 98.5%` | `< 95%` | 排查全表扫描大 SQL 或扩充内存 |
| 脏页比例 | `pages_dirty / pages_total` | `> 60%` | `> 75%` | 检查磁盘 IOPS 瓶颈、上调 `innodb_io_capacity` |
| Redo 日志等待 | `increase(Innodb_log_waits[5m])` | `> 0` | `> 10` | 增大 `innodb_log_buffer_size` 或 Redo 容量 |
| 平均行锁等待 | `Innodb_row_lock_time_avg` | `> 100ms` | `> 500ms` | 查 `data_lock_waits`、热点行更新拆分 |
| 临时表落盘率 | `disk_tmp / all_tmp` | `> 20%` | `> 40%` | 优化 `GROUP BY`/`ORDER BY` SQL 与临时表内存 |
| 主从复制状态 | `IO_Running` & `SQL_Running` | - | 任一 `== 0` | 查 `Last_Error`、定位 1062/1032 或网络中断 |
| 主从延迟秒数 | `Seconds_Behind_Source` | `> 10s` | `> 60s` | 查大事务、无主键表、开启 MTS 并行复制 |
| 宿主机数据盘使用率 | `node_filesystem_avail_bytes` | `> 75%` | `> 85%` | 清理过期 Binlog、大表归档或在线扩容卷 |

## 日常自动化巡检要点

除了实时监控，建议每天低峰期跑一次轻量化巡检脚本，重点输出：Error Log 中近 24 小时出现的 `[ERROR]` 与死锁记录、增长最快的 Top 10 表体积、未设主键的表、自增主键使用率超过 `70%`（防止 `INT` 溢出导致写入彻底失败）以及超过 `60` 秒未提交的孤儿事务。
