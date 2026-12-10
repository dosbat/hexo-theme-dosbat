## 生产 SPFILE 核心参数调优基线（32C / 128G 模板）

Oracle 生产环境强制使用二进制 **SPFILE**（禁止仅依赖手工 PFILE 启动），任何变更均可实时持久化并记录至控制文件备份。针对一台专用 **32 核 / 128GB 内存 Linux 宿主机**上的 Oracle 19c/23ai 核心 OLTP 实例，推荐分配约 `75%` 物理内存（`80G SGA + 16G PGA = 96G`，预留 `32G` 给 OS 内核、文件系统缓存及进程栈）：

```sql
-- 1. 内存管理：强制采用 ASMM（禁用 AMM）+ Linux HugePages 锁页
ALTER SYSTEM SET memory_target = 0 SCOPE = SPFILE;
ALTER SYSTEM SET memory_max_target = 0 SCOPE = SPFILE;
ALTER SYSTEM SET sga_max_size = 80G SCOPE = SPFILE;
ALTER SYSTEM SET sga_target = 80G SCOPE = SPFILE;
ALTER SYSTEM SET use_large_pages = 'ONLY' SCOPE = SPFILE;       -- 强制启动校验 HugePages，防静默回落 4K 小页！
ALTER SYSTEM SET pga_aggregate_target = 16G SCOPE = BOTH;
ALTER SYSTEM SET pga_aggregate_limit = 24G SCOPE = BOTH;        -- 硬上限防止异常 SQL 耗尽内存触发 Linux OOM

-- 2. 连接并发与游标容量（sessions 与 transactions 由 processes 自动派生）
ALTER SYSTEM SET processes = 3000 SCOPE = SPFILE;
ALTER SYSTEM SET open_cursors = 1000 SCOPE = BOTH;              -- 每会话最大打开游标，防 Java 连接池报 ORA-01000
ALTER SYSTEM SET session_cached_cursors = 200 SCOPE = SPFILE;   -- 加速软软解析，降低 library cache mutex 竞争

-- 3. I/O、持久化与恢复时长控制
ALTER SYSTEM SET filesystemio_options = 'SETALL' SCOPE = SPFILE; -- 文件系统同时开启 Direct I/O + Async I/O（ASM 自动启用）
ALTER SYSTEM SET disk_asynch_io = TRUE SCOPE = SPFILE;
ALTER SYSTEM SET db_writer_processes = 4 SCOPE = SPFILE;         -- 通常取 CPU/8，满足高并发刷脏吞吐
ALTER SYSTEM SET fast_start_mttr_target = 300 SCOPE = BOTH;      -- 将异常宕机后的实例恢复时间目标控制在 5 分钟内
ALTER SYSTEM SET undo_retention = 1800 SCOPE = BOTH;             -- 延长 Undo 保留至 30 分钟，降低 ORA-01555 风险

-- 4. 归档、恢复区与稳定性防坑参数
ALTER SYSTEM SET db_recovery_file_dest_size = 500G SCOPE = BOTH;
ALTER SYSTEM SET recyclebin = 'ON' SCOPE = SPFILE;               -- 保留回收站防止误 DROP 表
ALTER SYSTEM SET deferred_segment_creation = TRUE SCOPE = BOTH;
ALTER SYSTEM SET sec_case_sensitive_logon = TRUE SCOPE = BOTH;
ALTER SYSTEM SET optimizer_adaptive_plans = TRUE SCOPE = BOTH;
ALTER SYSTEM SET optimizer_adaptive_statistics = FALSE SCOPE = BOTH; -- 19c 默认 FALSE，避免动态统计反馈引发执行计划震荡

-- 5. 每次重大调参前务必导出文本备份 PFILE 作为秒级回退锚点！
CREATE PFILE='/u01/app/oracle/backup/initprodcdb_20260410.ora' FROM SPFILE;
```

### 配套 Linux HugePages 与内核参数基线（`/etc/sysctl.conf`）

开启 HugePages 是 Linux 上运行大内存 Oracle 最关键的底层优化：**80GB SGA 使用默认 4KB 页时，每个连接进程需维护高达 160MB 页表，2000 个连接仅页表就会吞噬 300GB+ 内存瞬间把机器打死**；启用 2MB HugePages 后页表开销缩减 512 倍，总计仅需几十 MB！

```ini
# /etc/sysctl.d/99-oracle-prod.conf
# HugePages 数量 = ceil(SGA_MB / 2) + 额外余量（80G SGA = 40960 页，预留至 41500 页）
vm.nr_hugepages = 41500
vm.swappiness = 1
vm.dirty_background_ratio = 3
vm.dirty_ratio = 15
vm.min_free_kbytes = 524288
kernel.shmmax = 103079215104
kernel.shmall = 25165824
kernel.sem = 250 32000 100 128
fs.aio-max-nr = 3145728
fs.file-max = 6815744
net.core.rmem_max = 4194304
net.core.wmem_max = 4194304
```

> 关键要求：必须在 `/etc/grub2.cfg`（内核启动参数）中彻底关闭透明大页 **`transparent_hugepage=never`**！THP 的内存碎片整理（`khugepaged`）会导致 Oracle 进程产生百毫秒级不可预测卡顿，Oracle 官方明确要求生产禁用 THP 而使用静态标准 HugePages。

## Profile 安全基线与最小权限分权

Oracle 默认 `DEFAULT` Profile 设置了 `PASSWORD_LIFE_TIME = 180`，极易造成上线半年后半夜应用密码突然过期（`ORA-28001`）引发全站宕机！生产环境必须将**应用服务账号**与**人工运维账号**拆分为独立 Profile 管理：

