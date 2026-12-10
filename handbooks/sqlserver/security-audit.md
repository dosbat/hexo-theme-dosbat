## 身份认证与 Login / User 分权最小化

SQL Server 采用**双层主体安全模型**：实例级的 **登录名（Login）** 负责认证接入实例；数据库级的 **用户（Database User）** 通过 SID 映射至 Login，负责授予具体库内的对象读写权限。

### 账号安全基线硬规范

1. **严禁业务应用使用 `sa` 或 `sysadmin` 角色**：生产环境应**禁用并重命名 `sa`**，或仅将其作为离线加密保管的应急账号；应用账号严格落实业务读写、只读报表、DDL 发布、监控巡检四权分离。
2. **优先采用 Windows 集成认证（Kerberos / gMSA）或强密码 SQL 认证**：若启用混合模式，所有 SQL Login 强制开启 `CHECK_POLICY = ON` 与 `CHECK_EXPIRATION`（非人机服务账号）。
3. **禁用高危扩展存储过程与特性**：确保 `xp_cmdshell`、`Ole Automation Procedures`、`Ad Hoc Distributed Queries` 与 `CLR Strict Security` 处于加固关闭状态。

```sql
-- 1. 禁用并重命名高危 sa 账号，核查拥有 sysadmin 最高权限的人员清单
ALTER LOGIN [sa] DISABLE;
ALTER LOGIN [sa] WITH NAME = [sec_admin_breakglass];

SELECT p.name AS login_name, p.type_desc, p.is_disabled
FROM sys.server_role_members AS rm
JOIN sys.server_principals AS r ON rm.role_principal_id = r.principal_id
JOIN sys.server_principals AS p ON rm.member_principal_id = p.principal_id
WHERE r.name = 'sysadmin';

-- 2. 按最小权限原则创建业务读写、只读与只读监控账号（示例）
CREATE LOGIN [app_order_rw] WITH PASSWORD = N'Strong!P@ssw0rd#2026', CHECK_POLICY = ON, CHECK_EXPIRATION = OFF;
CREATE LOGIN [app_order_ro] WITH PASSWORD = N'ReadOnly!P@ss#2026', CHECK_POLICY = ON, CHECK_EXPIRATION = OFF;
CREATE LOGIN [mon_exporter] WITH PASSWORD = N'Monitor!P@ss#2026', CHECK_POLICY = ON, CHECK_EXPIRATION = OFF;

-- 监控采集账号仅授只读状态查看权限，不具备任何业务表读写能力
GRANT VIEW SERVER STATE TO [mon_exporter];
GRANT VIEW ANY DEFINITION TO [mon_exporter];

USE [OrderDB];
CREATE USER [app_order_rw] FOR LOGIN [app_order_rw];
CREATE USER [app_order_ro] FOR LOGIN [app_order_ro];

-- 仅授予特定 Schema 最小 DML 与存储过程执行权限（不给 db_owner / db_ddladmin）
GRANT SELECT, INSERT, UPDATE, DELETE, EXECUTE ON SCHEMA::[dbo] TO [app_order_rw];
GRANT SELECT ON SCHEMA::[dbo] TO [app_order_ro];
```

> 避坑提示：Always On AG 或数据库还原迁移至新实例时，SQL 认证用户若 SID 不一致会产生**孤立用户（Orphaned User）**报错。务必在新建备库 Login 时显式指定与主库一致的 `SID = 0x...`（或用 `dbatools` 的 `Copy-DbaLogin`），从根源杜绝切换后鉴权失败。

## 静态数据加密：TDE 透明数据加密全生命周期

**TDE（Transparent Data Encryption）** 在 I/O 落盘层对 `.mdf`、`.ndf`、`.ldf` 与所有备份文件（`.bak/.trn`）执行实时 AES-256 页级加密，对上层应用完全透明（无需改代码），防止物理硬盘失窃或备份文件泄露引发的明文暴露（SQL Server 2019+ Standard 与 Enterprise 版均已支持）。

### 密钥层次链与备份铁律

`Service Master Key (SMK)` → `master 库 Database Master Key (DMK)` → `Server Certificate (TDE 证书)` → `用户库 Database Encryption Key (DEK)`。

**绝对红线**：在启用 TDE 之前，**必须立即将 TDE 证书及其私钥（`.cer` + `.pvk`）备份到独立安全密钥库（如 KMS/Vault/离线保险箱）**！一旦服务器损毁且丢失该证书私钥，所有加密后的历史备份文件将**永久无法还原，等同数据彻底灭失**！

