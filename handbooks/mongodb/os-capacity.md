## 存储与文件系统基线：XFS、`noatime` 与预读调优

WiredTiger 存储引擎的并发随机读写、Copy-on-Write Checkpoint 刷盘及 Journal WAL 顺序写，对底层 Linux 文件系统与块设备行为极为敏感。任何默认通用桌面/Web 服务器配置直接上线 MongoDB，往往在高负载下出现剧烈的 P99 延迟毛刺。

### 为什么官方强制推荐 XFS？

MongoDB 官方生产手册明确要求 Linux 节点使用 **XFS** 而非 `ext4`：
- **消除 Checkpoint `fsync` 锁竞争**：WiredTiger 每 60 秒会对数百乃至上千个 `.wt` 数据/索引文件集中执行脏页刷盘与 `fsync`。`ext4` 的日志与元数据锁在高并发多文件写入下容易产生严重争抢，导致整库出现 500ms~3s 的周期性停顿；而 XFS 采用按 Allocation Group 并行化设计的元数据与异步 IO 引擎，延迟曲线显著平稳。
- **挂载选项优化**：在 `/etc/fstab` 中必须启用 `noatime`（禁止每次读操作更新文件 inode 访问时间戳，彻底消除“读变写”放大）。

### 降低块设备预读（Readahead）防随机 IO 放大

Linux 内核默认的块设备预读值通常为 `256`~`4096` sectors（128KB~2MB），适合顺序读大视频/日志文件；但数据库以 **4KB~32KB 的随机点查** 为主，大预读会导致内核把大量无关冷数据块读入 OS Page Cache，既浪费宝贵 NVMe IOPS 带宽，又挤出真正的热页。生产环境应将预读值调低至 **`8`~`32` sectors（4KB~16KB）**：

```bash
# 1. 格式化数据盘为 XFS 并配置 /etc/fstab 持久化挂载
mkfs.xfs -f /dev/nvme1n1
mkdir -p /data/mongodb
echo "/dev/nvme1n1  /data/mongodb  xfs  defaults,noatime,nodiratime  0 0" >> /etc/fstab
mount -a

# 2. 调低块设备预读至 32 sectors (16KB)，并检查当前值
blockdev --setra 32 /dev/nvme1n1
blockdev --getra /dev/nvme1n1

# 3. 通过 udev 规则持久化预读与 IO 调度器（NVMe 选 none，SATA SSD 选 mq-deadline）
cat <<'EOF' > /etc/udev/rules.d/85-mongodb-disk.rules
ACTION=="add|change", KERNEL=="nvme[0-9]n[0-9]", ATTR{bdi/read_ahead_kb}="16", ATTR{queue/scheduler}="none"
ACTION=="add|change", KERNEL=="sd[a-z]", ATTR{queue/rotational}=="0", ATTR{bdi/read_ahead_kb}="16", ATTR{queue/scheduler}="mq-deadline"
EOF
udevadm control --reload-rules && udevadm trigger
```

## Linux 内存、THP、Swap 与 NUMA 内核调优

数据库延迟抖动 70% 源于操作系统内存管理干预，以下四项内核调优是生产上线前的必检红线：

| 内核优化项 | 生产推荐值 | 忽视该项引发的典型故障 |
| :--- | :--- | :--- |
| **Transparent Huge Pages (THP)** | `enabled=never`, `defrag=never` | 2MB 大页分配与 `khugepaged` 后台压缩整理导致 WiredTiger 小页碎片化、周期性 CPU 飙升与 STW 停顿 |
| **Swap 倾向 (`vm.swappiness`)** | `1`（或直接 `swapoff -a`） | 内核将活跃的 WiredTiger Cache 换出至磁盘 Swap，查询延迟从 `1ms` 暴跌至 `500ms+` |
| **NUMA 内存分配策略** | `numactl --interleave=all` + `vm.zone_reclaim_mode=0` | 双路服务器内存耗尽 Node 0 后触发局部 Swap Insanity，即使 Node 1 仍剩几十 GB 空闲内存 |
| **脏页刷盘与映射上限** | `vm.dirty_background_ratio=5`, `vm.dirty_ratio=15`, `vm.max_map_count=128000` | 脏页堆积到默认 20%+ 后集中阻塞式暴刷，引发磁盘 IO 队列瞬间打满 |

