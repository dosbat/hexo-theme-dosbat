## 多租户容器架构（CDB/PDB）演进

自 Oracle 12c 引入多租户架构（Multitenant Architecture）以来，**Oracle 19c 成为最后一个支持传统非容器库（Non-CDB）的长期支持版本，Oracle 21c 与 23ai 已彻底强制采用 CDB/PDB 架构**。此外，自 19c 起无需额外购买 Multitenant 选件许可即可在单个 CDB 中免费创建最多 **3 个用户 PDB**（超出 3 个仍需 Enterprise Edition Multitenant 选件）。

一个标准 CDB（Container Database）由以下三类容器组成：

- **`CDB$ROOT`（根容器，CON_ID = 1）**：存放 Oracle 提供的全局数据字典元数据、公共用户（Common Users，默认以 `C##` 开头）、SGA/PGA 内存配置与后台进程。**严禁在 `CDB$ROOT` 中存放任何业务表或业务数据**。
- **`PDB$SEED`（种子容器，CON_ID = 2）**：只读系统模板，用于快速克隆创建新 PDB，正常运行时始终处于 `READ ONLY` 状态。
- **用户 PDB（Pluggable Database，CON_ID ≥ 3）**：面向业务的独立逻辑数据库，拥有独立的数据文件、表空间、本地用户（Local Users）、对象命名空间与服务名（Service Name），客户端通过 PDB 专属 Service 连接，体验与传统独立库完全一致。

| 架构维度 | 传统多实例部署（每库一实例） | CDB/PDB 多租户整合 |
| :--- | :--- | :--- |
| 内存与进程开销 | 每个实例独立占用 SGA、后台进程与 OS 页表，10 个库浪费 40%+ 内存 | 多个 PDB 共享同一套 SGA 与后台进程，内存密度提升 2~3 倍 |
| 升级与补丁效率 | 需逐库执行 RU 补丁与版本升级，维护窗口冗长 | 升级一次 CDB 根字典即可带动所有 PDB，或通过 Unplug/Plug 秒级迁移至高版本 CDB |
| 数据与权限隔离 | 操作系统与进程级隔离 | 逻辑容器强隔离：PDB 间数据字典互不可见，本地用户无法越权访问其他 PDB |
| 故障爆炸半径 | 单库崩溃仅影响自身 | CDB 实例宕机或共享池耗尽会影响所有 PDB，必须配合 Resource Manager 做资源兜底 |

## PDB 生命周期管理实战

日常运维通过 `ALTER SESSION SET CONTAINER` 在 `CDB$ROOT` 与各 PDB 间切换，并可通过 `SAVE STATE` 持久化重启后的打开状态（避免 CDB 重启后所有 PDB 停留在 `MOUNTED` 状态导致业务中断）：

```sql
-- 1. 查看当前容器及全部 PDB 状态（需以 SYSDBA 登录 CDB$ROOT）
SHOW CON_NAME;
SELECT con_id, name, open_mode, restricted,
       ROUND(total_size / 1024 / 1024 / 1024, 2) AS size_gb
FROM   v$pdbs
ORDER  BY con_id;

-- 2. 基于 PDB$SEED 创建业务 PDB（开启 OMF 时无需手写 FILE_NAME_CONVERT）
CREATE PLUGGABLE DATABASE pdb_order
  ADMIN USER pdb_admin IDENTIFIED BY "Str0ng#Pass2026"
  ROLES = (DBA)
  STORAGE (MAXSIZE 500G MAX_SHARED_TEMP_SIZE 50G)
  DEFAULT TABLESPACE app_data
    DATAFILE SIZE 2G AUTOEXTEND ON NEXT 512M MAXSIZE 32G;

-- 3. 打开 PDB 并固化重启自动打开状态（生产必做！）
ALTER PLUGGABLE DATABASE pdb_order OPEN READ WRITE;
ALTER PLUGGABLE DATABASE pdb_order SAVE STATE;

-- 4. 切换至指定 PDB 执行业务运维（或在连接串中直接指定 Service Name）
ALTER SESSION SET CONTAINER = pdb_order;
SHOW CON_NAME;

-- 5. 关闭与删除 PDB（包含全部物理数据文件）
ALTER SESSION SET CONTAINER = CDB$ROOT;
ALTER PLUGGABLE DATABASE pdb_order CLOSE IMMEDIATE;
DROP PLUGGABLE DATABASE pdb_order INCLUDING DATAFILES;
```

