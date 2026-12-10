## 核心动态性能视图（V$/DBA）体系

Oracle 通过内存中的 **`V$`（单实例）/`GV$`（RAC 全集群）动态性能视图** 与持久化数据字典 **`DBA_*` 视图** 暴露几乎全部内核状态。日常巡检与应急排障离不开以下六张核心视图：

| 视图名称 | 采集层级 | 核心用途 | 高频关注字段 |
| :--- | :--- | :--- | :--- |
| `V$SESSION` / `GV$SESSION` | 实时内存 | 活跃会话、等待事件、阻塞源头与当前 SQL | `SID`, `SERIAL#`, `STATUS`, `SQL_ID`, `EVENT`, `WAIT_CLASS`, `BLOCKING_SESSION`, `SECONDS_IN_WAIT` |
| `V$ACTIVE_SESSION_HISTORY` | 秒级环形缓冲 | 回溯近 1 小时秒级卡顿、锁链与 CPU 热点 | `SAMPLE_TIME`, `SESSION_STATE` (`ON CPU`/`WAITING`), `EVENT`, `SQL_ID`, `BLOCKING_SESSION` |
| `V$SYSTEM_EVENT` | 实例累计 | 实例级各类等待事件总次数、总耗时与平均延迟 | `EVENT`, `WAIT_CLASS`, `TOTAL_WAITS`, `TIME_WAITED_MICRO`, `AVERAGE_WAIT` |
| `V$RESOURCE_LIMIT` | 实时内存 | 进程数、会话数、锁数当前值与历史水位峰值 | `RESOURCE_NAME` (`processes`, `sessions`), `CURRENT_UTILIZATION`, `MAX_UTILIZATION`, `LIMIT_VALUE` |
| `DBA_TABLESPACE_USAGE_METRICS` | 精确容量 | 唯一同时准确计入 `AUTOEXTEND MAXSIZE` 的表空间使用率视图 | `TABLESPACE_NAME`, `USED_SPACE`, `TABLESPACE_SIZE`, `USED_PERCENT` |
| `V$RECOVERY_FILE_DEST` | 实时内存 | FRA 快速恢复区（归档日志/RMAN/闪回日志）剩余空间 | `NAME`, `SPACE_LIMIT`, `SPACE_USED`, `SPACE_RECLAIMABLE` |

## 生产日常巡检 SQL 工具箱

以下四条生产验证 SQL 可直接集成到每日巡检脚本或 `oracledb_exporter` 自定义采集指标中：

```sql
-- 1. 实时活跃会话全景监控（过滤空闲等待，一眼定位当前系统在忙什么）
SELECT s.inst_id, s.sid, s.serial#, s.username, s.machine,
       s.sql_id, s.sql_child_number AS child,
       CASE WHEN s.state = 'WAITING' THEN s.event ELSE 'ON CPU' END AS state_event,
       s.wait_class,
       s.seconds_in_wait AS wait_sec,
       s.blocking_instance || ':' || s.blocking_session AS blocker
FROM   gv$session s
WHERE  s.type = 'USER'
AND    s.status = 'ACTIVE'
AND    s.wait_class <> 'Idle'
ORDER  BY s.seconds_in_wait DESC;

-- 2. 表空间真实使用率巡检（含自动扩展上限，兼容 19c/23ai CDB/PDB）
SELECT m.tablespace_name,
       t.contents,
       ROUND(m.used_space * t.block_size / 1024 / 1024 / 1024, 2)      AS used_gb,
       ROUND(m.tablespace_size * t.block_size / 1024 / 1024 / 1024, 2) AS max_gb,
       ROUND(m.used_percent, 2) AS used_pct
FROM   dba_tablespace_usage_metrics m
JOIN   dba_tablespaces t ON m.tablespace_name = t.tablespace_name
WHERE  m.used_percent >= 75
ORDER  BY m.used_percent DESC;

-- 3. FRA 快速恢复区与资源水位（Processes / Sessions）巡检
SELECT name,
       ROUND(space_limit / 1024 / 1024 / 1024, 1) AS limit_gb,
       ROUND(space_used  / 1024 / 1024 / 1024, 1) AS used_gb,
       ROUND(space_reclaimable / 1024 / 1024 / 1024, 1) AS reclaim_gb,
       ROUND((space_used - space_reclaimable) * 100 / space_limit, 1) AS eff_used_pct
FROM   v$recovery_file_dest;

SELECT resource_name, current_utilization, max_utilization, limit_value,
       ROUND(current_utilization * 100 / NULLIF(TO_NUMBER(TRIM(limit_value)), 0), 1) AS cur_pct
FROM   v$resource_limit
WHERE  resource_name IN ('processes', 'sessions', 'enqueue_locks', 'dml_locks');

-- 4. 监控当前耗时最长的操作进度（RMAN 备份、大表全扫、索引重建、排序）
SELECT sid, serial#, opname, target,
       ROUND(sofar * 100 / NULLIF(totalwork, 0), 1) AS pct_done,
       elapsed_seconds AS elap_sec,
       time_remaining  AS rem_sec,
       message
FROM   v$session_longops
WHERE  sofar < totalwork
ORDER  BY time_remaining DESC;
```