```sql
-- 1. 创建应用账号专属 Profile（密码永不过期防半夜业务雪崩，但限制爆破与空连接）
CREATE PROFILE prof_app_service LIMIT
  FAILED_LOGIN_ATTEMPTS     10
  PASSWORD_LOCK_TIME        1/24           -- 爆破锁 1 小时
  PASSWORD_LIFE_TIME        UNLIMITED      -- 应用账号由秘钥管理系统定期灰度轮换，禁自动到期锁死
  PASSWORD_GRACE_TIME       7
  IDLE_TIME                 UNLIMITED
  SESSIONS_PER_USER         500;

-- 2. 创建人工 DBA/只读排查账号专属 Profile（强制 90 天改密、复杂度校验与 30 分钟空闲断开）
CREATE PROFILE prof_human_ops LIMIT
  FAILED_LOGIN_ATTEMPTS     5
  PASSWORD_LOCK_TIME        1
  PASSWORD_LIFE_TIME        90
  PASSWORD_REUSE_TIME       365
  PASSWORD_REUSE_MAX        5
  PASSWORD_VERIFY_FUNCTION  ora12c_strong_verify_function
  IDLE_TIME                 30;

-- 3. 最小权限原则：严禁给业务账号授予 DBA / UNLIMITED TABLESPACE / ANY 类高危系统权限！
CREATE USER app_order_rw IDENTIFIED BY "Ord#Srv_2026!Qx"
  DEFAULT TABLESPACE app_data_ts
  TEMPORARY TABLESPACE temp
  QUOTA 200G ON app_data_ts
  QUOTA 80G  ON app_idx_ts
  PROFILE prof_app_service;

GRANT CREATE SESSION, CREATE TABLE, CREATE SEQUENCE, CREATE VIEW, CREATE PROCEDURE TO app_order_rw;

-- 只读排查账号仅授予最小 SELECT 角色
CREATE ROLE role_order_ro;
GRANT CREATE SESSION TO role_order_ro;
GRANT SELECT ON app_order_rw.app_orders TO role_order_ro;
```

## 统一审计（Unified Auditing）与 TDE 静态加密

Oracle 12c/19c/23ai 全面推荐使用 **Unified Auditing** 替代传统零散审计，将数据库审计、RMAN、Data Pump 与 OLS 日志统一高性能异步写入 `AUDSYS.UNIFIED_AUDIT_TRAIL`（内存中先入队列，大幅降低磁盘写锁）：

```sql
-- 1. 确认当前数据库是否已启用纯统一审计模式（VALUE = TRUE）
SELECT parameter, value FROM v$option WHERE parameter = 'Unified Auditing';

-- 2. 创建高危操作与特权变更审计策略（不审计普通高频 SELECT，防审计日志撑爆 SYSAUX！）
CREATE AUDIT POLICY pol_prod_security
  PRIVILEGES CREATE USER, DROP USER, ALTER USER, GRANT ANY PRIVILEGE, ALTER SYSTEM
  ACTIONS DROP TABLE, TRUNCATE TABLE, ALTER TABLE, LOGON;

AUDIT POLICY pol_prod_security EXCEPT app_order_rw; -- 排除合法高频应用连接风暴，只审人工及异常登录
AUDIT POLICY pol_prod_security WHENEVER NOT SUCCESSFUL; -- 必审所有失败登录与越权尝试！

-- 3. 定期清理 90 天前的统一审计归档（避免 AUDSYS 撑满 SYSAUX 表空间）
BEGIN
  DBMS_AUDIT_MGMT.SET_LAST_ARCHIVE_TIMESTAMP(
    audit_trail_type  => DBMS_AUDIT_MGMT.AUDIT_TRAIL_UNIFIED,
    last_archive_time => SYSTIMESTAMP - INTERVAL '90' DAY
  );
  DBMS_AUDIT_MGMT.CLEAN_AUDIT_TRAIL(
    audit_trail_type        => DBMS_AUDIT_MGMT.AUDIT_TRAIL_UNIFIED,
    use_last_arch_timestamp => TRUE
  );
END;
/
```

针对金融/政务等强合规落盘加密需求，启用 **TDE（Transparent Data Encryption）** 对敏感业务表空间执行 AES-256 透明加密（应用代码零改造，依赖硬件 AES-NI 指令集性能损耗 `< 3%`），且必须妥善备份 Auto-Login Keystore（`cwallet.sso` / `ewallet.p12`）至异地安全介质。

## 常见误区与安全基线检查

1. **监听未开启 `ADMIN_RESTRICTIONS_LISTENER = ON` 或缺少白名单**：在 `sqlnet.ora` 中配置 `TCP.VALIDNODE_CHECKING = YES` 与 `TCP.INVITED_NODES = (10.10.1.0/24, ...)`，从网络层拦截非法来源 IP 直连 `1521` 端口；并限制 `REMOTE_LOGIN_PASSWORDFILE = EXCLUSIVE` 防止未授权远程 `SYSDBA` 登录。
2. **线上遗留 `PUBLIC` 默认高危执行权限**：按 CIS Oracle 19c 安全基准，应撤销 `PUBLIC` 对 `UTL_FILE`、`UTL_HTTP`、`UTL_TCP`、`UTL_SMTP`、`DBMS_RANDOM` 等网络/文件包的默认执行权限，防止 SQL 注入被直接提权执行 SSRF 或读取操作系统文件。
3. **动态修改 `SPFILE` 误用 `SCOPE=MEMORY` 导致下次重启回退**：在线上应急调大 `open_cursors`、`pga_aggregate_target` 或 `db_recovery_file_dest_size` 时务必加 `SCOPE=BOTH`，避免数月后机器重启故障神秘复现。
