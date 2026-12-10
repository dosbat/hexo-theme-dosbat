## 内存基线：Max Server Memory 精确预留模型

SQL Server 安装后的 `max server memory (MB)` 默认值为 **`2147483647`（约 2PB，即无上限）**——这是上线前必须修改的**第一号高危参数**！若不设上限，SQL Server 会持续吞噬物理内存直至操作系统触发外部内存压力（Memory Paging）或 Linux OOM Killer 强杀实例。

### 生产专用主机内存预留公式（Jonathan Kehayias / Microsoft 推荐）

为操作系统内核、驱动、监控代理、线程栈（每 Worker 约 2MB）与外部备份缓冲区留足余量：

- **基础预留**：`1 GB` 给 OS；
- **前 16 GB 物理内存**：每 `4 GB` 额外预留 `1 GB`（即 16GB 主机预留 `4 GB`）；
- **超过 16 GB 的部分**：每 `8 GB` 额外预留 `1 GB`；
- 若同机还运行了 SSIS / SSRS / 第三方杀毒或高并发链接服务器，需再额外扣减 `4~8 GB`。

| 宿主机物理内存 | 推荐预留给 OS 与外部开销 | `max server memory (MB)` 建议值 | `min server memory (MB)` 建议值 |
| :--- | :--- | :--- | :--- |
| `32 GB` | `6 GB` | `26624` (`26 GB`) | `8192` (`8 GB`) |
| `64 GB` | `10 GB` | `55296` (`54 GB`) | `16384` (`16 GB`) |
| `128 GB` | `18 GB` | `112640` (`110 GB`) | `32768` (`32 GB`) |
| `256 GB` | `34 GB` | `227328` (`222 GB`) | `65536` (`64 GB`) |

## 并行计算基线：MAXDOP 与 Cost Threshold for Parallelism

SQL Server 默认配置 `max degree of parallelism = 0`（单条查询可占满全部逻辑 CPU）与 `cost threshold for parallelism = 5`（沿用自 1990 年代的极低阈值），在现代多核 OLTP 主机上极易引发海量小查询并行切分与严重的 `CXPACKET` / 线程饥饿风暴。

| 参数 | 安装默认值 | 生产 OLTP 推荐基线 | 调优原理 |
| :--- | :--- | :--- | :--- |
| `cost threshold for parallelism (CTFP)` | `5`（过低！） | **`50`**（视负载在 `35~80` 微调） | 过滤微小查询走高效单线程，避免无谓的并行协调开销 |
| `max degree of parallelism (MAXDOP)` | `0`（不限核） | 单 NUMA ≤ 8 核配与核数相等；> 8 核配 **`8`**（绝不跨 NUMA 节点） | 限制单查询最大线程数，避免跨 NUMA 远程内存访问延迟与独占 CPU |
| `optimize for ad hoc workloads` | `0`（关闭） | **`1`（开启）** | 单次即席查询首次编译仅缓存 `~300B` 计划存根（Stub），防 Plan Cache 膨胀 |
| `backup compression default` | `0`（关闭） | **`1`（开启）** | 备份体积缩小 `60%~80%`，显著降低磁盘与网络吞吐瓶颈 |
| `remote admin connections` | `0`（关闭） | **`1`（开启）** | 允许远程通过 **DAC（专用管理员连接）**接入濒死挂起实例急救 |

```sql
-- 生产新实例一键基线化配置脚本（以 32 核双 NUMA / 128GB 内存专用主机为例）
EXEC sp_configure 'show advanced options', 1;
RECONFIGURE;

EXEC sp_configure 'max server memory (MB)', 112640;
EXEC sp_configure 'min server memory (MB)', 32768;
EXEC sp_configure 'cost threshold for parallelism', 50;
EXEC sp_configure 'max degree of parallelism', 8;
EXEC sp_configure 'optimize for ad hoc workloads', 1;
EXEC sp_configure 'backup compression default', 1;
EXEC sp_configure 'remote admin connections', 1;
RECONFIGURE WITH OVERRIDE;

-- 查看关键配置运行值（run_value）与设定值（value_in_use）是否一致
SELECT name, value_in_use, description
FROM sys.configurations
WHERE name IN (
    'max server memory (MB)', 'min server memory (MB)',
    'cost threshold for parallelism', 'max degree of parallelism',
    'optimize for ad hoc workloads', 'backup compression default',
    'remote admin connections'
);
```

## 操作系统核心权限：LPIM、IFI 与磁盘对齐

数据库性能不仅取决于实例参数，操作系统底层权限与存储对齐对稳定性影响极大：

### 1. 即时文件初始化（IFI — Perform Volume Maintenance Tasks）

默认情况下，SQL Server 创建数据库、还原备份或触发数据文件自动增长时，Windows 会强制向新分配的磁盘块**全量写零（Zeroing）**——还原一个 500GB 数据库光写零就会白耗 15 分钟。将 SQL Server 服务账户加入本地安全策略 **`Perform Volume Maintenance Tasks` (`SeManageVolumePrivilege`)** 后，数据文件（`.mdf/.ndf`）扩展瞬间完成。

> 注意：**事务日志文件（`.ldf`）不受 IFI 加速**，在任何版本下扩容仍必须清零写盘（防止崩溃恢复读到旧残留磁盘垃圾）。因此 `.ldf` 更应提前预分配合理初始容量。

### 2. 锁定内存页（LPIM — Lock Pages in Memory）

将 SQL Server 服务账户加入 **`Lock Pages in Memory` (`SeLockMemoryPrivilege`)** 策略后，SQL Server 通过 AWE API 分配 Buffer Pool，可彻底防止 Windows OS 在外部短暂内存波动时把 SQL Server 的热缓冲池页换出到硬盘 `pagefile.sys`（导致实例瞬间假死）。**前提**：必须先合理配置 `max server memory`，否则 LPIM 会让操作系统自身彻底缺内存崩溃！

### 3. NTFS 64KB 簇对齐与电源计划

- **64KB 分配单元大小**：SQL Server 以 1 个 Extent（`8 × 8KB = 64KB`）为区分配和预读单位。格式化数据盘、日志盘与 TempDB 盘时必须指定 **NTFS 64KB 簇（Allocation Unit Size）**，避免跨簇读写放大（I/O 分裂）。
- **高性能电源计划（High Performance）**：物理机 BIOS 与 Windows/Linux OS 必须关闭节能降频（C-States / Balanced 模式），否则低频 CPU 会直接拉长单线程 SQL 耗时 `30%~50%`。
- **SQL Server on Linux 关键内核项**：部署 `tuned-adm profile mssql`、关闭 Transparent Huge Pages、调整 `vm.swappiness = 1` 与 `vm.dirty_background_ratio = 3`。

```sql
-- 在 T-SQL 中一键核验当前实例的 LPIM 与 IFI 是否已真正生效
SELECT
    servicename,
    service_account,
    instant_file_initialization_enabled AS ifi_enabled
FROM sys.dm_server_services
WHERE servicename LIKE 'SQL Server (%';

SELECT
    sql_memory_model_desc  -- 返回 LOCK_PAGES 表示 LPIM 已生效，CONVENTIONAL 表示未开启
FROM sys.dm_os_sys_info;
```

```powershell
# PowerShell 核查 Windows 磁盘分区簇大小（应为 65536 字节）与当前电源计划
Get-CimInstance -ClassName Win32_Volume |
    Where-Object { $_.DriveLetter -in 'D:','E:','T:' } |
    Select-Object DriveLetter, Label, FileSystem, BlockSize | Format-Table -AutoSize

powercfg /getactivescheme
```
