## 文档模型设计与 BSON 边界

![MongoDB WiredTiger 缓存淘汰水位线与 Checkpoint / Journal WAL 流程](/manual-assets/diagrams/mongodb-wiredtiger-flow.svg)

MongoDB 以 **BSON（Binary JSON）** 作为底层存储与网络传输格式，在 JSON 基础上补充了 `ObjectId`、`ISODate`、`Decimal128`（金融金额必选，避免浮点精度丢失）和 `BinData` 等原生类型。单条 BSON 文档大小硬限制为 **16MB**，超过该上限的二进制对象应存储于对象存储（如 S3/OSS）并在文档中仅保留元数据 URL，而非盲目启用 GridFS。

数据建模的核心抉择在于 **内嵌（Embedding）** 与 **引用（Referencing）**。MongoDB 遵循“按查询模式建模”原则，尽量让高频读请求在单次磁盘/缓存访问内完成：

| 维度 | 内嵌文档（Embedding） | 引用文档（Referencing） |
| :--- | :--- | :--- |
| 适用关系 | 一对一、有界一对少（如订单与订单明细、用户收货地址） | 一对多、无界增长（如帖子与评论、设备与时序日志）、多对多 |
| 读写性能 | 单次查询返回全部数据，写入具备单文档原子性 | 需应用层二次查询或 `$lookup` 关联，读放大明显 |
| 存储与内存 | 易触发文档不断膨胀（Unbounded Array），导致 WiredTiger 页面频繁分裂与重写 | 单文档体积恒定，缓存命中率稳定 |
| 数据一致性 | 天然原子更新，无需多文档事务 | 跨集合修改需引入多文档事务或最终一致性补偿 |

生产中常见的反模式是 **无界数组（Unbounded Array）**：例如将用户所有历史行为塞入单个文档的 `events[]` 数组。一旦数组超过数千元素，每次 `$push` 都会引发整文档重写、Oplog 体积暴涨以及多键索引维护风暴。此类场景应改用 **Bucket Pattern（分桶模式）**，按天或每 200 条记录切分为独立文档：

```javascript
// Bucket Pattern 写入范例：按设备 + 小时分桶，且每桶上限 200 条防止单文档膨胀
db.sensor_buckets.updateOne(
  {
    deviceId: "DEV-8801",
    bucketHour: ISODate("2026-12-09T14:00:00Z"),
    count: { $lt: 200 }
  },
  {
    $push: { readings: { ts: new Date(), temp: 36.8, hum: 48 } },
    $inc: { count: 1 },
    $setOnInsert: { createdAt: new Date() }
  },
  { upsert: true }
);
```

对于强约束核心集合，还应配置服务端 **JSON Schema Validation**（`$jsonSchema`），在存储层拦住脏字段或类型漂移（例如强制金额字段必须为 `decimal` 而非 `double`）。

## WiredTiger 存储引擎与内存管理

自 MongoDB 3.2 起，**WiredTiger** 成为默认且唯一的生产存储引擎（6.0+ 已彻底移除 MMAPv1）。WiredTiger 采用 **文档级并发控制（Document-level MVCC）**，绝大多数读写操作互不阻塞；仅在集合删除、索引创建等 DDL 阶段使用轻量级意向锁。

### 两层内存架构与缓存公式

MongoDB 的内存占用由两部分构成：**WiredTiger Internal Cache**（存放解压后的 B-Tree 内存页、索引页与脏数据）与 **操作系统 Filesystem Cache**（存放磁盘上的压缩数据块）。默认情况下，WiredTiger 内部缓存上限公式为：

```text
WiredTiger Cache = max( 50% * (Physical_RAM - 1GB), 256MB )
```

例如在 64GB 物理内存的专有数据库节点上，WiredTiger 默认占用 `(64 - 1) * 50% = 31.5GB`，其余约 30GB 留给操作系统 Page Cache、连接栈（每个连接约 1MB）以及聚合排序内存。**切忌将 `cacheSizeGB` 调高至物理内存的 75% 以上**，否则操作系统 Page Cache 被挤占，且高并发排序或连接激增极易触发 Linux OOM Killer 直接杀掉 `mongod`。

### 容器环境与 `mongod.conf` 生产配置

在 Kubernetes 或 Docker 容器中，务必显式配置 `cacheSizeGB`（按容器 Memory Limit 的 50% 计算），避免老版本内核误读宿主机内存导致 OOM：

```yaml
# /etc/mongod.conf 核心存储配置片段
storage:
  dbPath: /data/mongodb/db
  journal:
    enabled: true
    commitIntervalMs: 100
  engine: wiredTiger
  wiredTiger:
    engineConfig:
      cacheSizeGB: 24                     # 64GB 宿主机或 48GB 容器推荐显式指定
      journalCompressor: snappy           # Journal 日志压缩，兼顾低延迟与吞吐
      directoryForIndexes: true           # 将索引与数据拆分到不同子目录，便于分离挂载 SSD
    collectionConfig:
      blockCompressor: zstd               # 4.2+ 推荐 zstd，相比 snappy 节省 30%~40% 磁盘空间
    indexConfig:
      prefixCompression: true             # 开启索引前缀压缩，显著降低复合索引内存占用
```

