## 备份体系选型：逻辑备份 vs 物理备份 vs pgBackRest

![PostgreSQL pgBackRest 全量/增量热备与 PITR 恢复](/manual-assets/diagrams/pg-backup-pitr.svg)

生产级 PostgreSQL 灾备必须同时覆盖两类事故：**硬件/机房损毁（依赖物理全量 + 持续 WAL 归档）** 与 **人为误删表/误 `UPDATE` 无 `WHERE`（依赖 PITR 任意时间点精确回滚）**。不同备份工具的能力边界如下：

| 备份工具 | 备份类型 | 支持 PITR | 并行与增量 | 典型生产适用场景 |
| :--- | :--- | :--- | :--- | :--- |
| `pg_dump` / `pg_dumpall` | 逻辑 SQL / 自定义压缩格式 | 不支持 | 目录格式 `-Fd -j N` 支持并行 | 小型库（< 50GB）、单表迁移、跨大版本升级、发版前核心配置表快速快照 |
| `pg_basebackup` | 原生在线物理全量/增量（PG 17 原生支持块级增量！） | 配合 `archive_command` 支持 | 单流为主，基础压缩 | 快速搭建新物理备库、中小型集群简易物理热备 |
| **pgBackRest**（生产首选） | 工业级物理热备 + WAL 归档仓库 | **原生完整支持（含并行回放与 Delta 恢复）** | **多进程并发、全量/差异/增量、S3/OSS 加密压缩** | 百 GB 至数十 TB 生产核心集群唯一推荐企业级方案 |

## `pg_dump` 与 `pg_basebackup` 实战速查

```bash
# 1. pg_dump 目录格式并行逻辑导出（4 并发 + zstd 压缩，PG 16+ 原生支持 zstd）
pg_dump -h 10.0.1.12 -U backup_user -d appdb \
  -Fd -j 4 --compress=zstd:3 \
  -f /backup/logical/appdb_20260601_dir

# 对应并行恢复（指定单表可用 -t public.orders 精准抽取！）
pg_restore -h 10.0.1.20 -U postgres -d appdb_restore \
  -j 4 --no-owner --role=app_owner \
  /backup/logical/appdb_20260601_dir

# 2. pg_basebackup 在线物理热备（内置 WAL 流，含清单校验；PG 17 可加 --incremental=manifest 做块级增量）
pg_basebackup -h 10.0.1.11 -U replicator -D /backup/base/20260601 \
  -Ft -X stream --compress=server-zstd:3 --checkpoint=fast --progress
```

> 提示：PG 17 原生推出 **`summarize_wal = on` + `pg_basebackup --incremental` + `pg_combinebackup`**，终于让原生工具具备了按 8KB 变更页做物理增量热备的能力；但在多仓库异地 S3 归档、并行 WAL 拉取（`archive-get-queue-max`）、备份保留策略与校验自动化方面，**pgBackRest** 仍是生产主力。

## pgBackRest 全量 / 差异 / 增量热备与 S3 归档实战

pgBackRest 支持三大备份层级：
- **`full`（全量备份）**：备份整个集群数据目录（如每周日凌晨执行）。
- **`diff`（差异备份）**：仅备份自**最近一次全量备份**以来发生变化的文件/块（如每晚执行，恢复只需 `1 Full + 1 Diff`）。
- **`incr`（增量备份）**：仅备份自**上次任意备份（Full/Diff/Incr）**以来的变更（适合超大库每日高效备份，依赖前序链条完整）。

```ini
# /etc/pgbackrest/pgbackrest.conf — 生产 S3 对象存储加密 + 备库分流备份基线
[global]
repo1-type=s3
repo1-s3-bucket=prod-pg-backups
repo1-s3-endpoint=s3.cn-north-1.amazonaws.com.cn
repo1-s3-region=cn-north-1
repo1-s3-key=AKIAXXXXXXXXXXXX
repo1-s3-key-secret=SECRETXXXXXXXXXX
repo1-path=/pgbackrest/prod-pg16
repo1-cipher-type=aes-256-cbc              # 静态加密保护云端备份集
repo1-cipher-pass=LongRandomCipherPassphrase!2026
repo1-retention-full=4                     # 保留最近 4 份周全备（覆盖 28 天任意秒 PITR 窗口）
repo1-retention-diff=7
compress-type=zst                          # 高压缩比极低 CPU 开销
compress-level=3
process-max=4                              # 4 进程并发压缩传输
start-fast=y                               # 立即触发快速 Checkpoint 启动备份，避免长时间干等
archive-async=y                            # 异步 WAL 推送与拉取，大幅提升高写入吞吐与 PITR 恢复速度
spool-path=/var/spool/pgbackrest
log-level-console=info

[prod-pg16]
pg1-path=/var/lib/postgresql/16/data
pg1-port=5432
# 可选：从热备库抽取数据文件降低主库 IO 压力（主库仅需做 checkpoint 与归档 WAL）
# backup-standby=y
# pg2-host=10.0.1.12
# pg2-path=/var/lib/postgresql/16/data
```

