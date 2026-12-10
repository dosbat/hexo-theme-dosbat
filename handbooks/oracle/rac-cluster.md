## Oracle RAC 多节点共享存储架构

**Oracle RAC（Real Application Clusters）** 是典型的 **Shared-Everything（共享存储、多活计算）** 数据库集群：多个物理节点各自运行独立的 Oracle 实例（拥有各自的 SGA、PGA 与后台进程），通过高速专用私有互联网络（Private Interconnect）协同读写同一份 ASM 共享存储上的数据库文件。

RAC 底层由 **Oracle Grid Infrastructure（GI / Clusterware）** 提供集群成员管理、心跳仲裁与资源高可用调度，核心组件如下：

| 核心组件 | 职责与部署规范 | 故障影响与避坑要点 |
| :--- | :--- | :--- |
| `OCR`（Oracle Cluster Registry） | 集群配置注册表，记录节点、数据库、实例、服务与监听拓扑 | 必须存放在 ASM Normal/High 冗余磁盘组中；GI 每 4 小时自动本地备份一次（`ocrconfig -showbackup`） |
| `Voting Disk`（表决盘） | 节点间磁盘级心跳仲裁与防脑裂（Split-Brain）投票依据 | 必须配置**奇数个**（Normal 冗余 3 块、High 冗余 5 块）；丢失超过半数表决盘将触发全集群重启 |
| `SCAN IP / SCAN Listener` | Single Client Access Name，通常通过 DNS 轮询解析为 **3 个 VIP** | 客户端统一配置 SCAN 域名，无需感知后端增删节点；由 SCAN Listener 依据各节点负载动态重定向至本地 VIP Listener |
| `Node VIP`（虚拟 IP） | 绑定在各节点公网网卡上，节点宕机时瞬间漂移至存活节点 | 解决传统静态 IP 宕机需苦等 TCP 超时（数分钟）的问题，漂移后立即返回 RST 迫使客户端毫秒级重连存活节点 |
| `Private Interconnect` | 节点间私有心跳与 Cache Fusion 数据块高速传输通道 | **生产必须万兆/25GbE 双网卡冗余（HAIP / Bond），严禁与公网或备份网共用带宽**，建议开启巨帧 `MTU=9000` |

## ASM 自动存储管理与条带化治理

**Oracle ASM（Automatic Storage Management）** 既是集群卷管理器也是专为数据库优化的集群文件系统，彻底消除传统 OS 文件系统缓冲双重拷贝开销，并自动将数据按 **AU（Allocation Unit，生产推荐 `4MB`）** 均匀条带化打散至磁盘组内所有 LUN。

- **三种冗余模式**：
  - **`EXTERNAL`（外部冗余）**：底层由企业级 SAN/全闪存阵列硬件 RAID 保护，ASM 不再做镜像（生产最常用，空间利用率 100%）。
  - **`NORMAL`（标准冗余，2 副本）**：至少 2 个故障组（Failure Group，如双存储双活扩展集群），容忍单故障组宕机。
  - **`HIGH`（高冗余，3 副本）**：至少 3 个故障组，极高可靠性（Exadata 核心标配）。
- **磁盘组规划规范**：生产推荐划分为三个独立磁盘组——`+OCR`（专放 OCR/Voting/ASM SPFILE）、`+DATA`（数据文件、控制文件、联机日志副本 1）与 `+FRA`（归档日志、RMAN 备份、控制文件与联机日志副本 2）。
- **在线 Rebalance 扩容**：向 ASM 磁盘组热添加新 LUN 时，ASM 会自动触发后台 `RBAL`/`ARBn` 进程平滑重分布数据，期间通过 `POWER` 级别（`1~1024`，常规业务高峰设为 `2~4`，维护窗口设为 `8~16`）精准控制 I/O 占用，不中断业务。

```bash
# 1. 在 Grid 用户下使用 asmcmd 巡检磁盘组容量、冗余类型与 Rebalance 进度
asmcmd lsdg
asmcmd lsdsk -p
asmcmd lsop   # 查看正在执行的 Rebalance 操作及预计剩余时间

# 2. 使用 srvctl / crsctl 执行标准集群生命周期运维（严禁直接用 sqlplus shutdown 绕过 CRS！）
crsctl check cluster -all                           # 巡检全集群 CRS/CSS/EVM 状态
crsctl stat res -t                                  # 表格化查看全部集群资源（VIP/SCAN/ASM/DB/Service）
srvctl status database -db prodcdb -v               # 查看所有实例状态与运行节点
srvctl stop instance -db prodcdb -instance prodcdb2 -stopoption immediate  # 优雅停单节点（如打滚动补丁）
srvctl relocate service -db prodcdb -service svc_order -oldinst prodcdb1 -newinst prodcdb2 # 无缝漂移业务服务
```

## Cache Fusion 与 GCS/GES 全局缓存调优

RAC 性能的命门在于 **Cache Fusion（缓存融合）**：当节点 1 需要读取的数据块正位于节点 2 的 `Buffer Cache` 中（无论是已提交脏块还是正在被修改），无需先刷盘再读盘，而是由 **GCS（Global Cache Service，`LMSn` 进程）** 与 **GES（Global Enqueue Service，`LMD`/`LMON` 进程）** 协调，直接通过私有高速互联网络从节点 2 内存拷贝至节点 1 内存。

### 典型 RAC 集群等待事件与治理策略

