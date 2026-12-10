## 实例与数据库分离模型

![Oracle SGA/PGA 内存与后台进程架构](/manual-assets/diagrams/oracle-architecture.svg)

Oracle 严格区分**数据库实例（Instance）**与**物理数据库（Database）**：

- **Oracle Instance**：驻留在操作系统内存中的共享内存区域（`SGA`）与一组后台进程（`DBWn`、`LGWR`、`CKPT`、`SMON`、`PMON` 等）的集合。实例是临时的，随 `STARTUP` 创建、随 `SHUTDOWN` 销毁。
- **Oracle Database**：持久化存储在磁盘或 ASM 磁盘组上的物理文件集合，包括数据文件（Datafiles）、控制文件（Control Files）与联机重做日志文件（Online Redo Logs）。

单机环境下实例与数据库为 `1:1` 关系；在 **Oracle RAC** 集群中，多个节点上的多个实例共同挂载并读写同一套共享存储上的物理数据库（`N:1`）。Oracle 19c/21c/23ai 进一步引入多租户（Multitenant）模式，但底层实例内存与后台进程机制保持一致。

## SGA 与 PGA 内存架构

Oracle 的内存管理核心围绕 **SGA（System Global Area，系统全局区）** 和 **PGA（Program Global Area，程序全局区）** 展开：

| 内存组件 | 所属区域 | 核心职责与内部机制 | 生产调优与监控要点 |
| :--- | :--- | :--- | :--- |
| `Database Buffer Cache` | SGA | 缓存从数据文件读取的数据块（默认 `8KB`），通过改进型 LRU 与 Touch Count 算法管理热冷块，维护脏块（Dirty）与一致读块（CR） | 命中率低于 `95%` 或 `db file sequential read` 飙升时评估扩容；可独立配置 `KEEP` / `RECYCLE` 池隔离核心表与大表 |
| `Shared Pool` | SGA | 由 `Library Cache`（缓存 SQL 解析树、执行计划、PL/SQL 字节码）与 `Data Dictionary Cache`（行缓存，存表/权限元数据）组成 | 杜绝不带绑定变量的字面量 SQL 导致硬解析暴涨、共享池碎片化及 `ORA-04031`；关注 `library cache: mutex X` 等待 |
| `Redo Log Buffer` | SGA | 环形内存缓冲区，暂存 DML/DDL 产生的重做矢量（Redo Vector），顺序写入磁盘 | 现代 19c/23ai 自动按 CPU 核数计算（通常 `32MB~256MB`），过大反而增加单次刷盘延迟，切勿盲目设至 GB 级 |
| `Large Pool` | SGA | 为 RMAN 备份 I/O 缓冲、并行查询（PX）消息缓冲、Shared Server UGA 提供大块连续内存 | 独立配置 `large_pool_size` 可防止 RMAN/并行查询挤占 `Shared Pool` 导致业务 SQL 换出 |
| `Streams / In-Memory` | SGA | `Streams Pool` 服务于 GoldenGate/Data Pump；`In-Memory Area`（选件）提供列式内存加速分析查询 | 使用 Data Pump 高并发导入导出时适当调大 `streams_pool_size`（如 `512M`）防 `ORA-04031` |
| `PGA (UGA / Work Area)` | 进程私有 | 每个 Server Process 独占，存放排序区（Sort Area）、哈希连接区（Hash Area）、会话变量与游标状态 | 生产必须设定 `pga_aggregate_target` 与硬上限 `pga_aggregate_limit`（防 OOM Killer 杀进程）；关注 `Workarea Onepass/Multipass` 比例 |

> 生产内存铁律：在 Linux 大内存宿主机（SGA ≥ `8GB`）上，**必须使用 ASMM（`sga_target` + `pga_aggregate_target`，且 `memory_target=0`）并强制开启 Linux HugePages**。Oracle AMM（`memory_target > 0`）基于 `/dev/shm`（tmpfs）无法使用 HugePages，会导致页表（PageTables）暴涨数 GB 并触发严重 Swap 抖动。

```sql
-- 1. 查看当前 SGA 各动态组件实际分配大小（单位：MB）
SELECT component,
       ROUND(current_size / 1024 / 1024) AS cur_mb,
       ROUND(min_size / 1024 / 1024)     AS min_mb,
       ROUND(max_size / 1024 / 1024)     AS max_mb,
       last_oper_type,
       TO_CHAR(last_oper_time, 'YYYY-MM-DD HH24:MI:SS') AS last_resize
FROM   v$sga_dynamic_components
WHERE  current_size > 0
ORDER  BY current_size DESC;

-- 2. 查看 PGA 使用量、硬上限与缓存命中率
SELECT name,
       CASE WHEN unit = 'bytes' THEN ROUND(value / 1024 / 1024, 1) || ' MB'
            ELSE TO_CHAR(value) END AS metric_val
FROM   v$pgastat
WHERE  name IN (
  'aggregate PGA target parameter',
  'aggregate PGA auto target',
  'total PGA inuse',
  'total PGA allocated',
  'maximum PGA allocated',
  'cache hit percentage'
);
```

## 核心后台进程协同机制

当客户端发起 `UPDATE` 并 `COMMIT` 时，Server Process 仅修改内存中的数据块并写入 `Redo Log Buffer`，磁盘持久化由专业后台进程异步/同步协同完成：

