## 应急排障总则与诊断入口

生产突发故障遵循 **"先保命止血 → 留存现场证据（ASH/Trace/Alert）→ 定位根因 → 彻底根治"** 四步原则。所有高频故障的第一诊断入口均位于 ADR（Automatic Diagnostic Repository）目录：

```bash
# 快速定位当前实例的 alert.log 与最新 Trace 文件路径
adrci exec="show homes; set home diag/rdbms/prodcdb/prodcdb1; show alert -tail 100"
# 过滤近 24 小时全部致命 ORA- 错误
adrci exec="set home diag/rdbms/prodcdb/prodcdb1; show alert -p \"message_text like '%ORA-%'\" -term"
```

## 1. ORA-01555: snapshot too old（快照过旧）

- **本质根因**：长耗时查询或 `expdp` 导出运行期间，其构造一致读（CR 块）所需的历史 Undo 镜像已被其他并发 DML 事务覆盖；或由延迟块清除（Delayed Block Cleanout）引起。
- **一分钟定位与止血**：
  ```sql
  -- 查看报错时刻的 SQL_ID、运行时长与实际 Undo 保留秒数
  SELECT TO_CHAR(begin_time, 'MM-DD HH24:MI') t, maxqueryid, maxquerylen, tuned_undoretention, ssolderrcnt
  FROM   v$undostat WHERE ssolderrcnt > 0 ORDER BY begin_time DESC;
  ```
- **长期根治**：
  1. 扩容 `UNDO` 表空间容量（按 `峰值每分钟 Undo 产出 × 目标保留分钟 × 1.5` 规划）并适当调大 `undo_retention`（如 `1800~3600` 秒）。
  2. 优化触发报错的慢查询（补索引、消灭全表扫描），将报表类查询迁移至 ADG 备库。
  3. 严禁业务代码在 `CURSOR LOOP` 循环内高频逐行 `COMMIT`（经典的 Fetch Across Commit 自踩坑）。

## 2. ORA-00060: deadlock detected（资源死锁）

- **本质根因**：两个或多个会话相互持有对方所需的行锁（`TX`）、表锁（`TM`，常见于子表外键缺失索引）或数据块 ITL 槽位，形成循环等待。
- **一分钟定位与止血**：Oracle 已在 3 秒内自动回滚单条语句解环；立即前往 `alert.log` 中提示的 `.trc` 文件读取 **Deadlock Graph**（看 `Hold / Wait` 模式及双方 SQL 文本与绑定变量），并检查应用层是否在捕获 `ORA-00060` 后执行了完整 `ROLLBACK` 释放悬空锁。
- **长期根治**：`TX X/X` 要求业务层对批量更新 ID 列表统一升序排序后再加锁；`TM SX/SSX` 立即为子表外键列在线补建 B-Tree 索引；`TX X/S` 检查唯一键并发冲突或调大热表 `INITRANS 16` 并移除 OLTP 位图索引。

## 3. ORA-01653 / ORA-01654: unable to extend table / index（表空间满）

- **本质根因**：对应业务表空间（或 `UNDO`/`TEMP`）所有数据文件已写至 `MAXSIZE` 上限或所在磁盘/ASM 磁盘组物理空间耗尽，导致写入瞬间失败。
- **一分钟应急止血**：
  ```sql
  -- 1. 确认告警表空间现状与 ASM/文件系统剩余物理空间
  SELECT tablespace_name, file_name, ROUND(bytes/1024/1024/1024,1) cur_gb,
         ROUND(maxbytes/1024/1024/1024,1) max_gb, autoextensible
  FROM   dba_data_files WHERE tablespace_name = 'APP_DATA_TS';

  -- 2. 立即在线新增数据文件（Smallfile）或直接 Resize（Bigfile）秒级恢复写入
  ALTER TABLESPACE app_data_ts ADD DATAFILE '+DATA' SIZE 10G AUTOEXTEND ON NEXT 1G MAXSIZE 32767M;
  -- Bigfile 表空间直接：ALTER TABLESPACE app_data_ts RESIZE 500G;
  ```
