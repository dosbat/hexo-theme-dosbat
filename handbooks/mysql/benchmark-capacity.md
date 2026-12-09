## `sysbench` 标准化压测方法与避坑原则

任何未经量化基准压测就上线的数据库集群，都是在生产环境里“裸奔”。`sysbench` 是 MySQL 业界最通用的 OLTP 基准压测工具，但新手极易犯下**“测空气”**的致命错误——只造 1 张表、10 万行数据（仅几十 MB），全部数据常驻 `Buffer Pool`，压测结果反映的只是纯 CPU 计算能力，完全掩盖了真实磁盘 IOPS、脏页刷盘与锁竞争瓶颈。

生产级 `sysbench` 压测必须遵守三条硬原则：
1. **数据规模必须压穿内存或匹配真实热冷比**：若评估磁盘 I/O 与刷脏极限，数据集体积应达到 `innodb_buffer_pool_size` 的 `1.5x ~ 3x`（例如 `32G` Buffer Pool 准备约 `60GB` 数据：16 张表 × 每表 `1500 万` 行）；若评估核心热数据峰值，可设为 Buffer Pool 的 `70%` 并明确标注为 Memory-Bound 基准。
2. **施压机与数据库必须物理分离**：`sysbench` 本身在高并发下会消耗大量 CPU，切忌在 MySQL 宿主机本地起压测，应部署在同机房万兆内网独立压测机。
3. **单轮压测时长不少于 `300s` 且必须预热**：短于 60 秒的压测可能尚未触发 `Redo Log Checkpoint` 推进与后台剧烈刷脏，导致 TPS 虚高。

```bash
#!/usr/bin/env bash
# sysbench 1.0+ MySQL 8.0 标准化 OLTP 混合读写压测脚本
set -euo pipefail

DB_HOST="10.0.10.10"
DB_PORT="3306"
DB_USER="sbtest"
DB_PASS="BenchPass#2026"
DB_NAME="sbtest"
TABLES=16
TABLE_SIZE=10000000   # 16 * 1000万行 ≈ 38GB，按实际 Buffer Pool 规模等比调整

# 阶段 1：准备压测数据（16 线程并行造数）
sysbench /usr/share/sysbench/oltp_read_write.lua \
  --mysql-host="${DB_HOST}" --mysql-port="${DB_PORT}" \
  --mysql-user="${DB_USER}" --mysql-password="${DB_PASS}" \
  --mysql-db="${DB_NAME}" \
  --tables="${TABLES}" --table-size="${TABLE_SIZE}" \
  --threads=16 \
  prepare

# 阶段 2：多并发梯度压测（16 -> 32 -> 64 -> 128 -> 256 线程，定位性能拐点）
for THREADS in 16 32 64 128 256; do
  echo "===== Running oltp_read_write with ${THREADS} threads ====="
  sysbench /usr/share/sysbench/oltp_read_write.lua \
    --mysql-host="${DB_HOST}" --mysql-port="${DB_PORT}" \
    --mysql-user="${DB_USER}" --mysql-password="${DB_PASS}" \
    --mysql-db="${DB_NAME}" \
    --tables="${TABLES}" --table-size="${TABLE_SIZE}" \
    --threads="${THREADS}" \
    --time=300 \
    --warmup-time=30 \
    --report-interval=10 \
    --rand-type=pareto \
    --mysql-ignore-errors=1213,1205 \
    run | tee "sb_rw_${THREADS}t_$(date +%Y%m%d_%H%M).log"
  sleep 60   # 每轮之间留出 60s 观察脏页回落与系统恢复平稳
done

# 阶段 3：压测结束清理数据
# sysbench /usr/share/sysbench/oltp_read_write.lua --mysql-host=... cleanup
```

> 参数技巧：线上业务普遍符合二八定律，建议指定 `--rand-type=pareto`（帕累托热点分布）替代默认的 `special`/`uniform`，更真实地还原热点页争抢与行锁冲突。

## 压测指标解读：TPS、QPS、P95/P99 与性能拐点定位

典型的 `sysbench oltp_read_write` 单轮汇总报告如下（每个事务默认包含 14 条读 + 4 条写 + 2 条 `BEGIN/COMMIT` = 20 条 SQL）：

