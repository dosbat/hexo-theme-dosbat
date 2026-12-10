## Active Data Guard 容灾架构与核心链路

![Oracle Active Data Guard 与 RAC 高可用架构](/manual-assets/diagrams/oracle-dataguard-rac.svg)

**Oracle Data Guard** 是基于物理重做日志（Redo）同步的企业级高可用与容灾方案。与逻辑复制不同，物理备库（Physical Standby）与主库保持**数据块级完全一致（Block-for-Block Identical）**，支持所有数据类型、DDL 与大对象零转换同步。

当为物理备库启用 **Active Data Guard（ADG）** 选件后，备库可在**持续应用主库实时重做日志（Real-Time Apply）的同时处于 `OPEN READ ONLY` 状态**，从而实现三大核心生产价值：

1. **读写分离卸载压力**：将重型报表、BI 分析、对账查询路由至 ADG 备库，彻底释放主库 CPU 与 I/O。
2. **备库承担 RMAN 备份**：将每日耗时耗 I/O 的全量/增量物理备份完全下沉至备库执行，主库零备份抖动。
3. **自动坏块修复（Automatic Block Repair）**：主库一旦检测到存储静默坏块（`ORA-01578`），自动向 ADG 备库拉取健康数据块透明修复，业务无感知；19c+ 还支持 **DML 重定向（`ADG_REDIRECT_DML=TRUE`）**，允许偶尔的写入操作在备库透明转发回主库执行。

### 完整 Redo 传输与应用链路

```text
主库 (Primary)                                      ADG 备库 (Physical Standby)
LGWR ─> Redo Log Buffer ─> ORL (联机日志)
  └─> NSSn (SYNC) / TTnn (ASYNC) ═══ Oracle Net ═══> RFS 进程 ─> SRL (Standby Redo Log)
                                                                     │
                                                                 MRP0 协调进程
                                                                (PR00..PR0n 并行应用)
                                                                     │
                                                                 数据文件持续前滚 (OPEN READ ONLY WITH APPLY)
```

> 关键要求：**主库与备库都必须配置 Standby Redo Log（SRL）**！只有配置了 SRL，才能启用实时日志应用（Real-Time Apply）并保证角色切换后新备库同样无缝具备实时保护能力。SRL 规划公式：**每 Thread 的 SRL 组数 = 联机重做日志（ORL）组数 + 1，且单组大小与 ORL 严格一致**。

## 三种保护模式对比与选型

| 保护模式（Protection Mode） | 传输方式 | 备库落盘要求 | RPO（数据丢失） | 主库写入性能影响与选型建议 |
| :--- | :--- | :--- | :--- | :--- |
| `Maximum Protection`（最大保护） | `SYNC AFFIRM` | 至少一个备库写盘确认才返回主库提交 | 绝对 `RPO = 0` | 备库或网络全断时**主库自动宕机停写**，生产极少直接使用 |
| `Maximum Availability`（最大可用） | `SYNC AFFIRM` 或 `SYNC NOAFFIRM`（`FASTSYNC`） | 正常同步等待备库确认；备库断联超 `NET_TIMEOUT` 自动降级为异步 | 正常 `RPO = 0` | **金融/核心交易同城双活首选**！同城 RTT `< 2ms` 时推荐 `SYNC NOAFFIRM`（写到备库内存即返回，兼顾零丢失与极低延迟） |
| `Maximum Performance`（最大性能，默认） | `ASYNC` | 主库提交无需等待备库网络确认 | 异步秒级（通常 `< 1s`） | **异地容灾/跨城高延迟链路必选**，主库写入零性能损耗 |

## DGMGRL Broker 管理与 Switchover / Failover 实战

生产环境强烈建议统一启用 **Data Guard Broker（`dg_broker_start=TRUE`）**，通过 `dgmgrl` 一条命令自动编排主备参数、状态校验与角色切换，避免手工 `SQL*Plus` 漏配参数引发脑裂：

```bash
# 1. 连接 Broker 并巡检整个容灾拓扑与主备同步健康度
dgmgrl sys/"Str0ng#Pass2026"@prod_pri
DGMGRL> SHOW CONFIGURATION VERBOSE;
DGMGRL> SHOW DATABASE VERBOSE prod_stb;
DGMGRL> VALIDATE DATABASE VERBOSE prod_stb;
DGMGRL> VALIDATE NETWORK CONFIGURATION FOR ALL;

# 2. 计划内零丢失角色切换（Switchover，如机房割接、补丁滚动升级）
# 先做切换前预检，全部 Ready 后再执行切换
DGMGRL> VALIDATE DATABASE prod_stb SPFILE;
DGMGRL> SWITCHOVER TO prod_stb;

# 3. 计划外灾难故障接管（Failover，仅在主库彻底不可用且确认已隔离后执行！）
dgmgrl sys/"Str0ng#Pass2026"@prod_stb
DGMGRL> FAILOVER TO prod_stb;

# 4. 原主库修复后，利用 Flashback Database 一键闪回重入为新备库（无需全库重搭！）
DGMGRL> REINSTATE DATABASE prod_pri;
```