| 进程 | 全称与数量 | 核心职责 | 触发条件与异常信号 |
| :--- | :--- | :--- | :--- |
| `LGWR` | Log Writer（1 个主进程 + LGnn 从进程） | 将 `Redo Log Buffer` 顺序写入联机重做日志（WAL 机制） | `COMMIT` 同步触发、每 3 秒、缓冲满 1/3 或达到 1MB、`DBWn` 刷脏前先写日志（Write-Ahead）；高并发小事务瓶颈表现为 `log file sync` |
| `DBWn` | Database Writer（默认 `CPU/8`，最多 100 个） | 将 `Buffer Cache` 中的脏块批量异步刷入数据文件 | 检查点推进、脏块队列达到阈值、扫描 LRU 找不到空闲块、表空间 `OFFLINE`/`READ ONLY`；写入慢会导致 `free buffer waits` |
| `CKPT` | Checkpoint Process | 通知 `DBWn` 刷脏，并将最新检查点位置（Checkpoint SCN）更新至**数据文件头与控制文件** | 增量检查点每 3 秒推进一次、日志切换（Log Switch）时触发；若归档或刷脏跟不上会报 `Checkpoint not complete` |
| `SMON` | System Monitor | 实例崩溃重启后的自动实例恢复（Instance Recovery：前滚 Redo + 回滚未提交事务）、清理临时段与合并空闲区 | 异常宕机重启耗时过长时需核查 `fast_start_mttr_target` 与大事务回滚进度（`v$fast_start_transactions`） |
| `PMON` / `LREG` | Process Monitor / Listener Registration | `PMON` 清理异常中断的用户进程、释放其持有的行锁与缓冲区；12c+ 起由 `LREG` 专门负责向监听动态注册服务 | 会话被 `KILL` 后长时间处于 `KILLED` 状态，通常是等待 `PMON` 回滚大事务 |
| `ARCn` | Archiver（最多 30 个） | 归档模式（ARCHIVELOG）下将写满的联机重做日志复制为归档日志，并向 Data Guard 备库传输 | 归档目录满会导致整个数据库挂起并报错 `ORA-00257` |
| `MMON` / `MMNL` | Manageability Monitor | `MMON` 每小时采集 AWR 快照并执行 ADDM 诊断；`MMNL` 负责每秒将 ASH 内存样本刷入磁盘 | 切勿随意杀掉 `MMON`，否则 AWR 快照中断 |

## 物理存储结构与逻辑层级映射

Oracle 将逻辑存储管理与操作系统物理文件彻底解耦，形成五级层次结构：

```text
Database (物理库)
 └── Tablespace (表空间, 逻辑容器) ── 1:N ──> Datafile (物理 .dbf / ASM 文件)
      └── Segment (段: 表段 / 索引段 / LOB段 / Undo段)
           └── Extent (区: 连续分配的数据块集合, 减少空间分配开销)
                └── Oracle Block (块: 最小 I/O 单元, 默认 8KB, 可选 16K/32K)
```

三大关键物理文件在实例启动（`NOMOUNT` → `MOUNT` → `OPEN`）各阶段的作用如下：

1. **参数文件（SPFILE/PFILE，NOMOUNT 阶段读取）**：决定 SGA 大小、进程上限与控制文件路径。`NOMOUNT` 阶段仅分配 SGA 并拉起后台进程。
2. **控制文件（Control Files，MOUNT 阶段读取）**：记录数据库名（DBID）、全部数据文件/联机日志路径、当前日志序列号（Sequence#）、Checkpoint SCN 与 RMAN 备份元数据。**生产必须至少双路复用（Multiplexing）到不同物理磁盘或 ASM 磁盘组**。
3. **联机重做日志（Online Redo Logs，OPEN 阶段校验）**：按日志组（Group）循环写入，至少配置 **3~6 组**，每组包含 2 个多路复用成员（Member）。生产高写入库建议单组大小 `2GB~4GB`，控制日志切换频率在 **每小时 2~4 次**（即每 15~30 分钟切换一次），避免过于频繁切换引发检查点风暴。

```sql
-- 巡检控制文件多路复用状态与联机重做日志切换频率（近 24 小时按小时统计）
SELECT status, name FROM v$controlfile;

SELECT group#, thread#, ROUND(bytes/1024/1024) AS size_mb, members, archived, status
FROM   v$log
ORDER  BY thread#, group#;

SELECT TO_CHAR(first_time, 'YYYY-MM-DD HH24') AS switch_hour,
       COUNT(*) AS switches_per_hour
FROM   v$log_history
WHERE  first_time >= SYSDATE - 1
GROUP  BY TO_CHAR(first_time, 'YYYY-MM-DD HH24')
ORDER  BY switch_hour DESC;
```

## 常见误区与生产巡检要点

1. **盲目追求 99.9% 的 Buffer Cache 命中率**：糟糕的嵌套循环索引扫描反复读取同一批热点块也能刷出 `99.9%` 的假高命中率，真正应关注的是 `AWR Top Timed Events` 中的 `DB Time` 占比与物理读延迟（单块读 `db file sequential read` 应 `< 5ms`）。
2. **联机日志过小导致频繁 Log Switch**：默认安装常给出 `200MB` 的 Redo Log，大批量导入或高并发交易下每秒切换一次，迅速触发 `log file switch (checkpoint incomplete)` 阻塞全库写入。上线前务必按峰值每分钟日志产出量的 `15~20` 倍规划单组容量。
3. **忽视控制文件自动备份**：即使做了双路复用，仍应在 RMAN 中强制开启 `CONFIGURE CONTROLFILE AUTOBACKUP ON`，确保任何表空间结构变更后控制文件与 SPFILE 自动持久化至恢复区。