- **长期根治**：接入 `DBA_TABLESPACE_USAGE_METRICS` 的 `82%/92%` 分级告警；对大流水表改造为按月分区并固化定期 `DROP PARTITION` 归档策略。

## 4. ORA-04031: unable to allocate bytes of shared memory（共享池耗尽）

- **本质根因**：`Shared Pool` 空间不足或严重内存碎片化——**90% 以上是由应用层大量拼接字面量 SQL（未使用绑定变量）导致 Library Cache 塞满成千上万条只用一次的硬解析游标**；其次是 `Streams Pool`、`Large Pool` 未预留或 `SGA_TARGET` 偏小。
- **一分钟应急止血**：
  ```sql
  -- 1. 排查共享池占比最高的内存子池及字面量 SQL 元凶（按 FORCE_MATCHING_SIGNATURE 聚合）
  SELECT force_matching_signature, COUNT(*) AS literal_sql_cnt,
         ROUND(SUM(sharable_mem)/1024/1024, 1) AS mem_mb, MIN(sql_id) AS sample_sql_id
  FROM   v$sql
  WHERE  force_matching_signature > 0 AND force_matching_signature <> exact_matching_signature
  GROUP  BY force_matching_signature
  HAVING COUNT(*) > 50
  ORDER  BY mem_mb DESC FETCH FIRST 10 ROWS ONLY;

  -- 2. 极紧急无法创建新游标时临时清理未使用碎片（注意：会导致短暂硬解析飙升，仅作应急！）
  ALTER SYSTEM FLUSH SHARED_POOL;
  -- 若应用短期无法改代码，可临时将 cursor_sharing 改为 FORCE 兜底止血
  ALTER SYSTEM SET cursor_sharing = 'FORCE' SCOPE = MEMORY;
  ```
- **长期根治**：推动研发 100% 改为绑定变量（`PreparedStatement`）；适当提高 `sga_target` 与 `shared_pool_size` 最小值保护；使用 Data Pump 时配置 `streams_pool_size` 避免挤占共享池。

## 5. ORA-00257: Archiver error. Connect AS SYSDBA only until resolved（归档目录满挂库）

- **本质根因**：归档目的地（通常是 FRA 快速恢复区）物理空间或 `db_recovery_file_dest_size` 配额 100% 写满，`ARCn` 无法归档写满的联机重做日志，整个数据库停止接受新写入并进入挂起状态。
- **一分钟应急止血**（**严禁直接用 Linux `rm` 删除归档！**）：
  ```bash
  # 方案 A（首选）：若磁盘/ASM 仍有物理余量，1 秒在线调大 FRA 配额立即解除挂起！
  sqlplus / as sysdba <<'EOF'
  ALTER SYSTEM SET db_recovery_file_dest_size = 800G SCOPE = BOTH;
  EOF

  # 方案 B：若物理空间已满，通过 RMAN 备份并安全清理旧归档（若 DG 备库断开需先评估是否加 FORCE）
  rman target / <<'EOF'
  CROSSCHECK ARCHIVELOG ALL;
  DELETE NOPROMPT ARCHIVELOG ALL COMPLETED BEFORE 'SYSDATE - 1';
  EOF
  ```
- **长期根治**：排查为何归档激增（是否有人误跑无条件大表 `UPDATE`/大批量导数）及定时 RMAN 归档清理任务为何中断；将 FRA 有效使用率 `75%/88%` 纳入核心监控告警。

## 6. ORA-12514 / ORA-12541: 监听服务未识别 / 无监听程序

- **错误区分与根因**：
  - **`ORA-12541: TNS:no listener`**：目标主机 `1521` 端口根本没有监听进程存活，或被主机防火墙/安全组拦截。
  - **`ORA-12514: TNS:listener does not currently know of service requested`**：监听活着，但客户端请求的 `SERVICE_NAME` 尚未注册到该监听（常见于数据库实例宕机、PDB 未 `OPEN`、`LOCAL_LISTENER` 参数写错、或刚启动还未完成 `LREG` 动态注册）。