### 永久关闭 THP 与内核参数落地脚本

```bash
# 1. 创建 systemd 服务在每次开机且 mongod 启动前永久禁用 THP
cat <<'EOF' > /etc/systemd/system/disable-thp.service
[Unit]
Description=Disable Transparent Huge Pages (THP) for MongoDB
DefaultDependencies=no
After=sysinit.target local-fs.target
Before=mongod.service

[Service]
Type=oneshot
ExecStart=/bin/sh -c 'echo never > /sys/kernel/mm/transparent_hugepage/enabled && echo never > /sys/kernel/mm/transparent_hugepage/defrag'

[Install]
WantedBy=basic.target
EOF
systemctl daemon-reload && systemctl enable --now disable-thp.service

# 2. 写入 sysctl 持久化内核基线
cat <<'EOF' > /etc/sysctl.d/99-mongodb.conf
vm.swappiness = 1
vm.zone_reclaim_mode = 0
vm.dirty_background_ratio = 5
vm.dirty_ratio = 15
vm.max_map_count = 128000
net.core.somaxconn = 4096
net.ipv4.tcp_keepalive_time = 120
net.ipv4.tcp_keepalive_intvl = 30
net.ipv4.tcp_keepalive_probes = 3
EOF
sysctl --system
```

## `ulimit` 句柄、线程上限与 systemd 服务加固

MongoDB 为每个集合、每个索引以及每个客户端 TCP 连接均需占用文件描述符（FD）与工作线程；默认的 `1024` 上限在生产集群启动几分钟内就会抛出 `Too many open files` 或 `pthread_create failed`。

对于使用 `systemd` 托管的现代 Linux 发行版，`/etc/security/limits.conf` **不会对 systemd 启动的守护进程生效**，必须通过 `systemd` drop-in 配置注入 `LimitNOFILE`、`LimitNPROC` 及 `numactl --interleave=all`：

```ini
# /etc/systemd/system/mongod.service.d/override.conf
[Service]
LimitFSIZE=infinity
LimitCPU=infinity
LimitAS=infinity
LimitMEMLOCK=infinity
LimitNOFILE=64000
LimitNPROC=64000
TasksMax=infinity
ExecStart=
ExecStart=/usr/bin/numactl --interleave=all /usr/bin/mongod --config /etc/mongod.conf
```

重载重启后，务必直接读取内核 `/proc` 视图二次确认实际生效值（而非盲信配置文件）：

```bash
systemctl daemon-reload && systemctl restart mongod

# 核验实际生效的句柄/进程上限、THP 状态及 NUMA 策略
cat /proc/$(pidof mongod)/limits | grep -E "open files|processes|address space"
cat /sys/kernel/mm/transparent_hugepage/enabled
numactl --show
```

## Working Set 容量规划：内存、磁盘与 IOPS 估算公式

MongoDB 高性能运行的核心前提是：**Working Set（热工作集）必须能够完整常驻 WiredTiger Internal Cache**，确保热数据与索引查询的缓存命中率稳定在 **98% 以上**。

### 1. 核心内存容量公式

```text
Working Set = 活跃索引总大小 (Active Indexes) + 热数据未压缩体积 (Hot Data Uncompressed)

所需 WiredTiger Cache >= Working Set * 1.25  (预留 20% 脏页与驱逐缓冲空间)
所需物理内存 (RAM)    >= WiredTiger Cache * 2 + (Max_Connections * 1MB) + Aggregation_Headroom
```

**生产实战算例**：某电商订单库累计 5 亿条文档，单条原始 BSON 平均 `1.2KB`（总未压缩数据约 `600GB`），业务 95% 查询集中在近 30 天热订单（占总量 10%，约 `60GB` 未压缩数据），该集合建有 4 个复合索引总计 `45GB`（活跃热索引约 `18GB`），并发峰值连接数 `3000`：
- **Working Set**：`60GB（热数据） + 18GB（活跃索引） = 78GB`
- **WiredTiger Cache 需求**：`78GB * 1.25 ≈ 98GB`
- **节点物理内存规格**：若采用单副本集承载，需 `98GB * 2 + 3GB ≈ 200GB`（即 **256GB RAM** 机型）；若单机预算受限（如 **64GB/128GB RAM**），则必须在上线初期规划 **3~4 个分片（Sharded Cluster）**，将 Working Set 均摊到各分片内存内。