### Fast-Start Failover（FSFO）自动切换防脑裂

若要求主库宕机后 30 秒内全自动接管，可部署独立的第三机房轻量级观察者进程 **Observer** 启用 **FSFO**：

```bash
# 在 Broker 中配置 FSFO 阈值并启用（30 秒失联触发自动 Failover，并开启观察者模式防误切）
DGMGRL> EDIT CONFIGURATION SET PROPERTY FastStartFailoverThreshold = 30;
DGMGRL> ENABLE FAST_START FAILOVER;

# 在独立第三台 Observer 服务器后台常驻启动观察者
dgmgrl -logfile /u01/app/oracle/diag/observer.log sys/"Str0ng#Pass2026"@prod_pri "START OBSERVER" &
```

## 同步延迟（Transport Lag / Apply Lag）精准排查

业务反馈备库查不到最新数据时，按 **"先判延迟类型 → 再查进程状态 → 最后抓 Gap 与慢应用"** 三步定位：

```sql
-- 1. 备库查看 Transport Lag（传输延迟）与 Apply Lag（应用延迟）实时指标
SELECT name, value, datum_time, time_computed
FROM   v$dataguard_stats
WHERE  name IN ('transport lag', 'apply lag', 'apply finish time');

-- 2. 备库查看 RFS（接收）与 MRP0（应用）进程状态及正在应用的日志序列号
SELECT process, status, thread#, sequence#, block#, blocks
FROM   v$managed_standby
WHERE  process IN ('RFS', 'MRP0', 'LNS', 'ARCH')
ORDER  BY process, thread#, sequence#;

-- 3. 检查是否存在日志断层（Archive Gap）
SELECT * FROM v$archive_gap;

-- 4. 主库查看归档传输目的地错误详情（网络断开/密码文件不一致/空间满立现原形）
SELECT dest_id, status, type, error, archived_seq#, applied_seq#, gap_status
FROM   v$archive_dest_status
WHERE  dest_id <= 3;

-- 5. 备库手工启停实时日志应用（若未启用 Broker 时使用）
ALTER DATABASE RECOVER MANAGED STANDBY DATABASE CANCEL;
ALTER DATABASE RECOVER MANAGED STANDBY DATABASE USING CURRENT LOGFILE DISCONNECT FROM SESSION PARALLEL 8;
```

## 常见误区与容灾演练要点

1. **主库开启 `NOLOGGING` 批量装载导致备库数据块逻辑损坏**：若主库执行 `CREATE TABLE ... NOLOGGING` 或 `INSERT /*+ APPEND */` 在非强制日志模式下运行，主库不写完整 Redo，备库应用后对应块被标记为损坏（报 `ORA-26040: Data block was loaded using the NOLOGGING option`）。**生产铁律：搭建 DG 前主库必须执行 `ALTER DATABASE FORCE LOGGING;`**。
2. **忘记主备同步更新密码文件**：主库修改 `SYS` 密码后若未同步覆盖备库密码文件（`orapw<SID>`），主备日志传输立即因 `ORA-01017` 中断。19c 建议将密码文件存入 ASM 并确保修改密码后及时核查 `V$ARCHIVE_DEST_STATUS`。
3. **只建不演练，真实宕机才发现 `STANDBY_FILE_MANAGEMENT=MANUAL`**：若备库此参数为 `MANUAL`，主库新增数据文件后备库 `MRP0` 会直接报错挂起停止同步；必须确保主备均为 `STANDBY_FILE_MANAGEMENT=AUTO` 并每季度执行一次真实的计划内 `SWITCHOVER` 演练。
4. **未配置基于角色的动态服务（Role-Based Service）**：应用连接串切忌直接写死某个节点的 IP 或默认库名；应同时在主备注册 `app_rw`（仅 `PRIMARY` 角色启动）与 `app_ro`（仅 `PHYSICAL_STANDBY` 角色启动）服务，配合连接串双地址列表（`ADDRESS_LIST`），实现切换后应用秒级自动重连免改配置。