- **一分钟定位与止血**：
  ```bash
  # 1. 检查监听状态与已注册服务清单（确认目标 SERVICE_NAME 与 READY 状态）
  lsnrctl status
  lsnrctl services

  # 2. 若监听挂掉直接拉起；若是 PDB/实例未注册则强制触发 LREG 立即注册
  lsnrctl start
  sqlplus / as sysdba -S <<< "ALTER SYSTEM REGISTER; SELECT name, open_mode FROM v\$pdbs;"
  ```

## 7. ORA-00020: maximum number of processes exceeded（进程数打满）

- **本质根因**：并发连接数突破 `processes` 上限（常见于应用连接池泄漏、慢 SQL 引发雪崩导致前端请求堆积撑爆连接池、或僵尸空闲连接未回收），此时连常规 `sqlplus / as sysdba` 都会被拒绝连接！
- **一分钟应急止血（绝招：`-prelim` 预备连接绕过会话创建）**：
  ```bash
  # 1. 常规 sysdba 已连不上时，使用 OS 层先排查异常来源客户端或用 prelim 诊断
  ps -ef | grep LOCAL=NO | wc -l

  # 2. 若还能切入 sysdba，立即按客户端机器与程序定位连接泄漏元凶并批量清理 INACTIVE 僵尸会话
  sqlplus / as sysdba <<'EOF'
  SELECT machine, program, status, COUNT(*) AS cnt
  FROM   v$session WHERE type = 'USER'
  GROUP  BY machine, program, status ORDER BY cnt DESC FETCH FIRST 15 ROWS ONLY;
  EOF

  # 3. 极端情况无法登录且确认某非核心批量脚本泄漏数千连接，可在 OS 层精准清理其本地影子进程（严禁 kill ora_ 前缀后台进程！）
  # kill -9 <泄漏业务进程的 LOCAL=NO PID>
  ```
- **长期根治**：在应用侧强制设定合理连接池上限（`maxPoolSize`）与空闲超时；为人工账号 Profile 设置 `IDLE_TIME`；评估宿主机内存与 PGA 余量后合理调大 `processes`（重启生效）。

## 8. ORA-00600 / ORA-07445: Internal Error（内核致命断言/段错误）

- **本质根因**：Oracle 内核触发未预期内部断言失败（`ORA-00600 [arg1] [arg2]...`）或操作系统信号异常（`ORA-07445`，如 SIGSEGV）。常见诱因包括：**未打最新 RU 补丁的已知内核 Bug**、**存储静默坏块（Data Block Corruption）**、**表/索引元数据不一致**或 **OS 内存/硬件故障**。
- **标准应急 SOP（切忌盲目重启或乱改隐含参数！）**：
  1. **立即评估爆炸半径**：检查 `alert.log` 判断是仅单个用户会话报错（影响单条 SQL），还是后台核心进程（`PMON`/`LGWR`/`DBWn`/`SMON`）崩溃引发实例宕机（`ORA-00600` 伴随 `Instance terminated`）。
  2. **提取第一个参数 `[arg1]`**：例如 `[kcbz_check_objd_typ]` 或 `[kdBlkCheckError]` 指向物理/逻辑坏块，立即执行 `RMAN VALIDATE CHECK LOGICAL DATABASE` 或利用 ADG 自动坏块修复；若指向优化器 Bug（如 `[qctcte1]`/`[kkogb...]`），可通过 `SQL Patch` 改变该 SQL 执行计划快速规避。
  3. **利用 ADRCI 打包标准 IPS 诊断包提交 Oracle Support（MOS）**：
     ```bash
     adrci exec="set home diag/rdbms/prodcdb/prodcdb1; show incident -last 10"
     adrci exec="set home diag/rdbms/prodcdb/prodcdb1; ips pack incident <INCIDENT_ID> in /tmp"
     ```
  4. **长期根治**：保持季度跟进 Oracle **Release Update（RU）** 稳定补丁基线，绝大多数高频 `ORA-00600` 在新 RU 中已有官方修复。
