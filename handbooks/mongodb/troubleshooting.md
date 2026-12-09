## 故障一：WiredTiger Cache 脏页打满引发全库卡顿雪崩

**故障现象**：`mongostat` 显示 `dirty%` 逼近或达到 **20%**，`used%` 超过 **95%**，监控指标 `pages evicted by application threads` 持续飙升，应用所有读写请求 P99 延迟突破数秒甚至大面积超时。

**快速定界与止血步骤**：
1. 立即执行 `db.currentOp({ active: true })` 与 `mongotop 2`，定位是否出现失控的批量导入脚本、大面积 `updateMany`/`deleteMany` 或集中式 TTL 清理风暴。
2. 同步在宿主机运行 `iostat -x 1 10`，确认底层磁盘 `await`（> 20ms）与 `%util`（持续 100%）是否已打满 IO。
3. **紧急止血**：立刻暂停离线批量写任务或 `killOp()` 终止异常大写入；若确因瞬时突刺写峰值导致驱逐线程人手不足，可在线临时微调 WiredTiger 驱逐参数让后台线程更早介入、加大并发刷脏力度：

```javascript
// 在线热调整 WiredTiger 驱逐参数（无需重启，缓解突发写抖动）
// 注意：仅用于应急缓解，治本仍需升级 SSD IOPS 或写入端限流整形
db.adminCommand({
  setParameter: 1,
  wiredTigerEngineRuntimeConfig:
    "eviction=(threads_min=4,threads_max=8),eviction_dirty_target=3,eviction_dirty_trigger=15"
});
```

## 故障二：从节点进入 `RECOVERING` 且 Oplog 被覆盖无法追平

**故障现象**：某从节点因磁盘故障、长时间停机维护或大促写入过猛，上线后在 `rs.status()` 中长期卡在 `stateStr: "RECOVERING"`，日志反复报错：

```text
Fatal assertion / Error RS102: too stale to catch up, opting to enter RECOVERING
```

这意味着该从节点本地最新的 `optime` 已经**早于主节点当前 Oplog 中最老的一条记录**，增量复制链条永久断裂，绝不可能自动恢复。

**标准 Resync（全量重同步）恢复流程**：
- **数据量 < 500GB（在线自动 Initial Sync）**：停止故障从节点 `mongod` → **清空该节点 `dbPath` 数据目录**（保留配置文件与 `keyFile`）→ 启动 `mongod`，它会自动向集群发起全量 Initial Sync 并重建所有索引。
- **数据量 > 500GB（物理快照加速 Resync，推荐）**：直接做 Initial Sync 不仅耗时十几个小时，还会给同步源节点带来巨大读压力与 Oplog 窗口耗尽风险。应从健康的 Hidden 节点打一份**云盘/LVM 物理块快照**，挂载到故障节点 `dbPath` 后直接启动 `mongod`，只要快照创建时间在主节点 Oplog 窗口之内，节点将在几分钟内迅速追平恢复 `SECONDARY`！

```bash
# 物理快照加速 Resync 后，在故障节点验证启动状态与追平进度
mongosh --host 10.0.1.12:27017 -u dba_root --authenticationDatabase admin \
  --eval 'rs.status().members.forEach(m => print(m.name, m.stateStr, m.optimeDate))'
```

## 故障三：主节点频繁意外 StepDown 导致选举震荡

**故障现象**：业务日志周期性报 `NotWritablePrimary`、`HostUnreachable`，集群 `mongod.log` 频繁出现 `Stepping down from primary in response to heartbeat` 或 `cannot see a majority of the set`。

**四大高频根因排查清单**：

| 疑似根因 | 排查命令与日志特征 | 根治方案 |
| :--- | :--- | :--- |
| 跨机房网络丢包/抖动 | `mtr` / `ping` 检查节点间 RTT 波动与 TCP 重传率（`netstat -s`） | 修复底层网络链路，或适度将 `electionTimeoutMillis` 从 10s 放宽至 15s~20s |
| 磁盘 IO 卡死阻塞心跳 | `iostat -x 1` 与 `dmesg` 检查磁盘 I/O hang、Checkpoint 刷盘毛刺 | 更换高性能 NVMe SSD，检查是否误用了 ext4 文件系统，限制大批量写入 |
| CPU 争抢 / 宿主机超卖 | `vmstat 1` 查看 `st`（Steal Time）与负载 `load average` | 严禁与计算密集型服务混部，为 `mongod` 独享物理核或配置 Kubernetes Guaranteed QoS |
| 误配置低效 PSA 架构 | `rs.conf()` 检查是否含 Arbiter 且单从节点离线 | 立即将 Arbiter 替换为真正的数据从节点，回归三节点 PSS 标准架构 |