## 十大典型等待事件（Wait Events）深度解码

Oracle 性能诊断的精髓在于 **OWI（Oracle Wait Interface）**——数据库里每一微秒不是在消耗 CPU，就是在等待某个具体事件。生产高频十大等待事件对症表：

| 等待事件（Wait Event） | 所属 Wait Class | 底层物理含义 | 正常参考延迟 | 根因排查与优化动作 |
| :--- | :--- | :--- | :--- | :--- |
| `db file sequential read` | User I/O | 单块随机读（典型为索引扫描回表或读取索引块） | NVMe `< 1ms`；SAN `< 5ms` | 检查执行计划是否存在高回表率的劣质索引扫描、统计信息陈旧或 Buffer Cache 过小 |
| `db file scattered read` | User I/O | 多块顺序读（全表扫描 FTS 或索引快速全扫 IFFS） | `< 10ms` | 定位缺失索引的大表全扫 SQL；确认是否合理触发了多块读（`db_file_multiblock_read_count`） |
| `direct path read` | User I/O | 绕过 Buffer Cache 直接将大表读入 PGA（11g+ 串行大表直读或并行查询） | `< 10ms` | 排查大表全表扫描 SQL；检查是否误给普通 OLTP 表设置了高 `DEGREE` 并行度 |
| `log file sync` | Commit | 用户会话执行 `COMMIT` 等待 `LGWR` 将 Redo 写入磁盘并返回确认 | `< 2ms`（告警 `> 8ms`） | 对比 `log file parallel write`：若后者慢则查存储写缓存/RAID 电池；若后者快前者慢则查 CPU 饱和或高频逐行提交（改批量提交） |
| `log file switch (checkpoint incomplete)` | Configuration | 联机重做日志写满切下一组时，目标组对应的脏页尚未刷完 | 正常应为 `0` | 立即增加 Redo Log 组数与单组容量（如 `2G~4G`），排查 `DBWn` 刷盘慢与存储写 IOPS 瓶颈 |
| `enq: TX - row lock contention` | Application | 多会话竞争同一数据行排他锁或唯一键冲突 | 业务容忍度 | 通过 `BLOCKING_SESSION` 查源头未提交长事务；检查应用代码是否缺失 `COMMIT` 或热点扣减行竞争 |
| `buffer busy waits` / `read by other session` | Concurrency / User I/O | 多个会话并发争抢同一内存热块（如单调序列右倾索引块、无索引小热表） | 尽量为 `0` | 查 `V$ASH` 的 `P1/P2`（文件号/块号）定位热对象；采用 Hash 分区表/索引、`SCALABLE` 序列或反向键索引打散 |
| `library cache: mutex X` / `cursor: pin S wait on X` | Concurrency | 共享池游标硬解析、高版本数（Version Count）或并发刷新统计信息争抢 | 尽量为 `0` | 查未用绑定变量的字面量 SQL；排查高 `VERSION_COUNT` 游标；避免高峰期对热表执行 `DDL` 或立即失效统计信息 |
| `gc cr/current block 2-way/3-way` | Cluster | RAC 节点间通过私网互联传输数据块（Cache Fusion） | `< 1.5ms` | 检查私网网卡丢包/MTU 巨帧配置；利用服务亲和性（Service Affinity）将同一业务路由至固定节点减少跨节点热块乒乓 |
| `direct path read/write temp` | User I/O | PGA 排序区/Hash 区溢出到 `TEMP` 临时表空间 | `< 5ms` | 调大 `pga_aggregate_target`；优化缺少索引的 `ORDER BY`/`GROUP BY`/`DISTINCT` 及大结果集 `Hash Join` |

