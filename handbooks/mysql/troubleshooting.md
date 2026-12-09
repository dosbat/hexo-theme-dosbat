## 场景一：CPU 飙升 100% 快速定位慢 SQL 并安全止血

线上 MySQL 宿主机 CPU 突然打满，通常由**新上线无索引全表扫描 SQL、执行计划突变（统计信息失真）或缓存击穿导致瞬时高并发读**引发。黄金 3 分钟止血流程如下：

```sql
-- 1. 立即查看当前处于运行态、耗时最长且排除 Sleep 与复制线程的活跃 SQL
SELECT id, user, host, db, time, state, LEFT(info, 150) AS sql_preview
FROM information_schema.processlist
WHERE command != 'Sleep'
  AND user NOT IN ('system user', 'event_scheduler')
ORDER BY time DESC
LIMIT 20;

-- 2. 按 SQL 指纹聚合当前活跃连接，判断是不是某一条 SQL 并发堆爆了
SELECT LEFT(info, 100) AS sql_pattern, COUNT(*) AS cnt, MAX(time) AS max_sec
FROM information_schema.processlist
WHERE command = 'Query' AND info IS NOT NULL
GROUP BY LEFT(info, 100)
ORDER BY cnt DESC
LIMIT 10;

-- 3. 确认元凶后，先执行 KILL QUERY 终止单条慢查询（不断开连接池），极端堆积时批量生成 KILL 语句
KILL QUERY 184920;
-- 批量生成安全查杀脚本（仅查杀只读 SELECT，严禁盲目 KILL 正在回滚的大写事务！）
SELECT CONCAT('KILL QUERY ', id, ';')
FROM information_schema.processlist
WHERE command = 'Query' AND time > 5 AND info LIKE 'SELECT %';
```

> **血泪禁忌**：千万不要对已经跑了几分钟的大 `UPDATE` / `DELETE` 事务盲目 `KILL`！因为 `KILL` 会触发海量 `Undo Log` 回滚，反而占用更多 I/O 与锁时间且进程无法立刻退出；应先评估剩余进度，或在业务低峰止血。若因统计信息失真走错索引，可在止血后立即执行 `ANALYZE TABLE 表名;` 恢复正确执行计划。

## 场景二：`Too many connections` 连接打满应急通道

当业务报 `ERROR 1040 (HY000): Too many connections` 时，普通 `3306` 端口连 DBA 自己都登不进去（仅剩 `1` 个 `SUPER` 预留槽位，一旦被监控脚本占掉便彻底锁死）。

**现代 MySQL 8.0 急救方案（管理端口直连）**：若 `my.cnf` 提前配置了 `admin_address = 127.0.0.1` 与 `admin_port = 33062`，管理员可通过独立不受 `max_connections` 限制的管理通道秒级接入：

```bash
# 通过独立管理端口 33062 直连急救
mysql -h 127.0.0.1 -P 33062 -u root -p
```

进入实例后立刻执行三步止血：
```sql
-- 1. 临时上调最大连接数恢复业务呼吸（前提是宿主机剩余内存充足）
SET GLOBAL max_connections = 3500;

-- 2. 按来源 IP 与状态统计是谁打满了连接（区分应用连接池泄漏 vs 锁阻塞堆积）
SELECT SUBSTRING_INDEX(host, ':', 1) AS client_ip, user, command, state, COUNT(*) AS cnt
FROM information_schema.processlist
GROUP BY client_ip, user, command, state
ORDER BY cnt DESC
LIMIT 15;

-- 3. 若存在大量闲置 Sleep 连接（连接池泄漏），临时收紧 wait_timeout 或定向清理超时 Sleep 连接
SET GLOBAL wait_timeout = 120;
```

## 场景三：MDL 元数据锁阻塞全表排查

症状：业务监控报错大面积超时，`SHOW PROCESSLIST` 中充斥着大量状态为 **`Waiting for table metadata lock`** 的普通 `SELECT` / `UPDATE`，且宿主机 CPU 反而很低。

```sql
-- MySQL 8.0 直接查询 performance_schema.metadata_locks 精准锁定“罪魁祸首”会话！
SELECT
  m.OBJECT_SCHEMA, m.OBJECT_NAME, m.LOCK_TYPE, m.LOCK_STATUS,
  t.PROCESSLIST_ID AS pid, t.PROCESSLIST_USER, t.PROCESSLIST_HOST,
  t.PROCESSLIST_TIME AS sec, t.PROCESSLIST_STATE,
  LEFT(t.PROCESSLIST_INFO, 120) AS current_sql,
  trx.trx_started
FROM performance_schema.metadata_locks m
JOIN performance_schema.threads t ON m.OWNER_THREAD_ID = t.THREAD_ID
LEFT JOIN information_schema.innodb_trx trx ON trx.trx_mysql_thread_id = t.PROCESSLIST_ID
WHERE m.OBJECT_TYPE = 'TABLE'
  AND m.OBJECT_SCHEMA NOT IN ('mysql', 'performance_schema', 'sys')
ORDER BY m.LOCK_STATUS ASC, trx.trx_started ASC;
```

