## RMAN 物理备份体系与增量策略

![Oracle RMAN 备份体系与 PITR 恢复流程](/manual-assets/diagrams/oracle-rman-recovery.svg)

**RMAN（Recovery Manager）** 是 Oracle 官方内置的块级物理热备与恢复引擎。相较传统用户管理热备或 `expdp` 逻辑导出，RMAN 具备**热备零停机、空块跳过（Unused Block Compression）、数据块静默坏块自动校验、增量块追踪（BCT）与精确到秒/SCN 的 PITR 恢复**五大核心优势。

生产环境最经典的 **周日 Level 0 + 工作日 Level 1 增量 + 高频归档备份** 体系对比如下：

| 备份类型 | 工作原理 | 耗时与容量特征 | 生产调度建议 |
| :--- | :--- | :--- | :--- |
| `Incremental Level 0` | 等价全量备份，但作为后续 Level 1 增量备份的基准起点（注意：纯 `FULL` 备份**不能**作为增量基准！） | 扫描并写出全部已用块，体积大 | 每周日凌晨业务低峰期执行 1 次（建议下沉至 ADG 备库） |
| `Level 1 Differential`（差异增量，默认） | 仅备份**自上一次 Level 0 或 Level 1 以来**变更过的数据块 | 备份速度快、单日体积小；恢复时需依次应用周一至故障日全部 L1 | 周一至周六凌晨执行（若恢复时间窗口严格，可选累积增量） |
| `Level 1 Cumulative`（累积增量） | 备份**自上一次 Level 0 以来**所有变更过的数据块 | 单次体积逐日递增，但恢复只需 L0 + 最新一份 L1 即可 | 适合对 RTO 极度敏感的核心库（最多 1 个 L0 + 1 个 L1） |
| `Archivelog Backup` | 备份所有尚未落盘保护的归档日志，配合 `DELETE INPUT` 安全释放 FRA | 高频增量，保障 RPO 最小化 | 每 15~60 分钟执行一次，确保任意故障点均可前滚至最新一秒 |

### 块变更追踪（Block Change Tracking, BCT）

默认执行 Level 1 增量备份时，RMAN 仍需全盘扫描整个数据库所有数据块以比对 SCN，对 10TB 大库而言耗时数小时。**生产环境必须开启 BCT**：由后台 `CTWR` 进程在小型二进制位图文件（约占总库容量 `1/30000`）中实时标记被修改的数据块，开启后 10TB 库的日常增量备份可从 3 小时骤降至 **5 分钟以内**！

```sql
-- 1. 开启与验证块变更追踪（单机放共享目录，RAC 必须放 ASM 共享磁盘组）
ALTER DATABASE ENABLE BLOCK CHANGE TRACKING USING FILE '+DATA/PRODCDB/bct_prodcdb.f' REUSE;
SELECT status, filename, ROUND(bytes / 1024 / 1024, 1) AS size_mb FROM v$block_change_tracking;
```

## 生产级 RMAN 持久化配置与备份脚本

生产库切忌每次在备份脚本里临时拼参数，应先通过 `CONFIGURE` 固化基线策略（写入控制文件与 Recovery Catalog），再以简洁脚本执行定时备份：

```bash
# 1. 初始化 RMAN 持久化生产基线配置
rman target / <<'EOF'
CONFIGURE RETENTION POLICY TO RECOVERY WINDOW OF 14 DAYS;
CONFIGURE BACKUP OPTIMIZATION ON;
CONFIGURE DEFAULT DEVICE TYPE TO DISK;
CONFIGURE CONTROLFILE AUTOBACKUP ON;
CONFIGURE CONTROLFILE AUTOBACKUP FORMAT FOR DEVICE TYPE DISK TO '/backup/rman/%F';
CONFIGURE DEVICE TYPE DISK PARALLELISM 4 BACKUP TYPE TO COMPRESSED BACKUPSET;
CONFIGURE COMPRESSION ALGORITHM 'MEDIUM';
CONFIGURE ARCHIVELOG DELETION POLICY TO APPLIED ON ALL STANDBY;
SHOW ALL;
EOF

# 2. 周日 Level 0 全量热备 + 归档日志 + 过期清理脚本（日常 Level 1 仅需将 LEVEL 0 改为 LEVEL 1）
rman target / log=/backup/logs/rman_l0_$(date +%F).log <<'EOF'
RUN {
  ALLOCATE CHANNEL c1 DEVICE TYPE DISK FORMAT '/backup/rman/L0_%d_%T_%U.bkp' MAXPIECESIZE 32G;
  ALLOCATE CHANNEL c2 DEVICE TYPE DISK FORMAT '/backup/rman/L0_%d_%T_%U.bkp' MAXPIECESIZE 32G;
  ALLOCATE CHANNEL c3 DEVICE TYPE DISK FORMAT '/backup/rman/L0_%d_%T_%U.bkp' MAXPIECESIZE 32G;
  ALLOCATE CHANNEL c4 DEVICE TYPE DISK FORMAT '/backup/rman/L0_%d_%T_%U.bkp' MAXPIECESIZE 32G;

  BACKUP AS COMPRESSED BACKUPSET INCREMENTAL LEVEL 0 DATABASE
    SECTION SIZE 16G
    PLUS ARCHIVELOG NOT BACKED UP 1 TIMES DELETE INPUT
    TAG 'WEEKLY_L0_FULL';

  BACKUP CURRENT CONTROLFILE FORMAT '/backup/rman/CTL_%d_%T_%U.bkp';
  BACKUP SPFILE FORMAT '/backup/rman/SPF_%d_%T_%U.bkp';

  CROSSCHECK BACKUP;
  CROSSCHECK ARCHIVELOG ALL;
  DELETE NOPROMPT EXPIRED BACKUP;
  DELETE NOPROMPT OBSOLETE;

  RELEASE CHANNEL c1; RELEASE CHANNEL c2; RELEASE CHANNEL c3; RELEASE CHANNEL c4;
}
EOF
```