```text
SQL statistics:
    queries performed:
        read:                            19251400
        write:                           5500400
        other:                           2750200
        total:                           27502000
    transactions:                        1375100 (4583.42 per sec.)
    queries:                             27502000 (91668.40 per sec.)
    ignored errors:                      142    (0.47 per sec.)

Latency (ms):
         min:                                    2.18
         avg:                                   13.95
         max:                                  284.61
         95th percentile:                       24.38
```

### 梯度拐点分析与瓶颈定性表

压测时务必在数据库节点同步开启 `iostat -xmt 1`、`vmstat 1` 与 `pidstat -u 1`，将梯度压测结果绘制成下表定位**最佳工作点（Knee of the Curve）**：

| 并发线程数 | TPS | QPS | P95 延迟 | 系统观测表征 | 阶段结论与瓶颈判断 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `16` | `2,480` | `49,600` | `8.2ms` | CPU `38%`，NVMe `%util 22%` | 负载不足，资源尚未吃满 |
| `32` | `4,120` | `82,400` | `12.6ms` | CPU `68%`，NVMe `%util 45%` | 线性扩展良好，高性价比工作区 |
| `64` | `4,583` | `91,668` | `24.4ms` | CPU `86%`，NVMe `%util 72%` | **性能拐点（最佳容量上限）** |
| `128` | `4,410` | `88,200` | `58.9ms` | CPU `96%`，`cs` 上下文切换翻倍 | 出现锁/CPU 争抢，吞吐见顶回落、尾延迟激增 |
| `256` | `3,890` | `77,800` | `142.3ms` | `Threads_running` 堆积，Checkpoint 抖动 | 严重过载区，生产并发绝不允许进入此区间 |

- **判断 I/O 瓶颈**：`iostat -xmt 1` 中 `%util` 持续 `> 90%`、`w_await > 10ms`，同时 `SHOW ENGINE INNODB STATUS` 显示 `Log sequence number - Last checkpoint at` 接近 Redo 总容量上限，需调大 `innodb_redo_log_capacity`、`innodb_io_capacity` 或升级更高 IOPS 的 NVMe 磁盘。
- **判断 CPU / 锁瓶颈**：CPU `%usr` 接近 `100%` 而磁盘闲置，使用 `perf top -p $(pidof mysqld)` 若见到大量 `ut_delay` / `mutex_spin` / `btr_search_latch`，可评估关闭 `innodb_adaptive_hash_index=OFF` 并限制应用侧并发连接池上限。

## Linux 内核、文件系统与存储栈调优

硬件再强，若操作系统默认配置拖后腿（如触发 Swap、NUMA 跨节点分配或 THP 内存整理停顿），MySQL 依然会周期性卡死数秒。生产宿主机交付前必须固化以下底座基线：

### 1. 存储阵列与文件系统挂载

- **阵列级别**：物理机强烈推荐 **NVMe SSD + RAID 10**（禁止对高频写数据库使用 RAID 5/6，其奇偶校验写惩罚会腰斩随机写 IOPS）；云盘优先选用 ESSD PL2/PL3 或 AWS gp3/io2。
- **文件系统与挂载项**：优先选用 **XFS**（大文件并发写入与 `ftruncate` 删除大表时延迟远优于 ext4），在 `/etc/fstab` 中禁用访问时间戳写放大：

```text
# /etc/fstab 数据盘挂载基线（XFS + 关闭 atime 更新）
UUID=8f3c-xxxx-xxxx  /data/mysql  xfs  defaults,noatime,nodiratime,allocsize=64m  0 0
```

- **块设备 I/O 调度器**：NVMe SSD 队列深度极高，调度器应设为 `none`（noop）；SATA/SAS SSD 设为 `mq-deadline`（通过 `cat /sys/block/nvme0n1/queue/scheduler` 核验）。

### 2. Linux 内核参数、禁用 THP 与 NUMA 交错分配

```ini
# /etc/sysctl.d/99-mysql.conf（执行 sysctl --system 生效）
# 尽量避免使用 Swap（设为 1 而非 0，防止极端内存紧张时触发内核直接 OOM Kill mysqld）
vm.swappiness = 1

# 控制操作系统脏页比例，防止批量刷脏造成瞬间 I/O 卡顿（配合 innodb_flush_method=O_DIRECT）
vm.dirty_background_ratio = 5
vm.dirty_ratio = 15

# 放大异步 I/O 请求上限与 TCP 半/全连接队列，适配高并发短连接冲击
fs.aio-max-nr = 1048576
net.core.somaxconn = 4096
net.ipv4.tcp_max_syn_backlog = 4096
net.ipv4.tcp_tw_reuse = 1
```

