## 副本集架构全景与多节点部署形态

![MongoDB 副本集多节点高可用与 Oplog 复制架构](/manual-assets/diagrams/mongodb-replica-set.svg)

MongoDB **副本集（Replica Set）** 通过多节点冗余数据与自动故障转移（Failover）提供生产级高可用能力。一个副本集中同一时刻只有 **1 个 Primary（主节点）** 承接全部写请求，其余 **Secondary（从节点）** 持续异步拉取并重放主节点的 Oplog 以保持数据同步。

### PSS 三节点标准架构 vs PSA 仲裁架构风险

副本集成员总数应始终为**奇数**（常见 3 节点或 5 节点），以便在网络分区时满足“严格过半数（`N/2 + 1`）”的选举法定人数。生产中严禁为了省成本而随意使用 PSA（Primary + Secondary + Arbiter）架构：

| 对比维度 | PSS（一主两从，生产强推荐） | PSA（一主一从一仲裁，高风险） |
| :--- | :--- | :--- |
| 数据副本数 | 3 份完整数据，容忍任意 1 节点宕机仍满足 `w: "majority"` | 仅 2 份完整数据，Arbiter 不存任何数据仅参与投票 |
| 单从节点宕机影响 | 剩余 1 主 1 从仍满足多数派写确认，业务完全无感 | 仅剩 Primary 存活，若配置 `w: "majority"` 将导致**写阻塞**；且 WiredTiger 为等待多数派快照点无法推进，造成 **Cache 压力暴涨直至雪崩** |
| 滚动维护与备份 | 可随时下线 1 个从节点升级或从隐藏节点备份，不影响高可用 | 备份或重启从节点期间集群处于单点无冗余状态 |

## Oplog 幂等复制机制与容量规划

`local.oplog.rs` 是一个固定大小的特殊集合（Capped Collection），记录主节点上所有改变数据的操作。与 MySQL Binlog 不同，**Oplog 的每条记录都经过幂等化转换**（例如 `$inc: { count: 1 }` 会被转换为 `$set: { count: 101 }`），从而保证从节点在异常重启后重复重放同一段 Oplog 也能得到完全一致的数据状态。

- **容量规划基线**：生产环境应保证 Oplog 至少覆盖 **24~72 小时** 的写入窗口，确保从节点因硬件维修停机半天或遭遇大促写峰值后，恢复上线仍能通过 Oplog 增量追平，免去全量 Initial Sync。
- **在线动态调整 Oplog 大小**（无需重启，推荐在主从所有数据节点逐一执行）：

```javascript
// 方式一：按固定体积扩容 Oplog 至 50GB，并设置最短保留时间 48 小时（4.4+ 支持 minRetentionHours）
db.adminCommand({
  replSetResizeOplog: 1,
  size: 51200,
  minRetentionHours: 48
});
```

## 心跳检测与 Raft-like 自动选主机制

副本集各成员之间每 **2 秒** 互相发送一次心跳探测（Heartbeat）。当主节点失联或无法在 **10 秒**（`electionTimeoutMillis: 10000`）内响应多数派心跳时，满足条件的从节点会发起类似 **Raft 协议** 的自动选举：

1. **选举前置条件**：候选从节点必须能联通集群中严格过半数的投票节点（Voting Members），且拥有最新的 Oplog 时间戳（`optime`）。
2. **选举优先级裁决**：若多个从节点数据同等新，拥有更高 `priority` 的节点胜出；若低优先级节点先当选，高优先级节点追平后会主动发起 **Priority Takeover** 重新夺回主节点角色。
3. **自动降级防脑裂**：若原主节点因网络分区被孤立，发现自己无法连通多数派节点时，会在数秒内自动 **StepDown（降级为 Secondary）** 并断开所有写连接，彻底杜绝双主脑裂。

典型副本集故障切换总耗时通常在 **10~15 秒**（调小 `electionTimeoutMillis` 至 5000ms 可缩短 RTO，但跨机房网络抖动下易触发误切换，需谨慎评估）。

## 节点角色定制：Priority、Hidden 与 Delayed

通过 `rs.initiate()` 或 `rs.reconfig()`，可以为从节点赋予特定工程角色，实现主备隔离与防误删兜底：