> 关键细节：`SECTION SIZE 16G` 可将单个百 GB 级 Bigfile 数据文件切分为多个切片由多通道并行备份，避免单通道卡在最大文件上拖慢整体进度；在 Data Guard 环境中主库务必设置 `CONFIGURE ARCHIVELOG DELETION POLICY TO APPLIED ON ALL STANDBY`，防止尚未同步到备库的归档日志被提前删除引发 Archive Gap。

## 灾难恢复：完全恢复、PITR 与 PDB 单库恢复

### 1. 不完全恢复（PITR 时间点恢复）实战

当线上遭遇误操作（如未加 `WHERE` 条件的 `DELETE/TRUNCATE` 或误删表），且无法使用 Flashback 时，执行基于时间点的不完全恢复（**强烈建议先在独立异机演练/恢复后通过 `expdp` 抽回误删表，严禁直接覆盖正在运行的其他正常业务表！**）：

```bash
rman target / <<'EOF'
STARTUP MOUNT;
RUN {
  SET UNTIL TIME "TO_DATE('2026-04-10 14:25:00', 'YYYY-MM-DD HH24:MI:SS')";
  ALLOCATE CHANNEL c1 DEVICE TYPE DISK;
  ALLOCATE CHANNEL c2 DEVICE TYPE DISK;
  RESTORE DATABASE;
  RECOVER DATABASE;
}
-- 不完全恢复结束后必须使用 RESETLOGS 打开，并立即执行一次全新的 Level 0 基准备份！
ALTER DATABASE OPEN RESETLOGS;
EOF
```

### 2. Oracle 19c+ PDB 级在线单独 PITR（不影响同 CDB 其他租户）

传统不完全恢复会导致整个数据库停机回退，而在多租户架构下，RMAN 可借助临时辅助实例（Auxiliary Instance）单独对单个受损 PDB 执行精准时间点恢复，**同 CDB 内其他业务 PDB 全程照常对外提供服务**：

```bash
rman target / <<'EOF'
RUN {
  ALTER PLUGGABLE DATABASE pdb_order CLOSE IMMEDIATE;
  SET UNTIL TIME "TO_DATE('2026-04-10 14:25:00', 'YYYY-MM-DD HH24:MI:SS')";
  RESTORE PLUGGABLE DATABASE pdb_order;
  RECOVER PLUGGABLE DATABASE pdb_order AUXILIARY DESTINATION '/u01/aux_pitr';
  ALTER PLUGGABLE DATABASE pdb_order OPEN RESETLOGS;
}
EOF
```

### 3. Flashback 闪回家族秒级止血（优先于 RMAN 恢复）

对于刚发生的误删，优先排查是否能通过闪回技术秒级无痛找回：

- **闪回查询（Flashback Query，基于 Undo）**：`SELECT * FROM app_orders AS OF TIMESTAMP SYSTIMESTAMP - INTERVAL '15' MINUTE WHERE order_id = 1001;` —— 最轻量的单表/多行精准找回。
- **闪回删除（Flashback Drop，基于 Recycle Bin）**：误 `DROP TABLE`（未加 `PURGE`）后一键还原：`FLASHBACK TABLE app_orders TO BEFORE DROP;`。
- **闪回数据库（Flashback Database，基于 FRA 闪回日志）**：适合重大发版失败或 DG `Failover` 后原主库快速 `REINSTATE`，几分钟即可把 TB 级库整体回退至变更前保底点（需提前 `CREATE RESTORE POINT before_release GUARANTEE FLASHBACK DATABASE;`）。

## 备份有效性验证与常见误区

1. **未做过恢复验证的备份等于没有备份**：定时备份脚本必须配合周期性校验与季度异机恢复演练；日常可在备份完成后通过轻量只读验证检测坏块与备份集完整性：
   ```bash
   rman target / cmdfile=- <<'EOF'
   RESTORE DATABASE VALIDATE CHECK LOGICAL;
   VALIDATE RECOVERY AREA;
   EOF
   ```
2. **手工在 Linux `rm -f` 删除归档日志**：直接操作系统删除归档会导致控制文件/FRA 记录与磁盘脱节，仍会触发 `ORA-00257` 挂库！清理归档必须始终通过 RMAN（`DELETE ARCHIVELOG ALL COMPLETED BEFORE 'SYSDATE-2';`），若已被误删则须立即执行 `CROSSCHECK ARCHIVELOG ALL; DELETE NOPROMPT EXPIRED ARCHIVELOG ALL;` 同步元数据。
3. **开启压缩与加密忽略许可边界**：RMAN `BASIC` 免费自带压缩算法无需额外许可，但 `LOW / MEDIUM / HIGH` 高级压缩需 **Advanced Compression** 选件，透明备份加密（`CONFIGURE ENCRYPTION FOR DATABASE ON`）需 **Advanced Security (ASO)** 选件，生产配置前需先确认企业授权合规。
