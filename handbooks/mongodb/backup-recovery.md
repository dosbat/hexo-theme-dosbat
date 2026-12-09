## 备份选型与隐藏节点（Hidden）零影响原则

在 MongoDB 生产环境中，**严禁直接从 Primary 主节点拉取全量逻辑备份**，否则顺序扫描全表会将所有冷数据刷入 WiredTiger Cache，把热工作集全部挤出内存，直接引发线上缓存雪崩。标准生产规范要求：**所有逻辑与快照备份必须直连副本集的 Hidden 隐藏从节点**（`priority: 0, hidden: true`），做到对线上业务零抖动。

常见备份方案与适用边界对比：

| 备份方案 | 适用数据量级 | 恢复速度（RTO） | 优缺点与工程适用场景 |
| :--- | :--- | :--- | :--- |
| `mongodump --oplog` | `< 200GB` | 慢（需逐条重建索引） | 跨版本兼容、支持单库单表粒度和 Oplog 一致性；但数据量大时耗时极长 |
| LVM / 云盘块级快照 | `200GB ~ 10TB+` | 极快（分钟级挂载） | 秒级打点、直接保留索引文件无需重建；恢复必须基于相同存储引擎版本 |
| Percona Backup for MongoDB (PBM) | 副本集 & 分片集群 | 快（支持物理/逻辑/增量） | 开源界唯一支持**分片集群全局一致点备份与 PITR** 的生产利器 |

## `mongodump --oplog` 一致性逻辑备份与恢复

单独运行 `mongodump` 只能保证单个集合扫描期间近似完整，备份期间持续写入的跨集合数据会处于不一致状态。添加 `--oplog` 参数后，`mongodump` 会在备份全量数据的同时，将整个导出窗口内产生的 Oplog 增量保存为 `oplog.bson`，恢复时通过 `--oplogReplay` 重放至备份结束那一刻的**严格一致快照点**。

```bash
#!/usr/bin/env bash
# 每日凌晨从 Hidden 隐藏从节点（10.0.1.14:27017）执行一致性压缩逻辑备份
BACKUP_DIR="/data/backup/mongo/$(date +%Y%m%d_%H%M%S)"
mkdir -p "${BACKUP_DIR}"

mongodump \
  --host="10.0.1.14:27017" \
  --username="backup_bot" \
  --password="${MONGO_BACKUP_PWD}" \
  --authenticationDatabase="admin" \
  --readPreference="secondary" \
  --oplog \
  --gzip \
  --numParallelCollections=4 \
  --out="${BACKUP_DIR}"

# 备份归档完成后校验退出码，并同步上传至异地对象存储（S3/OSS）
# 恢复到目标空实例（--oplogReplay 严格重放导出期间的增量写入）：
mongorestore \
  --host="10.0.9.10:27017" \
  --username="admin" \
  --password="${MONGO_ADMIN_PWD}" \
  --authenticationDatabase="admin" \
  --gzip \
  --oplogReplay \
  --numInsertionWorkersPerCollection=4 \
  "${BACKUP_DIR}"
```

注意：`--oplog` 参数仅支持**全实例备份**（不可同时指定 `--db` 或 `--collection`），且仅可在副本集成员上执行。

## LVM / 云盘块级文件系统快照注意事项

对于数百 GB 至数 TB 的大库，推荐使用底层文件系统（LVM、ZFS）或公有云 EBS/云盘快照实现秒级备份：

1. **WiredTiger 下通常无需 `db.fsyncLock()`**：只要 `dbPath` 数据目录与 `journal/` 目录位于**同一个逻辑卷（同一块云盘）**上，并且开启了 Journal，块级快照捕获的是某个时间点的崩溃一致镜像（Crash-Consistent）。从快照恢复启动 `mongod` 时，WiredTiger 会自动重放快照中的 Journal 完成崩溃恢复，数据完全一致。
2. **必须执行 `fsyncLock()` 的唯一场景**：若你把 `journal/` 单独挂载在另一块磁盘，或者需要将快照同步拷贝到冷备而不依赖 Journal 重放，才应在 Hidden 节点上短暂执行 `db.fsyncLock()` -> 触发快照 -> 立即 `db.fsyncUnlock()`（锁定时长严格控制在 10 秒内）。
3. **跨云盘/分片注意**：切勿对未暂停写入的多块独立云盘分别打快照后拼接，否则数据与 Journal 时间戳错位将导致 WiredTiger 启动校验失败。

以下是在 Hidden 节点上通过 LVM 创建秒级一致性快照并归档的典型脚本骨架：