```javascript
// 生产级 5 节点配置示例（同城三中心 + 隐藏备份节点 + 延迟防误删节点）
rs.initiate({
  _id: "rs_order_prod",
  members: [
    // 主机房核心节点：高选主优先级
    { _id: 0, host: "10.0.1.11:27017", priority: 10 },
    { _id: 1, host: "10.0.1.12:27017", priority: 5 },
    // 异地容灾机房节点：较低优先级，避免平时跨城当主导致写延迟飙升
    { _id: 2, host: "10.0.2.11:27017", priority: 1 },
    // 隐藏节点：对客户端路由不可见，专供 mongodump 备份与 BI 离线大查询
    { _id: 3, host: "10.0.1.14:27017", priority: 0, hidden: true, votes: 0 },
    // 延迟节点：强制滞后主节点 1 小时（3600s），遭遇线上 dropDatabase 误删时救命用
    { _id: 4, host: "10.0.1.15:27017", priority: 0, hidden: true, secondaryDelaySecs: 3600, votes: 0 }
  ]
});
```

注意：**Hidden 节点与 Delayed 节点必须同时将 `priority` 设为 `0`**，避免参与选主；同时建议将其 `votes` 设为 `0`（或确保总投票节点数为奇数且上限不超过 **7** 个，副本集总节点上限 50 个）。

## 写关注、读关注与读偏好防脏读与 Rollback

如果主节点刚确认了一条写入（仅落盘自身即返回客户端），随后主节点突发宕机且该条 Oplog 尚未复制到新当选的主节点，原主节点重启重新加入集群时会触发 **Rollback（数据回滚）**，将被回滚的文档导出为 `rollback/` 目录下的 BSON 文件，造成“客户端以为写成功但数据丢失”的严重事故。

彻底消除 Rollback 与脏读的黄金组合配置如下：

| 参数 | 生产核心交易推荐值 | 核心保障语义 |
| :--- | :--- | :--- |
| `writeConcern` | `{ w: "majority", j: true, wtimeout: 5000 }` | 数据必须同步到多数派节点并写入 Journal 才返回成功，主从切换 **零数据丢失、零 Rollback** |
| `readConcern` | `"majority"` | 仅读取已被多数派确认提交的持久数据，彻底杜绝读到未来可能被回滚的“脏数据” |
| `readPreference` | `"primary"`（核心强一致）或 `"secondaryPreferred"`（允许秒级延迟的查询） | 决定读请求路由策略；使用 `secondaryPreferred` 时可叠加 `maxStalenessSeconds: 90` 避开延迟过大的从节点 |

在连接串中统一注入推荐的强一致默认参数：

```text
mongodb://app_order:StrongPass@10.0.1.11:27017,10.0.1.12:27017,10.0.2.11:27017/order_db?replicaSet=rs_order_prod&w=majority&journal=true&readConcernLevel=majority&readPreference=primary&retryWrites=true
```

## 主从运维常用操作与避坑清单

### 在线调整节点角色与优雅计划内主从切换

生产中变更节点优先级、新增隐藏备份节点或对主节点执行内核升级时，应遵循规范的滚动维护流程，将业务切换抖动压缩至 1~2 秒内：

```javascript
// 1. 在线动态调整成员属性（如将节点 3 改为 Hidden 节点，不中断服务）
const cfg = rs.conf();
cfg.members[3].priority = 0;
cfg.members[3].hidden = true;
cfg.members[3].votes = 0;
rs.reconfig(cfg);

// 2. 计划内主节点维护：先确认所有候选从节点复制延迟 < 2s，再优雅让位
rs.printSecondaryReplicationInfo();
// 参数 120 表示原主节点 120 秒内不参与竞选；secondaryCatchUpPeriodSecs=15 等待从节点追平
rs.stepDown(120, 15);

// 3. 紧急单边多数派失联（例如两机房故障仅剩 1 台节点存活且确认无法恢复其他节点）
// 仅限灾难恢复（DR）场景使用 force: true 强行重组单节点副本集：
// rs.reconfig(emergencyCfg, { force: true });
```

### 生产避坑清单

- **估算 Oplog 容量不可拍脑袋**：先统计大促峰值 1 小时的 Oplog 写入体积（可通过 `rs.printReplicationInfo()` 在相隔 1 小时采样估算），再按 `峰值每小时写入量 × 48 小时` 预留磁盘容量。
- **严禁将 `readPreference=secondary` 用于写后立刻读场景**：由于 Oplog 复制为异步，刚下单立刻查从库极易出现“查不到订单”的业务 Bug；若必须读写分离，应使用客户端 Session 的因果一致性（Causal Consistency）或将强一致查询显式切回 `primary`。
- **开启 `retryWrites=true`**：驱动在遭遇主节点短暂切换导致的网络错误时会自动重试一次幂等写操作，大幅降低主从切换期间的应用报错率。
- **监控投票节点总数与奇数约束**：副本集最多允许 **7 个投票节点（Voting Members）**，超过 7 台的新增成员必须显式设置 `votes: 0, priority: 0`，避免投票通信开销拖慢选举。
