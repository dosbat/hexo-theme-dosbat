## 三种恢复模式与日志截断边界

![SQL Server 全量/差异/日志备份链与 PITR 恢复](/manual-assets/diagrams/sqlserver-backup-chain.svg)

SQL Server 的备份恢复能力与事务日志行为由数据库级属性 **恢复模式（Recovery Model）** 决定：

| 恢复模式 | 日志记录方式 | 是否支持事务日志备份与 PITR | 日志截断触发条件 | 生产适用场景 |
| :--- | :--- | :--- | :--- | :--- |
| **`FULL`（完整）** | 全部 DML/DDL 完整记录 | **支持（精确到秒级 PITR）** | 必须成功执行 `BACKUP LOG` 后才可截断复用 VLF | **所有核心生产 OLTP 库、Always On AG 强制要求** |
| **`BULK_LOGGED`（大容量日志）** | `BCP`/`BULK INSERT`/`SELECT INTO`/建索引采用最小日志记录 | 支持，但**包含大容量操作的日志段不支持精确 PITR**（只能还原到该日志末尾） | 同 `FULL`，需 `BACKUP LOG` | 仅在维护窗口导入亿级数据时临时切换，完成后立即切回 `FULL` 并做日志备份 |
| **`SIMPLE`（简单）** | 自动回收已提交事务日志 | **不支持**（仅能恢复到最近一次全备/差备点） | 每次 `CHECKPOINT` 后自动截断活动点之前的 VLF | 开发/测试环境、可随时重算的纯临时离线库 |

> 核心避坑：**新建数据库默认继承 `model` 库的 `FULL` 恢复模式**！如果线上库处于 `FULL` 模式却从未配置定时的 `BACKUP LOG` 作业，事务日志永远无法截断，最终必然触发 **Error 9002 撑爆磁盘**。

## 全量 / 差异 / 事务日志备份链与 LSN 原则

SQL Server 通过单调递增的 **LSN（Log Sequence Number，日志序列号）** 将各类备份严格串接成不可断裂的恢复链条：

- **完整备份（Full Backup）**：包含全部已分配数据页及备份期间的活跃日志，确立新的**差异基准点（Differential Base LSN）**。
- **差异备份（Differential Backup）**：仅备份自**最近一次常规全备**以来被修改过的数据区（依靠 DCM 位图页快速定位）。注意它是**累积型**的，恢复时只需“最新一次全备 + 最新一次差异备份”，无需中间历史差备。
- **事务日志备份（Transaction Log Backup）**：按时间顺序严密衔接 `FirstLSN` → `LastLSN`，是实现任意秒级 PITR 恢复与回收 `.ldf` 空间的唯一手段。
- **`COPY_ONLY` 备份防断链**：当研发或运维需要临时导出一份库给测试环境时，**必须加 `WITH COPY_ONLY`**！否则一次普通全备会悄悄重置差异基准 LSN，导致当晚的常规差异备份链全部失效。

```sql
-- 1. 生产标准全量备份：强制压缩、启用页校验和（CHECKSUM）并多条带并发提速
BACKUP DATABASE [OrderDB]
TO  DISK = N'\\NAS01\SQLBackup\OrderDB\Full\OrderDB_Full_20261210_01.bak',
    DISK = N'\\NAS01\SQLBackup\OrderDB\Full\OrderDB_Full_20261210_02.bak',
    DISK = N'\\NAS01\SQLBackup\OrderDB\Full\OrderDB_Full_20261210_03.bak',
    DISK = N'\\NAS01\SQLBackup\OrderDB\Full\OrderDB_Full_20261210_04.bak'
WITH COMPRESSION, CHECKSUM, STATS = 10, MAXTRANSFERSIZE = 4194304, BUFFERCOUNT = 64;

-- 2. 每日差异备份（加速恢复，大幅缩减需回放的日志个数）
BACKUP DATABASE [OrderDB]
TO DISK = N'\\NAS01\SQLBackup\OrderDB\Diff\OrderDB_Diff_20261210_2300.bak'
WITH DIFFERENTIAL, COMPRESSION, CHECKSUM, STATS = 10;

-- 3. 每 15 分钟事务日志备份（保障 RPO ≤ 15m 并定期截断释放 VLF）
BACKUP LOG [OrderDB]
TO DISK = N'\\NAS01\SQLBackup\OrderDB\Log\OrderDB_Log_20261210_1015.trn'
WITH COMPRESSION, CHECKSUM;

-- 4. 临时手工导出（严禁破坏生产差异基准链！）
BACKUP DATABASE [OrderDB]
TO DISK = N'E:\TempExport\OrderDB_Adhoc_CopyOnly.bak'
WITH COPY_ONLY, COMPRESSION, CHECKSUM;
```

## 误删数据 PITR（时间点恢复）标准 SOP

假设生产库 `OrderDB` 在 `2026-12-10 10:23:18` 被误执行了无 `WHERE` 条件的 `DELETE FROM dbo.Orders`。恢复目标：精准恢复至误操作前 3 秒（`10:23:15`），且不覆盖线上主库（先恢复为临时库 `OrderDB_Recovery` 核验并回灌数据）。

