## 实时命令行排障：`mongostat` 与 `mongotop`

当线上数据库延迟飙升时，第一步应借助 MongoDB Database Tools 提供的两个轻量级 CLI 工具快速定界（判断是读暴涨、写暴涨、锁排队还是缓存脏页打满）：

```bash
# 1. mongostat：每 1 秒刷新一次实例全局吞吐、脏页率、锁队列、连接数与副本集角色
mongostat --uri="mongodb://monitor:StrongPass@10.0.1.11:27017/admin" \
  --rowcount=30 1

# 关键列解读：
# insert / query / update / delete : 每秒各类型操作 QPS
# dirty% / used%                   : WiredTiger Cache 脏页率与缓存占用率（最核心！）
# flushes                          : WiredTiger Checkpoint 落盘次数
# qrw (ar|aw)                      : 读写排队数（queued readers|writers）与活跃数（active）
# conn                             : 当前客户端连接数

# 2. mongotop：按集合粒度统计每 2 秒的读写耗时占比，秒级锁定热点集合
mongotop --uri="mongodb://monitor:StrongPass@10.0.1.11:27017/admin" 2
```

若 `mongostat` 中 `dirty%` 持续逼近 **20%** 或 `qrw` 排队数不再归零，说明存储引擎已进入严重的写入驱逐背压或锁争抢状态。

## `db.serverStatus()` 核心黄金指标解析

所有企业级监控采集器底层均依赖 `db.serverStatus()`。SRE 与 DBA 必须熟记以下五大子模块的含义与崩溃红线：

```javascript
const s = db.serverStatus();
const wt = s.wiredTiger;
printjson({
  // 1. WiredTiger 缓存与脏页率
  cacheMaxGB: +(wt.cache["maximum bytes configured"] / 1024**3).toFixed(2),
  cacheUsedPct: +((wt.cache["bytes currently in the cache"] / wt.cache["maximum bytes configured"]) * 100).toFixed(2),
  cacheDirtyPct: +((wt.cache["tracked dirty bytes in the cache"] / wt.cache["maximum bytes configured"]) * 100).toFixed(2),
  appThreadEvictedPages: wt.cache["pages evicted by application threads"],

  // 2. 读写并发 Tickets 剩余数（默认各 128；7.0+ 支持动态调整）
  readTicketsAvail: wt.concurrentTransactions.read.available,
  writeTicketsAvail: wt.concurrentTransactions.write.available,

  // 3. 连接数与全局锁排队
  connCurrent: s.connections.current,
  connAvailable: s.connections.available,
  queueReaders: s.globalLock.currentQueue.readers,
  queueWriters: s.globalLock.currentQueue.writers,

  // 4. 页面错误与网络流量
  pageFaults: s.extra_info.page_faults,
  netBytesInMB: +(s.network.bytesIn / 1024**2).toFixed(1),
  netBytesOutMB: +(s.network.bytesOut / 1024**2).toFixed(1)
});
```

### 为什么 WiredTiger 脏页率 20% 是雪崩红线？

![MongoDB WiredTiger 缓存淘汰水位线与 Checkpoint / Journal WAL 流程](/manual-assets/diagrams/mongodb-wiredtiger-flow.svg)

WiredTiger 后台驱逐线程（Eviction Workers）遵循一套严格的阶梯阈值来管理内存：
- **缓存已用率（`used%`）**：正常稳态维持在 **80%** 左右（`eviction_target=80%`），超过 **95%** 时应用线程将被迫介入同步驱逐。
- **脏页率（`dirty%`）**：达到 **5%**（`eviction_dirty_target`）时后台线程开始温和刷脏；达到 **20%**（`eviction_dirty_trigger`）时，说明磁盘写入速度严重落后于业务写入速度，**所有业务请求线程会被强制阻塞，亲自执行同步驱逐刷盘**，直接表现为应用 P99 延迟从 5ms 瞬间飙升至数秒甚至雪崩超时！

### 读写并发 Tickets 监控

WiredTiger 通过 **Tickets（令牌）** 限制同时进入存储引擎层的并发事务数（4.4~6.0 默认读写各 **128** 张；7.0 起引入动态调整机制）。当大量无索引慢查询长期霸占 Read Tickets 或大批量写入耗尽 Write Tickets 时，后续正常请求将在 `globalLock.currentQueue` 排队堆积。若监控发现 `available` 长期跌破 **20**，往往意味着即将发生雪崩。

