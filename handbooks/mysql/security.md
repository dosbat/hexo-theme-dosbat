## 身份认证加固与高危默认项清理

数据库往往承载着企业最核心的资产，安全基线必须在实例初始化阶段一次性落地，切忌事后“打补丁”。

1. **采用强认证插件 `caching_sha2_password`**：MySQL 8.0 默认使用基于 SHA-256 的 `caching_sha2_password`，相较老旧的 `mysql_native_password` 防暴力破解和中间人窃听能力更强。仅当极老旧驱动无法升级时才对特定局部账号兼容降级，切勿全局回退。
2. **禁止 `'root'@'%'`、空密码与匿名用户**：`root` 仅保留 `'root'@'localhost'`（或通过独立堡垒机内网固定 IP 接入，更佳做法是禁用远程 `root` 而创建具名个人 DBA 账号以便审计溯源）。
3. **开启密码复杂度与登录失败锁策略**：加载 `validate_password` 组件与 MySQL 8.0.19+ 原生失败登录锁定（`FAILED_LOGIN_ATTEMPTS` + `PASSWORD_LOCK_TIME`），有效抵御内网弱口令撞库。

```sql
-- 1. 检查是否存在高危 % root、空密码或匿名账户
SELECT user, host, plugin, authentication_string = '' AS is_empty_pwd, account_locked
FROM mysql.user
WHERE user = '' OR authentication_string = '' OR (user = 'root' AND host = '%');

-- 2. 彻底清理匿名用户并收紧 root 仅限本地 socket 访问
DELETE FROM mysql.user WHERE user = '';
RENAME USER 'root'@'%' TO 'root'@'127.0.0.1';

-- 3. 启用密码策略与登录失败自动锁定（连续错 5 次锁 1 天）
INSTALL COMPONENT 'file://component_validate_password';
ALTER USER 'dba_alice'@'10.0.99.%'
  FAILED_LOGIN_ATTEMPTS 5 PASSWORD_LOCK_TIME 1;
```

## 账号职责分离与最小权限矩阵（Principle of Least Privilege）

生产环境**严禁业务应用使用 `root` 或 `ALL PRIVILEGES ON *.*`**。必须严格按用途拆分为五类独立账号，限定来源网段（Host）与最小权限集：

| 账号类别 | 来源 Host 限制 | 最小授予权限 | 严禁授予的危险权限 |
| :--- | :--- | :--- | :--- |
| **应用读写账号**（`app_rw`） | 仅应用 VPC 子网（如 `10.0.20.%`） | `SELECT, INSERT, UPDATE, DELETE` ON `app_db.*` | `DROP`, `ALTER`, `TRUNCATE`, `CREATE`, `SUPER`, `FILE` |
| **只读查询/报表账号**（`app_ro`） | 仅指向只读从库与 BI 网段 | `SELECT` ON `app_db.*` | 任何写权限与 `SHOW DATABASES`（按需） |
| **主从复制账号**（`repl_user`） | 仅数据库集群子网（如 `10.0.10.%`） | `REPLICATION SLAVE` ON `*.*` | 任何业务库读写与 DDL 权限 |
| **物理/逻辑备份账号**（`backup_user`） | 仅本机或专用备份节点 IP | `BACKUP_ADMIN`, `RELOAD`, `LOCK TABLES`, `PROCESS`, `REPLICATION CLIENT`, `SELECT` | `DELETE`, `DROP`, `UPDATE` |
| **监控采集账号**（`exporter`） | 仅 `127.0.0.1` 或监控节点 | `PROCESS`, `REPLICATION CLIENT`, `SELECT`（加 `MAX_USER_CONNECTIONS 5`） | 任何写或管理权限 |

```sql
-- 1. 业务读写账号（严禁给 DROP / ALTER，防 SQL 注入直接删库）
CREATE USER 'order_rw'@'10.0.20.%'
  IDENTIFIED WITH caching_sha2_password BY 'OrdRw#9xK2!2026'
  REQUIRE SSL;
GRANT SELECT, INSERT, UPDATE, DELETE ON app_order.* TO 'order_rw'@'10.0.20.%';

-- 2. 专用备份账号（MySQL 8.0 使用动态权限 BACKUP_ADMIN 替代过度宽泛的 SUPER）
CREATE USER 'backup_user'@'127.0.0.1'
  IDENTIFIED WITH caching_sha2_password BY 'BkpSec#7mP1!2026';
GRANT BACKUP_ADMIN, PROCESS, RELOAD, LOCK TABLES, REPLICATION CLIENT, SELECT
  ON *.* TO 'backup_user'@'127.0.0.1';

-- 3. 架构变更发布专用账号（仅限 CI/CD 发布平台固定 IP，操作留痕）
CREATE USER 'ddl_deploy'@'10.0.50.10'
  IDENTIFIED WITH caching_sha2_password BY 'DdlDep#4vN8!2026'
  REQUIRE SSL;
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX, DROP ON app_order.* TO 'ddl_deploy'@'10.0.50.10';
```