**解读与止血**：
- `LOCK_STATUS = 'PENDING'` 且 `LOCK_TYPE = 'EXCLUSIVE'` 的通常是卡在队列中间的 `ALTER TABLE`；
- `LOCK_STATUS = 'GRANTED'` 且 `trx_started` 最早的（往往显示 `Sleep` 状态，实际是一个开了 `BEGIN` 查完表却忘记 `COMMIT` 的孤儿事务）才是真正的源头！
- 应急策略：立刻 `KILL` 掉挂起的 DDL 或那个忘记提交的孤儿会话，积压的所有业务请求将在 1 秒内全部释放恢复。

## 场景四：长事务导致 Undo 膨胀与查询变慢

长事务不仅长期持有 MDL 锁，还会卡住 MVCC 的历史水位线，导致 Purge 线程无法回收旧版本记录，表现为 `undo_001` / `undo_002` 文件暴涨至数十 GB、查询扫描历史链越来越慢。

```sql
-- 排查运行超过 60 秒的所有未提交事务（包含 Sleep 中的“隐形”长事务）
SELECT
  trx.trx_id, trx.trx_state, trx.trx_started,
  TIMESTAMPDIFF(SECOND, trx.trx_started, NOW()) AS duration_sec,
  trx.trx_rows_locked, trx.trx_rows_modified,
  p.id AS pid, p.user, p.host, p.command, LEFT(p.info, 120) AS info
FROM information_schema.innodb_trx trx
JOIN information_schema.processlist p ON trx.trx_mysql_thread_id = p.id
WHERE TIMESTAMPDIFF(SECOND, trx.trx_started, NOW()) > 60
ORDER BY duration_sec DESC;
```

确认该会话确为代码异常泄漏的未提交事务（通知研发核实后）执行 `KILL <pid>`；若 Undo 文件已经膨胀，确保 `innodb_undo_log_truncate = ON` 且 `innodb_max_undo_log_size = 2G`，Purge 追平后引擎会自动在线截断回收磁盘空间。

## 场景五：主从复制报错 `1062` / `1032` 安全修复对比

当从库监控告警 `Replica_SQL_Running: No` 时，先执行 `SHOW REPLICA STATUS\G` 核对 `Last_SQL_Errno` 与 `Last_SQL_Error`：

- **`1062`（Duplicate entry 主键/唯一键冲突）**：主库插入的行在从库已经存在（常见于有人误连从库手动写入数据，或异常切换后未清理残余行）。
- **`1032`（Could not execute Update/Delete_rows，找不到目标行）**：主库要修改或删除的行在从库缺失。

> **严重警告**：网传很多教程直接教人用“注入空 GTID 事务”或 `sql_slave_skip_counter=1` 一键跳过错误——**这只是掩耳盗铃**，会永久留下主从数据静默不一致隐患，一旦未来切主将直接引发资损！

**生产规范修复步骤**：
1. 先用 `mysqlbinlog` 解析报错事务的 `GTID` 内容，核对冲突/缺失的**具体那几行数据**在主库与从库的真实差异。
2. **仅当核实从库该行数据已与主库最新状态完全一致**（例如 `1062` 冲突行与主库一模一样），才允许通过注入空 GTID 跳过该单条事务：
   ```sql
   -- 示例：核实无误后精准跳过报错的单个 GTID 事务（先确保 super_read_only=OFF）
   STOP REPLICA;
   SET GTID_NEXT = '3e11fa47-71ca-11f1-9e33-000c29a1b2c3:889120';
   BEGIN; COMMIT;
   SET GTID_NEXT = 'AUTOMATIC';
   START REPLICA;
   ```
3. 若发现主从存在多表广泛差异，严禁盲目跳过，应立即使用 **`pt-table-checksum`** 校验差异并使用 **`pt-table-sync`** 修复，或直接通过主库物理热备重做该从库，并给所有从库强制开启 `super_read_only = ON` 杜绝根源。

## 场景六：磁盘被 Binlog 打满 `PURGE BINARY LOGS` 应急处置

症状：数据盘使用率达到 `100%`，MySQL 写操作全部卡死在 `Waiting for disk space` 或实例异常退出。

> **绝对禁止使用操作系统 `rm -rf mysql-bin.000*` 手动删文件！** 直接物理删除会导致 `mysql-bin.index` 索引文件与磁盘脱节，引发下次重启崩溃或从库拉取报错。

```sql
-- 1. 先检查所有存活从库当前读取到了哪个 Binlog 文件（确保绝不删掉从库还没拉走的日志！）
SHOW REPLICAS;
-- 或在各从库核对 Source_Log_File 位点，取最落后的文件名（例如 mysql-bin.000310）

-- 2. 查看当前主库 Binlog 列表与大小
SHOW BINARY LOGS;

-- 3. 安全清理该文件之前的所有历史 Binlog（或按时间清理，同时自动同步更新 .index）
PURGE BINARY LOGS TO 'mysql-bin.000310';
-- 或者清理 3 天前的历史归档：
PURGE BINARY LOGS BEFORE DATE_SUB(NOW(), INTERVAL 3 DAY);
```

若磁盘已彻底 100% 连 SQL 都无法执行，可先临时安全截断无用的大慢查询日志或旧压缩包腾出几百 MB 缓冲空间（如 `truncate -s 0 /data/mysql/logs/mysql-slow.log` 配合 `FLUSH SLOW LOGS`），再立刻登库执行 `PURGE BINARY LOGS` 并排查 `binlog_expire_logs_seconds` 是否配置过长或存在异常循环大写入。
