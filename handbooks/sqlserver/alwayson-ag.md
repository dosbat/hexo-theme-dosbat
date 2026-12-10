## Always On 可用性组（AG）核心架构与同步链路

![SQL Server Always On 可用性组多节点高可用架构](/manual-assets/diagrams/sqlserver-alwayson-ag.svg)

**Always On Availability Groups（AG）** 是 SQL Server 生产环境的首选企业级高可用与容灾方案。不同于需要昂贵共享存储（SAN）的故障转移群集实例（FCI），AG 采用 **Shared-Nothing（无共享存储）**架构，以“数据库组”为单位将主副本（Primary Replica）产生的事务日志块实时推送到最多 8 个辅助副本（Secondary Replicas，含 1 主 + 4 同步 + 4 异步）。

### 事务日志端到端复制流程

1. **主副本本地落盘（Log Flush）**：事务提交时，主副本 `Log Writer` 将日志块写入本地 `.ldf`，同时 `Log Capture` 线程通过 TCP 5022 镜像端点将日志块发送至辅助副本。
2. **辅助副本硬化（Log Hardening）**：辅助副本接收日志块写入本地 `.ldf` 后，立即向主副本返回 **ACK 确认**（**同步提交模式**下主副本需等待全部同步副本 ACK 后才向客户端返回提交成功，确保 `RPO = 0`）。
3. **辅助副本重做（Redo）**：辅助副本后台 Redo 线程将已硬化日志应用到自身数据页，保证只读查询可见；SQL Server 2019/2022 支持**并行重做（Parallel Redo）**以提升高吞吐追平速度。

| 副本提交模式 | 故障转移模式 | RPO（数据丢失） | 写延迟影响 | 典型部署拓扑 |
| :--- | :--- | :--- | :--- | :--- |
| **同步提交（Synchronous）** | 自动（Automatic） | **0（零丢失）** | 叠加同城网络 RTT + 备库日志落盘时间 | 同城双活/双机房主备（RTT 要求 < 2ms） |
| **同步提交（Synchronous）** | 手动（Manual） | **0（零丢失）** | 同上 | 同城第三只读同步副本或人工审批切换场景 |
| **异步提交（Asynchronous）** | 强制手动（Forced） | 秒级~分钟级（存在少量丢失风险） | **零影响**主库提交延迟 | 跨城/异地容灾中心（RTT > 5ms） |

## 底层集群协调层：Windows WSFC 与 Linux Pacemaker

AG 本身不提供集群心跳与仲裁能力，必须依赖底层集群管理器完成裂脑防护与自动切换：

- **Windows 平台（WSFC）**：推荐采用 **2 节点 + 文件共享见证（File Share Witness）**或 **Azure Cloud Witness** 构成奇数票仲裁；SQL Server 2012+ 默认启用动态仲裁（Dynamic Quorum），防止偶发节点失联引发全群离线。
- **Linux 平台（RHEL / Ubuntu + Pacemaker / Corosync）**：通过 `mssql-server-ha` 资源代理接管 AG 主备角色，**必须**配置可靠的 **STONITH（Fencing，如 IPMI/iLO/云厂商 Fence Agent）**设备，否则严禁开启自动切换，避免双主裂脑毁坏数据。
- **仅读取扩展（Read-Scale AG，Cluster Type = NONE）**：无 WSFC/Pacemaker，不支持自动故障转移，仅用于低成本横向扩展只读分析流量。

## Listener 侦听器与只读路由（Read-Only Routing）配置

生产应用严禁直连单个节点物理 IP，必须统一连接 **Availability Group Listener（虚拟域名 + VIP）**，并在连接字符串中附加两个关键参数：

- **`MultiSubnetFailover=True`**：跨子网多 IP 侦听器并发探测所有 IP，将切换重连耗时从 20s 压缩至 **< 1s**。
- **`ApplicationIntent=ReadOnly`**：报表/查询服务携带此标记接入 Listener 时，主副本依据只读路由表自动将连接重定向至健康的只读辅助副本，实现无代理读写分离。