```ini
# 主库 postgresql.conf — 对接 pgBackRest 连续 WAL 归档
archive_mode = on
archive_command = 'pgbackrest --stanza=prod-pg16 archive-push %p'
archive_timeout = 300                      # 即使低流量时段也强制每 5 分钟切一次 WAL 归档，封顶 RPO <= 5min
```

```bash
# 1. 初始化 Stanza 仓库并校验主库配置与归档连通性（务必跑通 check！）
sudo -u postgres pgbackrest --stanza=prod-pg16 stanza-create
sudo -u postgres pgbackrest --stanza=prod-pg16 check

# 2. 手动或 Crontab 调度执行全量 / 差异 / 增量备份
sudo -u postgres pgbackrest --stanza=prod-pg16 --type=full backup
sudo -u postgres pgbackrest --stanza=prod-pg16 --type=diff backup
sudo -u postgres pgbackrest --stanza=prod-pg16 --type=incr backup

# 3. 巡检当前有效备份集、恢复起止 WAL 区间与仓库大小
sudo -u postgres pgbackrest --stanza=prod-pg16 info
```

## PITR（任意时间点恢复）误删表标准演练 SOP

假设研发于 `2026-06-01 14:32:18+08` 误执行了 `DROP TABLE public.orders;` 或无条件 `UPDATE`，我们需要**在一台独立的临时恢复实例上**将数据精确恢复到事故前 8 秒（`14:32:10+08`），提取丢失表数据后回灌生产，**绝不直接覆盖现网运行中的主库！**

```bash
# 步骤 1：在隔离恢复节点确保 PostgreSQL 已停止，利用 --delta 快速增量还原数据目录
systemctl stop postgresql@16-main

sudo -u postgres pgbackrest --stanza=prod-pg16 \
  --delta \
  --type=time \
  --target="2026-06-01 14:32:10+08" \
  --target-action=promote \
  restore

# pgBackRest 会自动在数据目录生成 recovery.signal 并写入 postgresql.auto.conf：
# restore_command = 'pgbackrest --stanza=prod-pg16 archive-get %f "%p"'
# recovery_target_time = '2026-06-01 14:32:10+08'
# recovery_target_action = 'promote'   # 如需先人工核对数据再决定是否晋升，请改为 pause！

# 步骤 2：启动恢复节点（切记在 postgresql.auto.conf 中关闭 archive_mode=off，避免污染线上归档仓库！）
echo "archive_mode = off" >> /var/lib/postgresql/16/data/postgresql.auto.conf
systemctl start postgresql@16-main

# 步骤 3：盯紧 PostgreSQL 日志确认达到目标时间点并进入读写状态
tail -f /var/log/postgresql/postgresql-16-main.log
# 预期关键日志：recovery stopping before commit of transaction ..., time 2026-06-01 14:32:10.xxx+08
# 预期关键日志：database system is ready to accept connections

# 步骤 4：核对误删表数据完整性，导出单表并回灌生产主库
pg_dump -h 127.0.0.1 -U postgres -d appdb -t public.orders -Fc -f /tmp/orders_recovered.dump
pg_restore -h 10.0.1.11 -U postgres -d appdb /tmp/orders_recovered.dump
```

> 进阶技巧：若不确定精确到秒的误操作时间，先以 `--target-action=pause` 启动后，结合日志与查询核对数据，确认无误再执行 `SELECT pg_wal_replay_resume();` 或直接导出；切忌在恢复节点保留生产 `archive_command`，否则恢复后的新时间线（Timeline + 1）WAL 会写回生产备份仓库造成混乱。

## 常见误区与巡检要点

1. **有备份但从不演练恢复（“薛定谔的备份”）**：WAL 归档断链、对象存储 KMS 密钥失效或密码忘记录往往在真出事故时才暴露。生产应通过定时 CI/Cron 任务**每周自动在隔离容器/测试机执行一次 `pgbackrest verify` 与随机时间点 PITR 冒烟恢复**，并校验核心表行数。
2. **只做 `pg_dump` 漏备全局角色与表空间权限**：`pg_dump` 仅导出单个数据库内部对象，**不包含 `CREATE ROLE` 账号密码与 `TABLESPACE` 定义**！逻辑备份策略必须配套每日执行一次 `pg_dumpall --globals-only > globals.sql`。
3. **把逻辑备份 `pg_dump` 当作热备跑在高峰期主库**：`pg_dump` 全程持有单一快照（Repeatable Read 事务），对百 GB 库导出可能耗时数小时，期间主库 `VACUUM` 彻底停滞、表极速膨胀；逻辑导出务必指向**延迟/专用只读备库**并限制 I/O。