## 副本集复制延迟与 Oplog 窗口监控

主从架构中，若从节点复制延迟过高或 Oplog 时间窗口过短，不仅导致读写分离读到陈旧数据，更会在从节点短暂维护重启后因 Oplog 被覆盖而被迫执行数小时的全量重建（Initial Sync）。

```javascript
// 1. 查看 Oplog 容量与可覆盖的时间窗口（生产强烈建议 >= 24~72 小时）
rs.printReplicationInfo();

// 2. 查看各从节点相对主节点的实时复制延迟（secs behind primary）
rs.printSecondaryReplicationInfo();

// 3. 精确计算主从 optimeDate 差值（适合脚本化巡检）
const status = rs.status();
const primary = status.members.find(m => m.stateStr === "PRIMARY");
status.members.filter(m => m.stateStr === "SECONDARY").forEach(sec => {
  const lagSec = (primary.optimeDate - sec.optimeDate) / 1000;
  print(`${sec.name} | state=${sec.stateStr} | lag=${lagSec}s`);
});
```

## Prometheus + `mongodb_exporter` 采集配置与告警基线

生产环境推荐使用 Percona 维护的 **mongodb_exporter**（支持细粒度指标与副本集/分片状态采集），首先在 MongoDB 创建最小权限监控账号：

```javascript
use admin;
db.createUser({
  user: "prom_exporter",
  pwd: "ReplaceWithStrongPassword!",
  roles: [
    { role: "clusterMonitor", db: "admin" },
    { role: "read", db: "local" }
  ]
});
```

启动 Exporter 并配置 Prometheus 抓取任务：

```yaml
# prometheus.yml scrape 配置片段
scrape_configs:
  - job_name: "mongodb_prod"
    scrape_interval: 15s
    static_configs:
      - targets:
          - "10.0.1.11:9216"
          - "10.0.1.12:9216"
          - "10.0.1.13:9216"
        labels:
          cluster: "order-rs0"
```

### 生产告警阈值基线表

| 监控指标（PromQL 核心语义） | Warning 告警 | Critical 严重告警 | 应急排查方向 |
| :--- | :--- | :--- | :--- |
| WiredTiger 脏页率 (`dirty / max`) | `> 12%` 持续 2m | `> 18%` 持续 1m | 排查大批量写入、TTL 删除风暴或磁盘 IOPS 瓶颈 |
| WiredTiger 缓存使用率 (`used / max`) | `> 85%` 持续 5m | `> 92%` 持续 2m | 排查全表扫描污染缓存、索引过大或内存规格不足 |
| 读写 Tickets 剩余数 (`available`) | `< 40` 持续 1m | `< 15` 持续 30s | 立即查 `currentOp()` 终止失控慢查询与锁等待 |
| 全局锁排队请求数 (`currentQueue`) | `> 10` 持续 1m | `> 50` 持续 30s | 确认是否有 DDL 阻塞或慢查询耗尽引擎并发 |
| 连接池使用率 (`current / (current+avail)`) | `> 70%` | `> 85%` | 排查客户端未复用连接池、连接泄露或查询阻塞堆积 |
| 副本集复制延迟 (`replication_lag_seconds`) | `> 10s` 持续 2m | `> 60s` 持续 1m | 查主库写突增、从库索引缺失查询、网络带宽打满 |
| Oplog 覆盖时间窗口 (`oplog_window_hours`) | `< 24h` | `< 6h` | 立即在线扩容 `replSetResizeOplog` 防止从节点掉队 |
| 磁盘剩余空间（数据盘 / 日志盘） | `< 25%` | `< 15%` | 清理历史日志、归档冷数据或在线扩容云盘 |

## 可观测性最佳实践

- **系统层与数据库层联动**：务必同步采集节点 `node_exporter` 的磁盘 `iostat await`、`util%`、CPU `iowait` 与网络重传率，WiredTiger 脏页告警 80% 的根因位于底层存储 IO 瓶颈。
- **区分主从节点告警策略**：隐藏节点（Hidden）承接备份或离线报表时，其缓存命中率与 `page_faults` 波动属于预期行为，应按节点角色分组配置静默或宽松阈值，避免告警疲劳。