```sql
-- 1. 配置各副本的只读访问模式与只读路由 URL（TCP 端口与实例名）
ALTER AVAILABILITY GROUP [AG_Prod]
MODIFY REPLICA ON N'SQL-NODE1' WITH (
    SECONDARY_ROLE (ALLOW_CONNECTIONS = READ_ONLY, READ_ONLY_ROUTING_URL = N'TCP://SQL-NODE1.corp.local:1433')
);
ALTER AVAILABILITY GROUP [AG_Prod]
MODIFY REPLICA ON N'SQL-NODE2' WITH (
    SECONDARY_ROLE (ALLOW_CONNECTIONS = READ_ONLY, READ_ONLY_ROUTING_URL = N'TCP://SQL-NODE2.corp.local:1433')
);
ALTER AVAILABILITY GROUP [AG_Prod]
MODIFY REPLICA ON N'SQL-NODE3' WITH (
    SECONDARY_ROLE (ALLOW_CONNECTIONS = READ_ONLY, READ_ONLY_ROUTING_URL = N'TCP://SQL-NODE3.corp.local:1433')
);

-- 2. 配置只读路由列表（圆括号内实现多只读副本轮询负载均衡，括号外为降级兜底）
ALTER AVAILABILITY GROUP [AG_Prod]
MODIFY REPLICA ON N'SQL-NODE1' WITH (
    PRIMARY_ROLE (READ_ONLY_ROUTING_LIST = ((N'SQL-NODE2', N'SQL-NODE3'), N'SQL-NODE1'))
);
ALTER AVAILABILITY GROUP [AG_Prod]
MODIFY REPLICA ON N'SQL-NODE2' WITH (
    PRIMARY_ROLE (READ_ONLY_ROUTING_LIST = ((N'SQL-NODE1', N'SQL-NODE3'), N'SQL-NODE2'))
);
```

## AG 健康巡检、同步延迟监控与演练切换

```sql
-- 全面监控 AG 副本状态、日志发送队列、重做队列与预计数据丢失时间（RPO）
SELECT
    ag.name AS ag_name,
    ar.replica_server_name,
    ars.role_desc,
    ar.availability_mode_desc,
    DB_NAME(drs.database_id) AS db_name,
    drs.synchronization_state_desc,
    drs.synchronization_health_desc,
    drs.log_send_queue_size AS send_queue_kb,
    drs.log_send_rate AS send_rate_kb_s,
    drs.redo_queue_size AS redo_queue_kb,
    drs.redo_rate AS redo_rate_kb_s,
    DATEDIFF(SECOND, drs.last_commit_time,
        (SELECT last_commit_time FROM sys.dm_hadr_database_replica_states
         WHERE database_id = drs.database_id AND is_primary_replica = 1)) AS approx_rpo_sec
FROM sys.dm_hadr_database_replica_states AS drs
JOIN sys.availability_replicas AS ar ON drs.replica_id = ar.replica_id
JOIN sys.availability_groups AS ag ON ar.group_id = ag.group_id
JOIN sys.dm_hadr_availability_replica_states AS ars ON ar.replica_id = ars.replica_id
ORDER BY ag.name, ars.role_desc, db_name;

-- 计划内零丢失手动切换（务必在目标同步辅助副本上执行，先确认 SYNCHRONIZED）
ALTER AVAILABILITY GROUP [AG_Prod] FAILOVER;
```

## 生产落地必知陷阱

1. **数据库外对象不会自动同步**：AG 仅复制用户数据库内部数据，**实例级对象（Login 登录名、SQL Agent Job 作业、Linked Server、凭据）不会自动同步到备库**！若未借助 `dbatools`（`Copy-DbaLogin` / `Sync-DbaAvailabilityGroup`）定期同步，主备切换后应用将直接报 `Login failed` 或定时任务全部停摆。
2. **只读路由必须指定默认库（`Initial Catalog`）**：连接字符串中除了 `ApplicationIntent=ReadOnly`，还**必须**显式指明属于该 AG 的数据库名；否则停留在 `master` 库时 Listener 无法判断归属 AG，连接仍会打在主副本上。
3. **只读副本重做阻塞（`REDO_THREAD_PENDING_WORK`）**：辅助副本自动以快照隔离提供只读查询，但若辅助副本存在超长只读报表且主副本刚好执行了大表 `ALTER TABLE`（产生 `Sch-M` 重做日志），重做线程将被只读查询的 `Sch-S` 阻塞，导致 `redo_queue_size` 暴涨。需合理管控备库查询超时并错峰执行 DDL。
4. **单异步副本失联导致主库日志暴涨**：即使异步副本处于断网离线状态，主库为了等待重连补发，也会暂时保留尚未发送的 VLF 不予截断（`log_reuse_wait_desc = AVAILABILITY_REPLICA`），若备库长时间失修可能把主库 `.ldf` 磁盘撑爆，需及时告警并在紧急时临时 `SUSPEND` 或移除故障副本。
