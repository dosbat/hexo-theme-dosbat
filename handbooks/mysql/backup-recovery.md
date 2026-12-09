## 生产备份架构与从库隔离策略

![MySQL XtraBackup 全量增量热备与 Binlog PITR 时间点恢复链路](/manual-assets/diagrams/mysql-backup-pitr.svg)

备份是容灾的最后一道防线，但**备份本身会产生巨大的顺序磁盘读与 CPU 压缩开销**。生产环境必须遵循以下三条备份铁律：

1. **严禁在主库直接跑全量备份**：专门划出一台**延迟从库**或**专用备份从库**执行每日全量与定时增量备份，彻底隔离备份 I/O 对线上读写 QPS 的干扰。
2. **数据备份与 Binlog 归档双轨留存**：仅有每日全量备份，宕机或误删时最多会损失 24 小时数据；必须同时将主库的 `Binlog` 实时或准实时同步归档到独立对象存储（如 S3/OSS）或备份服务器，才能支撑秒级 **PITR（时间点恢复）**。
3. **3-2-1 容灾基线**：至少保留 `3` 份数据副本，存储在 `2` 种不同介质上，其中 `1` 份存放在异地机房或冷存储中；全量保留 7~30 天，核心财务数据按合规要求留存更久。

## 一致性逻辑备份：`mysqldump` 与 `mydumper`

逻辑备份导出可读 SQL 或 CSV 文本，适合 **50GB 以下中小库、跨大版本迁移（如 5.7 -> 8.0）或单表级快速提取**。

### `mysqldump` 生产标准无锁一致性命令

```bash
# InnoDB 生产标准一致性热备（不锁业务表写操作，记录准确 Binlog 位点与 GTID）
mysqldump \
  --defaults-extra-file=/etc/mysql/backup.cnf \
  --single-transaction \
  --master-data=2 \
  --set-gtid-purged=OFF \
  --routines --triggers --events \
  --hex-blob \
  --quick \
  --databases app_core app_order \
  | gzip -1 > /backup/logical/app_full_$(date +%F_%H%M).sql.gz
```

关键参数拆解与避坑说明：
- `--single-transaction`：导出前先开启 `REPEATABLE READ` 事务快照，对 InnoDB 表实现**热备不锁表**（注意：备份期间若有 DDL 变更仍会与快照冲突报错，因此应在低峰避开变更窗口）。
- `--master-data=2`：在备份文件头部以注释形式写入快照瞬间对应的 `CHANGE MASTER TO MASTER_LOG_FILE=..., MASTER_LOG_POS=...` 位点（注：MySQL 8.0.26+ 对应新参数 `--source-data=2`），用于搭建新从库或衔接 Binlog 做 PITR。
- `--set-gtid-purged=OFF`：当仅用于单库导入测试环境或避免覆盖目标实例已有 `gtid_purged` 集合时使用；若用于**重建完整从库**则应改为 `--set-gtid-purged=ON`（或 `AUTO`）。
- `--quick`：逐行流式读取而非把整张大表缓存到内存，防止导出进程 OOM。

### `mydumper` / `myloader` 多线程高速逻辑备

`mysqldump` 单线程导出与单线程恢复在几十 GB 数据量下耗时长达数小时；开源工具 `mydumper` 按表和主键分块并发导出，速度可提升 `5~10` 倍：

```bash
# 8 线程并发导出并按 500MB 分片压缩，自动在 metadata 文件记录 Binlog 位点与 GTID
mydumper \
  -h 10.0.10.13 -u backup_user -p 'BackupPass#2026' \
  -B app_core \
  -t 8 -c -F 500 \
  --trx-consistency-only \
  -o /backup/mydumper/app_core_20261209

# 8 线程并行导入恢复
myloader \
  -h 10.0.10.20 -u root -p 'TargetPass#2026' \
  -t 8 -o -d /backup/mydumper/app_core_20261209
```

## 物理在线热备：Percona XtraBackup 全量 + 增量

对于 **100GB ~ 数 TB 级核心大库**，逻辑恢复重放 SQL 耗时过长，必须采用 **Percona XtraBackup（MySQL 8.0 对应 XtraBackup 8.0，需与小版本号匹配）** 进行物理页级在线热备。其核心原理是一边直接拷贝 `.ibd` 数据文件，一边由后台线程持续捕获拷贝期间新生成的 `Redo Log`，最终恢复时通过 `--prepare` 重演 Redo 并回滚未提交事务，使所有数据文件回到一致点。

```bash
# 1. 周日全量物理热备（开启 4 线程并行 + zstd 流式压缩）
xtrabackup --backup \
  --user=backup_user --password='BackupPass#2026' \
  --parallel=4 --compress --compress-threads=4 \
  --target-dir=/backup/xtra/full_20261206

# 2. 周一基于周日全量的增量物理热备（仅拷贝 LSN 之后变动的数据页）
xtrabackup --backup \
  --user=backup_user --password='BackupPass#2026' \
  --parallel=4 --compress --compress-threads=4 \
  --incremental-basedir=/backup/xtra/full_20261206 \
  --target-dir=/backup/xtra/inc_20261207
```