### 四步安全恢复流程

1. **立即执行尾日志备份（Tail-Log Backup）**：若主库尚存活或数据盘损坏但 `.ldf` 完好，先将自上次日志备份（`10:15`）到当前（`10:24`）的最后一段活动日志落盘保存。
2. **还原最新全量备份**（带 `NORECOVERY` + `MOVE` 重定向新物理路径，避免覆盖在线库文件）。
3. **还原最新差异备份**（带 `NORECOVERY`，跳过周日全备到昨晚之间的数十个旧日志）。
4. **按 LSN 顺序逐个还原日志备份**：前面文件均用 `NORECOVERY`，最后一个覆盖误删时刻的尾日志使用 `STOPAT` + `RECOVERY`。

```sql
-- 步骤 1：抓取尾日志备份（在线主库不中断业务直接做常规日志备份即可；若灾难挂库用 NO_TRUNCATE）
BACKUP LOG [OrderDB]
TO DISK = N'\\NAS01\SQLBackup\OrderDB\Log\OrderDB_Tail_20261210_1024.trn'
WITH COMPRESSION, CHECKSUM;

-- 步骤 2：还原周日全量备份为独立旁路库 OrderDB_Recovery
RESTORE DATABASE [OrderDB_Recovery]
FROM DISK = N'\\NAS01\SQLBackup\OrderDB\Full\OrderDB_Full_20261206_01.bak',
     DISK = N'\\NAS01\SQLBackup\OrderDB\Full\OrderDB_Full_20261206_02.bak',
     DISK = N'\\NAS01\SQLBackup\OrderDB\Full\OrderDB_Full_20261206_03.bak',
     DISK = N'\\NAS01\SQLBackup\OrderDB\Full\OrderDB_Full_20261206_04.bak'
WITH MOVE N'OrderDB'     TO N'F:\Recovery\OrderDB_Recovery.mdf',
     MOVE N'OrderDB_log' TO N'F:\Recovery\OrderDB_Recovery_log.ldf',
     NORECOVERY, STATS = 10;

-- 步骤 3：应用昨晚最新差异备份（大幅跳过中间日志）
RESTORE DATABASE [OrderDB_Recovery]
FROM DISK = N'\\NAS01\SQLBackup\OrderDB\Diff\OrderDB_Diff_20261209_2300.bak'
WITH NORECOVERY, STATS = 10;

-- 步骤 4：按序回放当日日志，并在尾日志精确卡在 10:23:15 完成 RECOVERY
RESTORE LOG [OrderDB_Recovery]
FROM DISK = N'\\NAS01\SQLBackup\OrderDB\Log\OrderDB_Log_20261210_1000.trn'
WITH NORECOVERY;

RESTORE LOG [OrderDB_Recovery]
FROM DISK = N'\\NAS01\SQLBackup\OrderDB\Log\OrderDB_Log_20261210_1015.trn'
WITH NORECOVERY;

RESTORE LOG [OrderDB_Recovery]
FROM DISK = N'\\NAS01\SQLBackup\OrderDB\Log\OrderDB_Tail_20261210_1024.trn'
WITH STOPAT = '2026-12-10T10:23:15', RECOVERY;
```

## 备份可用性验证与巡检脚本

“未经还原验证的备份等于没有备份。”除了在备份时加 `CHECKSUM` 与执行 `RESTORE VERIFYONLY` 校验头信息与校验和外，生产环境应每周自动在隔离测试实例执行真实还原并跑 `DBCC CHECKDB`：

```sql
-- 1. 快速检查近 48 小时内是否存在遗漏全备或日志备份超期的生产库
SELECT
    d.name AS db_name,
    d.recovery_model_desc,
    MAX(CASE WHEN b.type = 'D' THEN b.backup_finish_date END) AS last_full_backup,
    MAX(CASE WHEN b.type = 'I' THEN b.backup_finish_date END) AS last_diff_backup,
    MAX(CASE WHEN b.type = 'L' THEN b.backup_finish_date END) AS last_log_backup
FROM sys.databases AS d
LEFT JOIN msdb.dbo.backupset AS b ON d.name = b.database_name AND b.is_copy_only = 0
WHERE d.database_id > 4 AND d.state_desc = 'ONLINE'
GROUP BY d.name, d.recovery_model_desc
ORDER BY last_log_backup ASC;

-- 2. 校验备份集物理完整性（检测存储静默位翻转与校验和错误）
RESTORE VERIFYONLY
FROM DISK = N'\\NAS01\SQLBackup\OrderDB\Diff\OrderDB_Diff_20261209_2300.bak'
WITH CHECKSUM;
```

```powershell
# 使用 dbatools 每周自动随机抽检最新备份集在测试实例完成真实还原 + DBCC CHECKDB
Import-Module dbatools
Test-DbaLastBackup -SqlInstance 'SQL-PROD01' -Destination 'SQL-VERIFY01' `
    -Database 'OrderDB' -VerifyOnly:$false -MaxMB 512000 | Format-Table -AutoSize
```