```bash
# 1. 创建 LVM 逻辑卷快照（要求 dbPath 与 journal 位于同一卷 /dev/vg_mongo/lv_data）
lvcreate --size 20G --snapshot --name mongo_snap_20261209 /dev/vg_mongo/lv_data

# 2. 只读挂载快照（XFS 文件系统必须加 nouuid，避免与原卷 UUID 冲突报错）
mkdir -p /mnt/mongo_snap
mount -o ro,nouuid /dev/vg_mongo/mongo_snap_20261209 /mnt/mongo_snap

# 3. 打包上传至对象存储后立即卸载并删除快照，防止写时复制 COW 空间耗尽拖慢线上 IO
tar --use-compress-program=zstd -cf - -C /mnt/mongo_snap . \
  | aws s3 cp - s3://prod-mongo-backup/rs0/snap_20261209.tar.zst
umount /mnt/mongo_snap
lvremove -f /dev/vg_mongo/mongo_snap_20261209
```

## 基于 Oplog 的时间点恢复（PITR）实战演练

假设今天上午 **10:35:18** 发生线上误操作（例如研发误执行了 `db.orders.drop()` 或不带条件的 `deleteMany({})`），而最近一次全量 `mongodump --oplog` 是在凌晨 **02:00:00** 完成的。下面演示如何结合全量备份 + 当前 Oplog 精准恢复到 **10:35:17（事故前一秒）**：

```bash
# 步骤 1：立即从集群保留最全的节点导出 local.oplog.rs（防止 Oplog 循环滚动覆盖！）
mongodump \
  --host="10.0.1.14:27017" \
  --username="backup_bot" --password="${MONGO_BACKUP_PWD}" \
  --authenticationDatabase="admin" \
  --db="local" --collection="oplog.rs" \
  --out="/data/pitr/oplog_raw"

# 步骤 2：用 bsondump 解析 oplog.rs.bson，精确定位误删命令的精确时间戳 Timestamp(sec, inc)
bsondump /data/pitr/oplog_raw/local/oplog.rs.bson \
  | grep -E '"drop":"orders"|"op":"d"' \
  | tail -n 5

# 假设输出中定位到误删 drop 命令的 ts 为：{"$timestamp":{"t":1765247718,"i":1}}
# 我们需要重放到该操作之前的最后一个合法点：1765247718:0（或 1765247717:999）

# 步骤 3：在隔离恢复环境先恢复凌晨 02:00 的全量基础备份
mongorestore --host="10.0.9.10:27017" --gzip --oplogReplay /data/backup/mongo/20261209_020000

# 步骤 4：将导出的 oplog.rs.bson 重命名为 oplog.bson 放入空目录，通过 --oplogLimit 精准截断重放
mkdir -p /data/pitr/replay_dir
cp /data/pitr/oplog_raw/local/oplog.rs.bson /data/pitr/replay_dir/oplog.bson

mongorestore \
  --host="10.0.9.10:27017" \
  --oplogReplay \
  --oplogLimit="1765247718:1" \
  /data/pitr/replay_dir
```

`--oplogLimit="1765247718:1"` 会重放所有**严格早于**该时间戳的操作，在 `drop` 执行前一刹那精准刹车！随后核验恢复库中的 `orders` 集合无误，再通过 `mongodump --db=order_db --collection=orders` 导回线上。

## 分片集群一致性备份与 PBM 简介

分片集群由多个独立的 Shard 副本集与 Config Server 组成，直接对各个 Shard 分别跑 `mongodump` 无法保证跨分片的事务与 Chunk 迁移一致性（极易出现某文档在源分片和目标分片同时丢失或重复）。生产级开源方案强烈推荐 **Percona Backup for MongoDB (PBM)**：

- **工作原理**：在每个 Shard 与 CSRS 节点部署轻量级 `pbm-agent` 守护进程，备份开始时由 PBM 自动协调暂停 Balancer、统一在所有分片打上一致的逻辑/物理快照时间戳，并持续将各分片 Oplog 切片归档至 S3 兼容对象存储。
- **核心优势**：一条 `pbm restore --time="2026-12-09T10:35:17"` 即可实现整个分片集群的跨分片全局 PITR 恢复。

## 备份容灾演练避坑清单

- **没有经过恢复演练的备份等于没有备份**：每月必须在测试环境自动化抽检最新全量备份与 PITR 重放，记录完整 RTO 耗时并校验核心集合行数。
- **保留至少 1 个延迟从节点作为“热备后悔药”**：对于误删集合/误更新事故，1 小时延迟节点（`secondaryDelaySecs: 3600`）往往比翻找数小时前的冷备份快 10 倍。
- **校验 Oplog 覆盖跨度**：确保 `Oplog 时间窗口 > 备份周期 × 2`（例如每日全备，则 Oplog 至少保留 48 小时），防止 PITR 链条断裂。