## 强制 TLS/SSL 加密连接配置

即使在内网 VPC 中，明文传输 SQL 与返回结果也可能面临横向嗅探风险；金融与等保三级合规更是强制要求数据库通信加密。MySQL 8.0 默认会在初始化时自动生成自签名证书，生产建议使用企业内部 CA 签发并开启 **`TLSv1.2,TLSv1.3`** 强制校验：

```ini
# my.cnf 强制开启 TLSv1.2 / TLSv1.3 加密传输
[mysqld]
require_secure_transport = ON
tls_version              = TLSv1.2,TLSv1.3
ssl_ca                   = /etc/mysql/certs/ca.pem
ssl_cert                 = /etc/mysql/certs/server-cert.pem
ssl_key                  = /etc/mysql/certs/server-key.pem
```

```sql
-- 验证当前实例 TLS 状态与各活跃连接加密协议版本
SHOW VARIABLES LIKE '%ssl%';
SHOW VARIABLES LIKE 'tls_version';

SELECT sbt.variable_value AS tls_version, t2.variable_value AS cipher,
       processlist_user, processlist_host
FROM performance_schema.status_by_thread AS sbt
JOIN performance_schema.status_by_thread AS t2 USING (thread_id)
JOIN performance_schema.threads AS t USING (thread_id)
WHERE sbt.variable_name = 'Ssl_version' AND t2.variable_name = 'Ssl_cipher'
  AND processlist_user IS NOT NULL;
```

## 宿主机文件、日志权限加固与防误操作基线

很多数据泄露并非来自远程爆破，而是源于**宿主机上的明文日志、备份文件与配置凭据权限过宽**：

```bash
# 1. 严格收紧数据目录、Binlog、慢日志、错误日志及备份凭据文件属主与权限（仅 mysql 用户可读）
chown -R mysql:mysql /data/mysql /etc/mysql/certs
chmod 750 /data/mysql /data/mysql/data /data/mysql/binlog /data/mysql/logs
chmod 640 /data/mysql/logs/mysql-slow.log /data/mysql/logs/mysql-error.log
chmod 600 /etc/mysql/my.cnf /etc/mysql/certs/server-key.pem /etc/mysqld_exporter/.my.cnf

# 2. 限制 LOAD DATA INFILE 与 SELECT INTO OUTFILE 导出路径，防止攻击者写入 Webshell 或读取 /etc/passwd
# 在 my.cnf 中显式设置：
# local_infile = OFF
# secure_file_priv = NULL   # 彻底禁止导入导出文件；若需定时导出则限定到独立隔离目录
```

### 防人为误操作与审计防护网

1. **交互式客户端强制开启 `sql_safe_updates`**：在运维堡垒机与 DBA 个人 `~/.my.cnf` 中默认注入 `safe-updates`，一旦执行不带索引 `WHERE` 条件的 `UPDATE` 或 `DELETE`（如 `DELETE FROM orders;`），MySQL 会立刻报错拦截，彻底避免手滑清表事故。
2. **禁止在命令行直接传明文密码**：执行 `mysql -u root -pSecret` 会把密码暴露在 `ps aux` 进程列表和 `~/.bash_history` 中！务必使用 `mysql_config_editor` 加密凭证文件或权限 `0600` 的 `--defaults-extra-file`。
3. **敏感操作审计与归档**：开启开源审计插件（如 Percona `audit_log` 或 MariaDB `server_audit`），重点记录高权限账号的登录登出、`DDL`、`GRANT` 及核心敏感表的 `DML` 流水，并将审计日志实时推送到独立只读 SIEM 平台防止篡改。

```ini
# 堡垒机与 DBA 终端全局安全配置（/etc/my.cnf.d/client-safe.cnf）
[mysql]
safe-updates
auto-rehash
prompt = "\u@\h [\d]> "
```