## 生产分级监控告警基线表

建议通过 Prometheus `oracledb_exporter`（或 OEM / Zabbix）按以下三级阈值落地告警，杜绝告警风暴与漏报：

| 监控指标 | Warning（警告） | Critical（严重/电话） | 自动化排查联动建议 |
| :--- | :--- | :--- | :--- |
| 实例存活 / 监听端口 `1521` | — | 连续 2 次探测失败 | 立即检查 `alert.log`、`lsnrctl status` 与集群 CRS 状态 |
| `Processes / Sessions` 使用率 | `≥ 80%` | `≥ 90%` | 抓取 `V$SESSION` 按 `MACHINE`/`PROGRAM` 统计连接数，防连接池泄漏引发 `ORA-00020` |
| 表空间真实使用率（含 MAXSIZE） | `≥ 82%` | `≥ 92%` | 区分业务表空间、`UNDO` 与 `SYSAUX`；触发自动扩容审批或清理历史分区 |
| FRA 快速恢复区有效使用率 | `≥ 75%` | `≥ 88%` | 检查 RMAN 归档备份任务是否失败、Data Guard 备库是否断联导致归档无法删除 |
| `AAS`（活跃会话数 / CPU 核数） | `≥ 0.8 × CPU` 持续 5m | `≥ 1.5 × CPU` 持续 3m | 自动抓取最近 5 分钟 ASH Top SQL 与阻塞树快照推送至告警群 |
| `log file sync` 平均延迟 | `> 5ms` 持续 5m | `> 15ms` 持续 3m | 同步核查 OS `iostat -x`、存储阵列写缓存与 `LGWR` 进程 CPU 调度延迟 |
| Data Guard 应用延迟（Apply Lag） | `> 60s` | `> 300s` | 检查主备网络带宽、备库 `MRP0` 进程是否存活及备库 I/O 队列深度 |
| `alert.log` 致命错误关键字 | `ORA-01555` / `ORA-00060` | `ORA-00600` / `ORA-07445` / `ORA-00257` / `ORA-01653` | 立即归档 ADR 诊断包（IPS）并进入对应故障应急 SOP |

## 常见误区与巡检要点

1. **误用 `DBA_DATA_FILES` 算表空间使用率导致误报**：仅用 `(allocated - free) / allocated` 计算会忽略数据文件的 `AUTOEXTEND MAXSIZE`，导致 `100MB` 初始文件刚写到 `90MB` 就狂报 `90%` 告警；生产必须统一使用 `DBA_TABLESPACE_USAGE_METRICS` 或手动按 `GREATEST(bytes, maxbytes)` 计算上限。
2. **忽略 `SYSAUX` 表空间静默膨胀**：AWR 历史快照、审计日志、统计信息历史（`WRI$_OPTSTAT_*`）与 Unified Audit 默认全部落入 `SYSAUX`，极易悄悄涨满拖垮系统。需定期通过 `V$SYSAUX_OCCUPANTS` 巡检各组件占比，及时清理过期统计历史与审计表。
3. **只监控数据库内部指标而忽略 Linux OS 层面**：当宿主机出现 Swap 换页、NVMe 磁盘坏块重映射、或 HugePages 配置不足触发 `kswapd0` 飙升时，Oracle 内部只会呈现莫名其妙的 CPU 与等待抖动；必须将 `vmstat`、`iostat -xz`、`/proc/meminfo`（`HugePages_Free`）纳入同一张监控大盘。