```bash
# 1. 彻底关闭透明大页 THP（THP 后台内存碎片整理会导致 mysqld 秒级 STW 抖动！）
echo never > /sys/kernel/mm/transparent_hugepage/enabled
echo never > /sys/kernel/mm/transparent_hugepage/defrag
# 永久生效：在 /etc/default/grub 的 GRUB_CMDLINE_LINUX 追加 transparent_hugepage=never 并重建 grub

# 2. 解决多路 CPU 的 NUMA 内存偏斜（Swap Insanity）
# 在 my.cnf 中开启：innodb_numa_interleave = ON
# 或在 systemd 服务中通过 numactl 启动：ExecStart=/usr/bin/numactl --interleave=all /usr/sbin/mysqld

# 3. 核验 systemd 文件句柄与进程数上限（避免报 Too many open files）
# /etc/systemd/system/mysqld.service.d/limits.conf
# [Service]
# LimitNOFILE=655350
# LimitNPROC=655350
```

## 生产容量规划：内存、IOPS 与磁盘空间精确核算

容量规划的核心原则是**“按峰值留余量、按 2 年增长算空间、水位线不超过 70%”**：

1. **内存核算公式**：
   - `Buffer Pool` 占用专用宿主机总内存的 `65% ~ 75%`（建议覆盖活跃热数据及核心索引的 `100%`，至少确保近 `7~30` 天高频数据常驻内存）。
   - 预留 `15% ~ 20%` 给 OS 内核、文件系统缓存、`Log Buffer` 与连接线程内存（单连接空闲约几百 KB，复杂排序/连接操作瞬时可涨至 `8MB~32MB`）。
2. **磁盘空间核算公式（以 2 年规划期为例）**：
   - `所需总磁盘 >= [ (当前数据与索引 + 24个月增量) × 1.35（碎片与 Online DDL 临时拷贝余量） + Binlog 保留体积 + Redo/Undo 固定空间 + 本地临时备份中转区 ] / 0.70`。
   - 示例：当前库 `300GB`，月增 `25GB`，2 年后达 `900GB`；乘以 `1.35` 碎片与 DDL 系数为 `1215GB`；Binlog 日增 `40GB` 保留 7 天需 `280GB`；Redo/Undo 预留 `50GB`；总有效占用约 `1545GB`。按 `70%` 安全红线反推，**至少配置 `2.2TB ~ 2.5TB` NVMe 数据盘**。

| 实例规格 | 建议 `Buffer Pool` | 典型安全峰值 TPS（双一落盘） | 适用业务画像 |
| :--- | :--- | :--- | :--- |
| **8C / 16G** | `10G` | `800 ~ 1,500` | 中小型内部系统、低频后台管理、开发测试环境 |
| **16C / 64G** | `44G` | `3,000 ~ 5,500` | 标准生产核心业务库、常规电商/SaaS 主实例 |
| **32C / 128G** | `92G` | `6,500 ~ 11,000` | 高并发核心交易库、高频读写混合集群 |
| **64C / 256G** | `180G` | `12,000 ~ 20,000+` | 头部超高并发单库上限（超出此规格应优先分库分表或分布式架构） |

## 上线前压测验收与容量评审 Checklist

- [ ] **OS 底座验收入库**：已验证 `THP=never`、`vm.swappiness=1`、`noatime` 挂载、`LimitNOFILE >= 655350` 及 NUMA 交错分配生效。
- [ ] **双一持久化条件下压测**：压测必须在 `innodb_flush_log_at_trx_commit=1` 与 `sync_binlog=1` 生产一致配置下完成，严禁靠调成 `0` 刷出虚假高分。
- [ ] **已明确吞吐拐点与 P99 红线**：已记录 `16/32/64/128` 线程梯度报告，生产限流阈值设定在拐点 TPS 的 `70%` 以内。
- [ ] **磁盘与 Binlog 空间双冗余**：已按 24 个月增长率 + 单最大表 Online DDL 临时副本 + 7 天 Binlog 核算磁盘，峰值不超 `70%`。
- [ ] **保留压测基线档案**：将 `my.cnf`、`sysctl` 配置与 `sysbench` 日志归档，作为后续版本升级或硬件扩容的回归对比基线。
