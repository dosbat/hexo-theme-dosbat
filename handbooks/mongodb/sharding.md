## 分片集群拓扑拆解与多节点水平扩展

![MongoDB 分片集群多节点水平扩展架构](/manual-assets/diagrams/mongodb-sharded-cluster.svg)

当单套副本集的写入吞吐打满单机 IOPS、热数据工作集远超单机内存上限，或单库数据量突破 **2~4TB** 导致备份恢复窗口过长时，应引入 **分片集群（Sharded Cluster）** 实现存储与计算能力的线性水平扩展。一套生产级分片集群由三大核心组件构成：

1. **`mongos`（无状态查询路由层）**：对外暴露统一接入点，缓存集群元数据路由表，负责解析客户端请求，将查询精准定向到目标分片或汇总多分片结果。生产环境至少部署 **2~3 个无状态 `mongos`** 挂在四层负载均衡器（LVS/NLB/HAProxy）后端，或作为 Sidecar 与应用同机部署。
2. **Config Server 副本集（CSRS，元数据层）**：独立部署的 3 节点 PSS 副本集（严禁单节点或使用 Arbiter），持久化存储所有分片集合的 Chunk 区间映射、集群配置与分布式锁信息。若 CSRS 整体不可用，集群将无法分裂 Chunk 或路由新集合元数据。
3. **Shard 副本集（数据存储层）**：每个 Shard 本身必须是一套独立的 **3 节点 PSS 副本集**（如 `shard01`、`shard02`、`shard03`），承载全量数据的一个子集，从而保证单个分片内部同样具备高可用与自动故障转移能力。

## 片键（Shard Key）选型四大黄金标准

片键的选择直接决定分片集群的生死（5.0+ 虽支持 `reshardCollection` 在线重分片，但对 TB 级大表仍有极高 IO 与存储开销）。选型必须同时权衡以下四大标准：

1. **高基数（High Cardinality）**：片键取值空间必须足够大（如 `userId`、`orderId`、`tenantId + createdAt`）。若选用仅有 5 个枚举值的 `status` 作为片键，整个集合最多只能分裂出 5 个不可拆分的 Jumbo Chunk，根本无法水平扩展。
2. **写分布均匀（Low Frequency & Write Distribution）**：避免大量文档集中在少数几个片键值上（如大客户数据倾斜），更要严防**单调递增片键引发单分片写入热点**。
3. **查询隔离（Targeted Queries）**：高频核心业务查询条件中**必须携带片键**，使 `mongos` 能够精准定位到 1 个 Shard（Targeted Query），避免退化为全分片广播扫描（Scatter-Gather）。
4. **防单调递增热点**：自增 ID、默认 `ObjectId` 或 `createdAt` 作为**范围分片键**时，所有最新写入都会落入最大区间的同一个 Chunk 所在的单个分片，其余分片完全闲置！

## 范围分片（Ranged）vs 哈希分片（Hashed）对比

| 对比维度 | 范围分片（Ranged Sharding） | 哈希分片（Hashed Sharding） |
| :--- | :--- | :--- |
| 数据分布逻辑 | 按片键连续值区间划分 Chunk（如 `[1000, 2000)`） | 对片键值计算 MD5 哈希后再按哈希区间划分 Chunk |
| 写入均衡性 | 单调递增键极易造成尾部分片写热点，需组合前缀打散 | 即使原始键单调递增，写入也能高度均匀打散至所有分片 |
| 范围查询效率 | **极佳**：区间查询仅路由到覆盖该范围的 1~2 个分片 | **极差**：相邻键被哈希打散到全部分片，范围查询必然触发全分片 Scatter-Gather |
| 典型生产选型 | 复合片键 `{ tenantId: 1, createdAt: 1 }`（SaaS 多租户最佳实践） | `{ _id: "hashed" }` 或 `{ deviceId: "hashed" }`（海量点查、高并发写物联网流水） |

### 开启集合分片与 Zone 地域亲和实战命令