### 在线热克隆与拔插迁移（Hot Clone / Unplug-Plug）

Oracle 19c+ 支持在源 PDB 保持 **`OPEN READ WRITE` 业务不停机**状态下执行在线克隆（要求 CDB 处于 `ARCHIVELOG` 且开启 `LOCAL UNDO` 模式，19c 默认已开启 Local Undo）：

```sql
-- 1. 同 CDB 内在线热克隆（用于快速拉起预发/压测/审计环境）
CREATE PLUGGABLE DATABASE pdb_order_uat FROM pdb_order
  PARALLEL 4;
ALTER PLUGGABLE DATABASE pdb_order_uat OPEN READ WRITE;

-- 2. 跨主机通过 DB Link 在线热克隆并支持定时增量刷新（Refreshable Clone）
-- 源库提前授权：GRANT CREATE PLUGGABLE DATABASE TO c##clone_usr CONTAINER=ALL;
CREATE PLUGGABLE DATABASE pdb_order_rpt FROM pdb_order@lnk_prod_cdb
  REFRESH MODE EVERY 60 MINUTES;

-- 3. 拔出（Unplug）PDB 生成 XML 描述清单，跨服务器拔插（Plug）迁移
ALTER PLUGGABLE DATABASE pdb_order CLOSE IMMEDIATE;
ALTER PLUGGABLE DATABASE pdb_order UNPLUG INTO '/u01/migrate/pdb_order.xml';

-- 目标 CDB 执行兼容性预检（返回 YES 才可安全插入）
SET SERVEROUTPUT ON
DECLARE
  v_compat BOOLEAN;
BEGIN
  v_compat := DBMS_PDB.CHECK_PLUG_COMPATIBILITY(
    pdb_descr_file => '/u01/migrate/pdb_order.xml',
    pdb_name       => 'PDB_ORDER'
  );
  DBMS_OUTPUT.PUT_LINE('Compatible: ' || CASE WHEN v_compat THEN 'YES' ELSE 'NO' END);
END;
/

-- 检查违规项（若有 ERROR 需先修复字符集/补丁级别差异）
SELECT type, cause, message, action FROM pdb_plug_in_violations WHERE status <> 'RESOLVED';

-- 执行插入并打开（NOCOPY 直接复用共享存储上的原数据文件，秒级完成）
CREATE PLUGGABLE DATABASE pdb_order USING '/u01/migrate/pdb_order.xml' NOCOPY;
ALTER PLUGGABLE DATABASE pdb_order OPEN READ WRITE;
```

## 资源隔离与 CDB Resource Manager

多租户架构最大的生产隐患是**"吵闹邻居效应"（Noisy Neighbor）**：某个报表 PDB 发起并发全表扫描，瞬间打满 CPU、SGA 或磁盘 IOPS，拖垮同 CDB 内的核心交易 PDB。生产环境必须同时落地 **CDB Resource Plan** 与 **PDB 级内存/IOPS 硬限额**：