## Checkpoint、Journal WAL 与崩溃恢复机制

WiredTiger 通过 **Checkpoint（检查点）** 与 **Journal（预写日志 WAL）** 协同保证持久性（Durability）与高性能随机写的平衡：

1. **Checkpoint 机制**：默认每 **60 秒** 触发一次（旧版本亦受 2GB 日志量触发），将内存中所有已修改的脏页通过 Copy-on-Write 方式生成一致性的磁盘快照。由于不原地覆盖旧页，即便刷盘中途断电，上一次完整的 Checkpoint 依然完好无损。
2. **Journal WAL 机制**：两次 Checkpoint 之间长达 60 秒的窗口内，所有写操作会先写入内存缓冲区，默认每 `100ms` 批量刷盘到 `journal/` 目录（若写入请求携带 `writeConcern: { j: true }`，则等待 Journal 立即 `fsync` 落盘后再响应客户端）。
3. **崩溃恢复流程**：`mongod` 异常宕机重启后，WiredTiger 首先加载最近一个完整 Checkpoint，随后顺序重放该 Checkpoint 之后的所有 Journal 记录，使数据恢复到崩溃前最后一次刷盘状态。

## 块压缩算法选型与底层调优

WiredTiger 支持多种集合块压缩算法，磁盘空间与 CPU 开销权衡如下：

| 压缩算法 | 压缩比 | CPU 开销 | 适用场景 |
| :--- | :--- | :--- | :--- |
| `snappy`（默认） | 中等（约 2~3x） | 极低 | 极度追求低延迟、CPU 资源紧张的核心交易库 |
| `zstd`（4.2+ 推荐） | 高（约 3.5~5x） | 中低 | 绝大多数生产业务，显著降低 SSD 成本与磁盘 IOPS 压力 |
| `zlib` | 高（约 3.5~4.5x） | 高 | 冷数据归档库，高并发写场景易打满 CPU |
| `none` | 无压缩 | 最低 | 已预压缩的加密或二进制载荷集合 |

修改 `blockCompressor` 配置仅对**新建集合**生效；存量集合需通过滚动重建从节点（Initial Sync）完成平滑切换。此外，使用 `mongosh` 可随时核验当前节点的缓存配置与存储引擎状态：

```javascript
// 查看当前 WiredTiger 缓存上限、已用空间与当前脏页比例
const wt = db.serverStatus().wiredTiger.cache;
printjson({
  maxBytesGB: +(wt["maximum bytes configured"] / 1024 ** 3).toFixed(2),
  usedBytesGB: +(wt["bytes currently in the cache"] / 1024 ** 3).toFixed(2),
  dirtyBytesGB: +(wt["tracked dirty bytes in the cache"] / 1024 ** 3).toFixed(2),
  dirtyRatioPct: +((wt["tracked dirty bytes in the cache"] / wt["maximum bytes configured"]) * 100).toFixed(2)
});
```

## 生产避坑与主机操作系统基线

- **关闭 Transparent Huge Pages (THP)**：THP 会导致 WiredTiger 内存碎片化与周期性延迟抖动，生产环境必须在内核启动参数或 systemd unit 中将其设为 `never`。
- **选用 XFS 文件系统**：MongoDB 官方明确推荐 Linux 生产节点使用 **XFS** 而非 ext4，ext4 在 WiredTiger 高频 `fsync` 与多文件并发写入下容易出现严重锁竞争。
- **调低磁盘预读（Readahead）**：随机读为主的数据库负载应将块设备 `readahead` 调整为 `8`~`32`（4KB~16KB），防止内核无效预读挤爆 Page Cache。
- **严禁关闭 Journal**：即便在副本集环境中，关闭 `storage.journal.enabled` 也会导致单节点异常重启后数据文件损坏，被迫耗费数小时执行全量 Initial Sync。

Linux 生产节点上线前推荐执行的操作系统调优基线命令：

```bash
# 1. 立即禁用 THP 并写入 systemd 开机服务持久化
echo never > /sys/kernel/mm/transparent_hugepage/enabled
echo never > /sys/kernel/mm/transparent_hugepage/defrag

# 2. 调低数据盘预读至 32 sectors (16KB)，减少随机读内存污染
blockdev --setra 32 /dev/nvme0n1

# 3. 调整内核虚拟内存参数：降低 swap 倾向并避免脏页集中暴刷
sysctl -w vm.swappiness=1
sysctl -w vm.dirty_background_ratio=5
sysctl -w vm.dirty_ratio=15
```