## 故障四：连接池耗尽与雪崩现场紧急止血

**故障现象**：应用抛出 `MongoServerSelectionError` 或 `WaitQueueTimeoutError`，`mongod.log` 出现 `connection refused because too many open connections`，`serverStatus().connections.available` 归零。

**分钟级应急处置**：
1. 统计连接来源 IP 分布，锁定是哪个微服务集群发生连接泄露（未复用 `MongoClient` 单例导致每次请求新建连接）：

```javascript
// 按客户端 IP 分组统计当前连接数 Top 10，3 秒揪出泄露源头
db.currentOp(true).inprog.reduce((acc, op) => {
  if (op.client) {
    const ip = op.client.split(":")[0];
    acc[ip] = (acc[ip] || 0) + 1;
  }
  return acc;
}, {});
```

2. 检查是否伴随大量慢查询阻塞导致应用线程耗尽连接池：先用 `db.killOp()` 清理超时全表扫描查询，释放服务端 Tickets 与工作线程。
3. 核查 Linux 操作系统 `ulimit -n`（生产必须 `>= 64000`）与 `net.maxIncomingConnections` 配置，避免触碰操作系统文件描述符上限。

## 故障五：大量删除数据后磁盘空间不释放

**故障现象**：通过 `deleteMany()` 或 TTL 索引删除了 500GB 历史数据，但宿主机 `df -h` 显示磁盘占用丝毫未降，报警即将写满。

**原理解析**：WiredTiger 删除文档后，只是在底层 `.wt` 文件内部将这些 B-Tree 空间标记为**可复用空闲块（Free List）**，供后续新写入重用，**默认不会自动归还给操作系统文件系统**。

**两种生产级空间回收方案**：

| 回收方式 | 适用场景 | 风险与工程注意事项 |
| :--- | :--- | :--- |
| `db.runCommand({ compact: "collName" })` | 需保留当前节点快速腾挪部分空间 | 4.4+ `compact` 已支持在线非阻塞执行，但会显著消耗磁盘 IO 且回收率通常仅 60%~80%；**务必先在从节点执行，全部完成后再 `rs.stepDown()` 切换后对原主节点执行** |
| 滚动重建从节点（Rolling Resync） | 需要 **100% 彻底释放空间**并消除碎片 | 逐台停止 Secondary → 清空 `dbPath` 重同步（同步期间自动紧凑重写 `.wt` 文件）→ 最后 `stepDown` 重建原主节点；**最安全彻底的生产标准姿势** |

```javascript
// 在指定从节点在线执行集合碎片整理与空间回收（force: true 仅在主节点应急时才需，强烈建议只在从节点跑）
use order_db;
db.runCommand({ compact: "audit_logs" });

// 对比回收前后的存储体积与可复用空闲字节数
const st = db.audit_logs.stats();
printjson({
  dataSizeGB: +(st.size / 1024**3).toFixed(2),
  storageSizeGB: +(st.storageSize / 1024**3).toFixed(2),
  reusableFreeGB: +(st.wiredTiger["block-manager"]["file bytes available for reuse"] / 1024**3).toFixed(2)
});
```

## 应急排障铁律与 FTDC 取证清单

- **先止血，后取证**：线上雪崩时优先通过限流、切断离线流量、`killOp()` 恢复核心交易可用性，再导出 `mongod.log` 与 `diagnostic.data`（FTDC 指标文件）做根因复盘。
- **善用 FTDC 诊断黑匣子**：`dbPath/diagnostic.data/` 目录每秒自动记录全量 `serverStatus`、`replSetGetStatus` 与宿主机系统指标快照，即使故障时 Prometheus 采集超时失联，也能完整还原案发现场每一秒的脏页、Tickets 锁队列与磁盘 IO 曲线。

事故复盘现场一键打包日志与 FTDC 黑匣子命令：

```bash
# 打包最近 24 小时内的 mongod.log 与 diagnostic.data，供离线分析工具（如 keyhole / t2）绘制时间轴
INCIDENT_DIR="/tmp/mongo_incident_$(date +%Y%m%d_%H%M%S)"
mkdir -p "${INCIDENT_DIR}"
cp -a /data/mongodb/db/diagnostic.data "${INCIDENT_DIR}/"
tail -n 200000 /var/log/mongodb/mongod.log > "${INCIDENT_DIR}/mongod_tail.log"
tar -czf "${INCIDENT_DIR}.tar.gz" -C /tmp "$(basename "${INCIDENT_DIR}")"
```

- **变更前留退路**：执行 `compact`、批量大删、索引变更或副本集 `reconfig` 前，务必确认存在健康延迟节点或最新可用备份，且先在从节点演练验证。