```sql
-- 步骤 1：在 master 库创建主密钥与 TDE 证书（带长有效期）
USE [master];
CREATE MASTER KEY ENCRYPTION BY PASSWORD = N'MasterKey!Vault#2026';
CREATE CERTIFICATE [Cert_TDE_OrderDB_2026]
WITH SUBJECT = 'OrderDB TDE Certificate 2026', EXPIRY_DATE = '2030-12-31';

-- 步骤 2：【生命线】立刻导出证书与加密私钥并异地安全归档
BACKUP CERTIFICATE [Cert_TDE_OrderDB_2026]
TO FILE = N'\\SecureVault\SQLKeys\Cert_TDE_OrderDB_2026.cer'
WITH PRIVATE KEY (
    FILE = N'\\SecureVault\SQLKeys\Cert_TDE_OrderDB_2026.pvk',
    ENCRYPTION BY PASSWORD = N'PrivateKey!Escrow#2026'
);

-- 步骤 3：在用户库生成 AES_256 DEK 并开启后台异步加密（SQL 2019+ 支持中断恢复）
USE [OrderDB];
CREATE DATABASE ENCRYPTION KEY
WITH ALGORITHM = AES_256
ENCRYPTION BY SERVER CERTIFICATE [Cert_TDE_OrderDB_2026];

ALTER DATABASE [OrderDB] SET ENCRYPTION ON;

-- 步骤 4：监控加密进度（encryption_state = 3 表示已完全加密）
SELECT DB_NAME(database_id) AS db_name, encryption_state, percent_complete, key_algorithm, key_length
FROM sys.dm_database_encryption_keys;
```

> 关键提醒：只要实例上任意一个用户库开启了 TDE，SQL Server 就会**自动加密整个 `tempdb`**（避免排序溢出或临时表泄露密文），CPU 开销通常增加约 `3%~5%`。另外，SQL Server 2016+ 的 **TDE 与备份压缩兼容**，备份时请显式带上 `MAXTRANSFERSIZE = 4194304` 以确保启用高压缩比。

## 传输链路强制加密（TLS 1.2 / 1.3）

切勿让业务密码与查询明文在机房内网裸奔。生产环境应为实例配置受信任 CA 签发的服务器证书（CN/SAN 匹配主机名与 AG Listener FQDN），并在 SQL Server Configuration Manager 中开启 **`Force Encryption = Yes`**（SQL Server 2022 支持原生 **TDS 8.0 + 严格 TLS 1.3**，握手前置避免明文降级）。

```sql
-- 实时核查当前所有活跃连接是否已全部启用加密传输（encrypt_option = TRUE）
SELECT
    c.encrypt_option,
    c.auth_scheme,
    s.program_name,
    COUNT(*) AS conn_count
FROM sys.dm_exec_connections AS c
JOIN sys.dm_exec_sessions AS s ON c.session_id = s.session_id
GROUP BY c.encrypt_option, c.auth_scheme, s.program_name
ORDER BY c.encrypt_option, conn_count DESC;
```

## SQL Server Audit 生产合规审计落地

相比老旧的 C2 Audit，**SQL Server Audit** 基于低开销 Extended Events 引擎，可精准记录登录失败爆破、权限提权（`GRANT/REVOKE`）、架构变更（`DDL`）与敏感表查询，满足等保 2.0 / SOC2 / PCI-DSS 审计要求：

```sql
USE [master];
-- 1. 创建服务器审计对象，输出到滚动防篡改目录
CREATE SERVER AUDIT [Audit_Prod_Security]
TO FILE (
    FILEPATH = N'D:\SQLAudit\Security\',
    MAXSIZE = 200 MB,
    MAX_ROLLOVER_FILES = 50,
    RESERVE_DISK_SPACE = OFF
)
WITH (QUEUE_DELAY = 1000, ON_FAILURE = CONTINUE);
ALTER SERVER AUDIT [Audit_Prod_Security] WITH (STATE = ON);

-- 2. 创建服务器级审计规范：抓取登录失败、角色变更、密码修改与备份还原事件
CREATE SERVER AUDIT SPECIFICATION [AuditSpec_Server_Sec]
FOR SERVER AUDIT [Audit_Prod_Security]
    ADD (FAILED_LOGIN_GROUP),
    ADD (SERVER_ROLE_MEMBER_CHANGE_GROUP),
    ADD (LOGIN_CHANGE_PASSWORD_GROUP),
    ADD (DATABASE_CHANGE_GROUP),
    ADD (BACKUP_RESTORE_GROUP)
WITH (STATE = ON);

-- 3. 审计日志实时检索查询
SELECT TOP (50)
    event_time, action_id, succeeded, server_principal_name,
    database_name, object_name, statement, client_ip
FROM sys.fn_get_audit_file(N'D:\SQLAudit\Security\Audit_Prod_Security_*.sqlaudit', DEFAULT, DEFAULT)
ORDER BY event_time DESC;
```