```sql
-- 1. 为核心交易 PDB 与分析报表 PDB 配置内存与 IOPS 硬边界（在对应 PDB 内或 CDB$ROOT 执行）
ALTER SESSION SET CONTAINER = pdb_order;
ALTER SYSTEM SET sga_min_size = 16G SCOPE = BOTH;          -- 保底 16G Buffer/Shared Pool
ALTER SYSTEM SET pga_aggregate_limit = 8G SCOPE = BOTH;    -- 防止单 PDB 泄漏撑爆主机内存

ALTER SESSION SET CONTAINER = pdb_report;
ALTER SYSTEM SET sga_target = 4G SCOPE = BOTH;             -- 限制报表库最多使用 4G SGA
ALTER SYSTEM SET pga_aggregate_target = 2G SCOPE = BOTH;
ALTER SYSTEM SET max_iops = 3000 SCOPE = BOTH;             -- 限制 IOPS 上限（12.2+）
ALTER SYSTEM SET max_mbps = 200 SCOPE = BOTH;              -- 限制吞吐上限（MB/s）

-- 2. 创建 CDB 级 CPU 权重与上限隔离计划（CDB$ROOT 执行）
ALTER SESSION SET CONTAINER = CDB$ROOT;
BEGIN
  DBMS_RESOURCE_MANAGER.CREATE_PENDING_AREA();
  DBMS_RESOURCE_MANAGER.CREATE_CDB_PLAN(
    plan    => 'PROD_CDB_PLAN',
    comment => 'Production CDB CPU & Parallelism Isolation'
  );
  -- 核心交易 PDB：高权重 7 份，允许最高占用 100% CPU
  DBMS_RESOURCE_MANAGER.CREATE_CDB_PLAN_DIRECTIVE(
    plan                  => 'PROD_CDB_PLAN',
    pluggable_database    => 'PDB_ORDER',
    shares                => 7,
    utilization_limit     => 100,
    parallel_server_limit => 80
  );
  -- 报表 PDB：低权重 2 份，硬上限 30% CPU 与 25% 并行进程
  DBMS_RESOURCE_MANAGER.CREATE_CDB_PLAN_DIRECTIVE(
    plan                  => 'PROD_CDB_PLAN',
    pluggable_database    => 'PDB_REPORT',
    shares                => 2,
    utilization_limit     => 30,
    parallel_server_limit => 25
  );
  -- 未显式配置的其他新 PDB 默认指令
  DBMS_RESOURCE_MANAGER.UPDATE_CDB_DEFAULT_DIRECTIVE(
    plan                  => 'PROD_CDB_PLAN',
    shares                => 1,
    utilization_limit     => 20,
    parallel_server_limit => 20
  );
  DBMS_RESOURCE_MANAGER.VALIDATE_PENDING_AREA();
  DBMS_RESOURCE_MANAGER.SUBMIT_PENDING_AREA();
END;
/

ALTER SYSTEM SET resource_manager_plan = 'PROD_CDB_PLAN' SCOPE = BOTH;
```

## 常见误区与生产最佳实践

1. **忘记执行 `SAVE STATE`**：新创建的 PDB 若未执行 `ALTER PLUGGABLE DATABASE <pdb> SAVE STATE`，在服务器重启或补丁重启后默认处于 `MOUNTED` 状态，应用连接全部报 `ORA-01109: database not open`。可通过查询 `dba_pdb_saved_states` 定期审计。
2. **使用默认 PDB 名称服务直连**：建议为业务创建自定义应用服务（`DBMS_SERVICE` 或 RAC 下 `srvctl add service`），而非直接把默认与 PDB 同名的服务名写死在业务连接池中，便于后续读写分离（Active Data Guard Role-based Service）与透明迁移。
3. **未验证 `LOCAL UNDO` 模式**：使用 `SELECT property_value FROM database_properties WHERE property_name = 'LOCAL_UNDO_ENABLED'` 确认必须为 `TRUE`。只有开启 Local Undo，才支持 PDB 在线热克隆、PDB 级单独 Flashback 与 PDB 级 PITR 不影响其他同机租户。
4. **混淆 `PDB_PLUG_IN_VIOLATIONS` 告警等级**：拔插迁移后必须检查该视图；`WARNING` 级别通常不影响运行，但 `ERROR` 级别（如主备库 RU 补丁版本不一致）会强制将 PDB 以 `RESTRICTED` 模式打开，需在目标 PDB 内运行 `$ORACLE_HOME/OPatch/datapatch -verbose` 补齐数据字典脚本后再重启 PDB。