| 集群等待事件（Cluster Wait） | 内部含义 | 正常阈值 | 根因与生产调优动作 |
| :--- | :--- | :--- | :--- |
| `gc cr block 2-way` / `3-way` | 通过私网向远端节点请求一致读（CR）块，2 跳或经 Master 节点 3 跳返回 | `< 1.0ms` | 延迟高优先排查私网网卡丢包、交换机端口限速、MTU 不一致或 `LMS` 进程 CPU 饥饿 |
| `gc current block 2-way` / `3-way` | 通过私网请求当前可写数据块（DML 修改热点块） | `< 1.5ms` | 两个节点并发修改同一张热点表/同一索引块；通过 **Service 业务分片亲和** 隔离热点写 |
| `gc buffer busy acquire / release` | 多节点同时密集争抢同一数据块的修改权，发生剧烈跨节点块乒乓（Ping-Pong） | 应接近 `0` | 最常见于单调递增序列主键索引右侧热块：**必须使用 `CACHE 1000+ NOORDER` 序列**（或 18c+ `SCALABLE` 序列 / Hash 分区索引） |
| `gc cr/current block congested` | 远端节点 `LMS` 进程处理队列积压，无法及时响应块传输 | `0` | 宿主机 CPU 严重超卖或 `LMS` 实时调度优先级被抢占，先降负载并核查 `gcs_server_processes` |

```sql
-- 1. 监控 RAC 各节点 Cache Fusion 平均块传输耗时（正常应 < 1.5ms）
SELECT inst_id,
       ROUND(gc_cr_block_receive_time * 10 / NULLIF(gc_cr_blocks_received, 0), 2) AS avg_cr_ms,
       ROUND(gc_current_block_receive_time * 10 / NULLIF(gc_current_blocks_received, 0), 2) AS avg_cur_ms
FROM (
  SELECT inst_id,
         MAX(CASE WHEN name = 'gc cr block receive time' THEN value END) AS gc_cr_block_receive_time,
         MAX(CASE WHEN name = 'gc cr blocks received'    THEN value END) AS gc_cr_blocks_received,
         MAX(CASE WHEN name = 'gc current block receive time' THEN value END) AS gc_current_block_receive_time,
         MAX(CASE WHEN name = 'gc current blocks received'    THEN value END) AS gc_current_blocks_received
  FROM   gv$sysstat
  GROUP  BY inst_id
);

-- 2. 定位触发跨节点块争用（gc buffer busy）最严重的 Top 5 热点对象（表/索引）
SELECT owner, object_name, object_type, statistic_name, value
FROM   gv$segment_statistics
WHERE  statistic_name IN ('gc buffer busy', 'gc cr blocks received', 'gc current blocks received')
AND    value > 0
ORDER  BY value DESC
FETCH  FIRST 10 ROWS ONLY;

-- 3. 排查未加足够 CACHE 或误设 ORDER 的序列（RAC 性能第一杀手！）
SELECT sequence_owner, sequence_name, cache_size, order_flag
FROM   dba_sequences
WHERE  sequence_owner NOT IN ('SYS', 'SYSTEM')
AND    (cache_size < 100 OR order_flag = 'Y');
```

## 节点驱逐（Node Eviction）与脑裂排障

RAC 通过 **网络心跳（Network Heartbeat，默认 `misscount = 30s`）** 与 **磁盘心跳（Disk Heartbeat，默认 `disktimeout = 200s`）** 双向检测节点存活。一旦某节点因 OS 夯死、私网断链、CPU 100% 僵死导致心跳超时，CSSD（Cluster Synchronization Services Daemon）会果断将其**自我重启驱逐（Reboot / Eviction）**，防止脑裂污染共享磁盘数据。

发生意外节点驱逐后，按以下路径在 5 分钟内查明根因：

1. 检查被驱逐节点的 GI 告警日志：`$ORACLE_BASE/diag/crs/<hostname>/crs/trace/alert.log` 与 `ocssd.trc`，检索关键字 `eviction`、`missed checkins`、`voting file`。
2. 核查操作系统日志 `/var/log/messages`（是否触发 `OOM Killer`、网卡 `link down`、存储多路径 `multipathd` 链路闪断）。
3. 核查集群健康监控器 **CHM（Cluster Health Monitor）** 记录的宕机前 1 分钟精确 CPU/内存/网卡/磁盘指标：`oclumon dumpnodeview -n <node> -last "00:15:00"`。

## 常见误区与生产铁律

1. **以为 RAC 能线性无限扩展写入性能**：如果所有业务模块无差别打散到全部 RAC 节点同时更新同一批热点表，Cache Fusion 私网开销反而会让 2 节点吞吐低于单节点！**正确做法是按业务模块切分 Service（如 `svc_order` 首选节点 1、备选节点 2；`svc_pay` 首选节点 2、备选节点 1）**，实现“应用分片亲和 + 故障自动漂移高可用”。
2. **序列使用默认 `CACHE 20` 或 `ORDER`**：`ORDER` 强制全集群节点串行争夺 `SV` 队列锁，`CACHE 20` 导致每插入 20 行就要跨节点同步数据字典 `SEQ$` 块。RAC 下业务主键序列必须设为 `CACHE 1000` 以上且 `NOORDER`（或直接采用 18c+ `SCALE` 可扩展序列）。
3. **跨节点未配置严格时间同步**：RAC 要求各节点间时钟偏差严格控制在毫秒级，必须配置 `NTP/Chrony` 并禁用大跨度时钟回拨（启用 `-x` slew 平滑步进模式），否则会直接触发集群心跳误判与实例异常重启。