### 2. 磁盘空间与 IOPS 写放大估算

- **磁盘容量公式**：
  - `Data_On_Disk = Raw_Data / Compression_Ratio`（`zstd` 约 `3.5x`，`snappy` 约 `2.5x`）
  - `Total_Disk = (Data_On_Disk + Total_Indexes + Oplog_72h) * 1.6`（预留 60% 冗余，用于未来 12 个月增长、`compact` 整理、临时归并排序与避免盘满触发只读保护）。
- **IOPS 与写放大系数**：MongoDB 单次业务写操作底层会触发 **Journal WAL 写 + Oplog 写 + 集合数据页 Checkpoint 刷脏 + N 个二级索引页修改**，实际落盘写放大系数通常为 **3x~8x**。例如峰值 5,000 WPS 且含 4 个索引的核心库，底层云盘/NVMe 需至少提供 **15,000~25,000 稳定随机 IOPS**。

### 线上库实测 Working Set 与缓存命中率脚本

```javascript
// 1. 统计当前库的数据未压缩体积、磁盘压缩占用与索引总大小
const stats = db.stats(1024 * 1024 * 1024); // 单位 GB
printjson({
  db: stats.db,
  dataSizeGB: +stats.dataSize.toFixed(2),         // 未压缩逻辑数据量
  storageSizeGB: +stats.storageSize.toFixed(2),   // WiredTiger 磁盘实际压缩占用
  indexSizeGB: +stats.indexSize.toFixed(2),       // 所有索引总大小（必须优先常驻内存）
  compressionRatio: +(stats.dataSize / Math.max(stats.storageSize, 0.01)).toFixed(2)
});

// 2. 评估 WiredTiger 缓存实际读命中率（理想值 >= 98%）
const c = db.serverStatus().wiredTiger.cache;
const pagesRequested = c["pages requested from the cache"];
const pagesReadInto = c["pages read into cache"];
printjson({
  cacheHitRatioPct: +((1 - pagesReadInto / Math.max(pagesRequested, 1)) * 100).toFixed(3),
  bytesReadIntoCacheGB: +(c["bytes read into cache"] / 1024**3).toFixed(2),
  evictedByAppThreads: c["pages evicted by application threads"]
});
```

## 上线前磁盘基准与 YCSB 压测验收

严禁未经压测直接将核心业务切入新采购主机或新云盘，验收应按 **“先测存储，再测数据库”** 两步走：

```bash
# 1. 使用 fio 压测数据盘真实 16KB 随机读写混合 IOPS（70% 读 / 30% 写）与 P99 延迟
fio --name=mongo_io_bench --directory=/data/mongodb --size=20G \
  --ioengine=libaio --direct=1 --rw=randrw --rwmixread=70 \
  --bs=16k --numjobs=8 --iodepth=32 --runtime=120 --group_reporting

# 2. 使用 YCSB 对 MongoDB 执行 Workload A (50%读/50%写) 压测，定位脏页率 20% 拐点 QPS
./bin/ycsb load mongodb -s -P workloads/workloada \
  -p mongodb.url="mongodb://bench:StrongPass@10.0.1.11:27017/ycsb?w=majority" \
  -p recordcount=10000000 -threads 32

./bin/ycsb run mongodb -s -P workloads/workloada \
  -p mongodb.url="mongodb://bench:StrongPass@10.0.1.11:27017/ycsb?w=majority" \
  -p operationcount=5000000 -threads 64 -target 20000
```

**生产准入红线**：压测达到目标峰值 QPS 的 **1.5 倍** 时，需同时满足 `mongostat` 中 `dirty% < 12%`、`ar|aw` 读写队列无持续堆积、读 P99 延迟 `< 10ms`、写 P99 延迟 `< 20ms`，且系统 `iostat await < 5ms`。