```javascript
// 1. 在 mongos 上注册后端各 Shard 副本集
sh.addShard("shard01/10.0.1.21:27017,10.0.1.22:27017,10.0.1.23:27017");
sh.addShard("shard02/10.0.1.31:27017,10.0.1.32:27017,10.0.1.33:27017");

// 2. 为目标数据库启用分片
sh.enableSharding("order_db");

// 3. 方案 A：对点查为主的流水表启用哈希分片（4.4+ 支持复合哈希索引）
db.getSiblingDB("order_db").payment_logs.createIndex({ orderId: "hashed" });
sh.shardCollection("order_db.payment_logs", { orderId: "hashed" });

// 4. 方案 B：SaaS 多租户订单表采用复合范围分片（兼顾租户查询隔离与时间范围扫描）
db.getSiblingDB("order_db").orders.createIndex({ tenantId: 1, createdAt: 1 });
sh.shardCollection("order_db.orders", { tenantId: 1, createdAt: 1 });

// 5. 进阶：基于 Zone Sharding 将不同地域合规数据物理绑定到指定分片（如欧盟/亚太隔离）
sh.addShardToZone("shard01", "CN_EAST");
sh.addShardToZone("shard02", "EU_WEST");
sh.updateZoneKeyRange(
  "order_db.orders",
  { tenantId: "CN_0000", createdAt: MinKey },
  { tenantId: "CN_ZZZZ", createdAt: MaxKey },
  "CN_EAST"
);

// 6. 查看当前分片分布、Chunk 数量与均衡器状态
sh.status();
```

## Chunk 分裂、Balancer 均衡窗口与 Jumbo Chunk 治理

MongoDB 将分片数据按片键范围切分为逻辑数据块 **Chunk**（6.0+ 默认 `chunkSize` 已从 64MB 提升至 **128MB**，并演进为基于数据体积而非单纯 Chunk 数量的自动均衡机制）。当某个 Shard 的数据量显著高于其他 Shard 时，**Balancer（均衡器）** 会在后台自动将 Chunk 从高负载分片迁移至低负载分片。

### 配置 Balancer 避开业务高峰（Active Window）

Chunk 迁移会在源分片产生大量读 IO、在目标分片产生大量写与 Oplog 复制流量，**生产环境强烈建议将 Balancer 限制在夜间低峰期执行**：

```javascript
// 在 mongos 上配置 Balancer 仅在每天凌晨 01:00 ~ 05:30 运行
use config;
db.settings.updateOne(
  { _id: "balancer" },
  {
    $set: {
      activeWindow: { start: "01:00", stop: "05:30" }
    }
  },
  { upsert: true }
);

// 确认均衡窗口已生效
sh.isBalancerRunning();
db.settings.find({ _id: "balancer" });
```

### 排查 Scatter-Gather 与 Jumbo Chunk

1. **识别 Scatter-Gather 广播查询**：在 `mongos` 上对查询执行 `explain("executionStats")`，若 `queryPlanner.winningPlan.shards` 列出全部 N 个分片而非 1 个，即发生了全分片广播。核心高 QPS 接口严禁出现无片键查询，必须补齐片键或通过二级索引异步冗余表解决。
2. **定位与治理 Jumbo Chunk**：如果单个片键值对应的文档总大小超过 `chunkSize`（例如某头部大租户占全库 40% 数据），MongoDB 无法再分割该 Chunk，会将其标记为 **`jumbo: true`**，Balancer 将永久跳过它导致严重数据倾斜。

```javascript
// 在 config 库排查所有被标记为 jumbo 的不可分裂大块
use config;
db.chunks.find({ jumbo: true }, { ns: 1, min: 1, max: 1, shard: 1, jumbo: 1 });
```

治理 Jumbo Chunk 的根本之道是在片键末尾追加高基数字段以细化粒度（MongoDB 4.4+ 支持 `refineCollectionShardKey` 在线追加后缀字段，无需数据重迁移！）：

```javascript
// 1. 先创建包含新后缀的支撑索引
db.getSiblingDB("order_db").orders.createIndex({ tenantId: 1, createdAt: 1, _id: 1 });

// 2. 在线细化片键，使原本不可拆分的 Jumbo Chunk 立刻恢复可分裂能力
db.adminCommand({
  refineCollectionShardKey: "order_db.orders",
  key: { tenantId: 1, createdAt: 1, _id: 1 }
});
```

## 分片集群上线前自检清单

- **禁止唯一索引缺失片键前缀**：在分片集合中创建唯一索引时，索引键必须包含完整片键作为前缀（因为单分片无法校验全局唯一性）。
- **监控 `mongos` 连接数扇出**：每个 `mongos` 都会向后端所有 Shard 建立独立连接池，部署过多 `mongos` 实例可能导致后端 `mongod` 连接数倍增，需统一测算单分片最大连接数上限。
- **跨分片排序与聚合慎用深分页**：`mongos` 汇总多个 Shard 的 `$skip + $limit` 结果时，每个 Shard 都必须返回 `skip + limit` 条记录到 `mongos` 内存归并，极易拖垮 `mongos` 内存。