### 全量 + 增量完整还原流程

```bash
# 步骤 1：解压全量与增量目录
xtrabackup --decompress --parallel=4 --target-dir=/backup/xtra/full_20261206
xtrabackup --decompress --parallel=4 --target-dir=/backup/xtra/inc_20261207

# 步骤 2：先对全量目录执行 --apply-log-only（切勿回滚未提交事务，否则无法合并增量！）
xtrabackup --prepare --apply-log-only --target-dir=/backup/xtra/full_20261206

# 步骤 3：将增量合并进全量目录（最后一个增量包去掉 --apply-log-only 完成最终回滚）
xtrabackup --prepare \
  --target-dir=/backup/xtra/full_20261206 \
  --incremental-dir=/backup/xtra/inc_20261207

# 步骤 4：停掉目标空实例并清空 datadir，拷回物理文件并修正属主后拉起
systemctl stop mysqld
rm -rf /data/mysql/data/*
xtrabackup --copy-back --target-dir=/backup/xtra/full_20261206
chown -R mysql:mysql /data/mysql/data
systemctl start mysqld
```

> 关键信息核对：XtraBackup 备份完成后会在备份目录生成 **`xtrabackup_binlog_info`**，里面精准记录了该物理快照对应的 `Binlog 文件名`、`Position` 与 `GTID 集合`，是下一步衔接 Binlog 恢复的唯一起点。

## PITR 时间点恢复：误 `DROP` / `DELETE` 应急演练

假设生产环境 `2026-12-09 14:23:18` 发生误操作 `DROP TABLE app_core.orders;` 或不带 `WHERE` 条件的 `DELETE FROM orders;`，完整无损恢复流程如下（**切忌直接在故障主库原地覆盖，先在临时恢复实例还原校验后再导回**）：

```bash
# 1. 在隔离的临时恢复机上，还原最近一次完整物理/逻辑全量备份（假设快照点为 03:00，GTID 终点见 xtrabackup_binlog_info）
#    先读取全量备份的 binlog 位点：
cat /backup/xtra/full_20261209/xtrabackup_binlog_info
# 输出示例：mysql-bin.000142   48291032   3e11fa47-71ca-11f1-9e33-000c29a1b2c3:1-589201

# 2. 在归档 Binlog 中精准定位误操作对应的精确 GTID 或 Position
mysqlbinlog --no-defaults --base64-output=DECODE-ROWS -vv \
  --start-datetime="2026-12-09 14:22:00" \
  --stop-datetime="2026-12-09 14:25:00" \
  /backup/binlog/mysql-bin.000145 | grep -C 8 -i "DROP TABLE"

# 假设查到误 DROP 的精确 GTID 为 3e11fa47-71ca-11f1-9e33-000c29a1b2c3:612405
# 3. 导出从全量快照点到误删之后的所有增量 Binlog，同时精准剔除误操作那条 GTID！
mysqlbinlog --no-defaults \
  --exclude-gtids="3e11fa47-71ca-11f1-9e33-000c29a1b2c3:1-589201,3e11fa47-71ca-11f1-9e33-000c29a1b2c3:612405" \
  /backup/binlog/mysql-bin.000142 \
  /backup/binlog/mysql-bin.000143 \
  /backup/binlog/mysql-bin.000144 \
  /backup/binlog/mysql-bin.000145 > /tmp/pitr_replay.sql

# 4. 在临时恢复机回放增量日志（跳过本机记录新 binlog 加速导入）
mysql -u root -p -e "SET SESSION sql_log_bin=0; SOURCE /tmp/pitr_replay.sql;"
```

若仅是误 `DELETE`/`UPDATE` 单张表，且开启了 `binlog_format=ROW` 与 `binlog_row_image=FULL`，也可在确认无后续并发覆盖的前提下，使用 **`binlog2sql --flashback`** 直接把对应事务区间内的 `DELETE` 反转为 `INSERT` 语句快速闪回，将 RTO 从小时级压缩至分钟级。

## 定期恢复演练规范（没有演练过的备份等于没有备份）

- **自动化抽检恢复**：每周通过定时任务将核心库的最新物理备份自动拉起到隔离沙箱实例，执行 `CHECK TABLE` 与行数/校验和抽样比对，验证通过才标记备份有效。
- **监控备份任务本身**：对备份脚本的退出码、备份文件大小环比骤降（如比前一天小 30% 以上）及备份耗时超长均配置告警，杜绝“静音失败”。
- **季度真刀真枪演练**：每季度模拟一次误删表 PITR 演练并实测真实 RTO，记录瓶颈（如解压慢、跨机房拉包带宽低）并持续优化预案。
