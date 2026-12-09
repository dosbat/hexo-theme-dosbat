## Change Streams 底层原理与运行前提

**Change Streams（变更流）** 是 MongoDB 原生提供的实时 CDC（Change Data Capture）能力，允许应用通过标准聚合管道持续订阅集合、数据库或整个集群的数据变更事件，而无需直接轮询解析底层 `local.oplog.rs`（避免因 Oplog 格式随大版本变更而破坏解析逻辑）。

其核心架构机制与强制前提如下：
1. **依赖副本集或分片集群 Oplog**：单机（Standalone）实例没有 `local.oplog.rs`，无法开启 Change Streams（开发测试也需配置单节点副本集）。
2. **仅推送 Majority Committed 事件**：Change Streams 内部强制使用 `readConcern: "majority"`，只向下游投递已被副本集多数派确认的持久化变更，彻底杜绝因主节点宕机回滚（Rollback）而向下游发送“幽灵脏事件”。
3. **支持三级监听粒度与多事件类型**：支持 `db.collection.watch()`（单集合）、`db.watch()`（单库）与 `client.watch()`（全集群），覆盖 `insert`、`update`、`replace`、`delete`、`drop`、`rename`、`invalidate` 等全生命周期事件。
4. **MongoDB 6.0+ 变更前后镜像（Pre- and Post-Images）**：开启集合级 `changeStreamPreAndPostImages` 后，服务端会在内部系统集合记录修改前后的精确文档快照，解决高并发更新场景下传统 `updateLookup` 读到“未来版本”的竞态问题。

## 监听管道过滤与 `fullDocument` 策略选型

在生产环境中，切忌无过滤全量监听大流量集合，应充分利用 `watch(pipeline, options)` 将过滤逻辑下推到 MongoDB 服务端执行，大幅削减网络带宽与序列化开销。

### `fullDocument` 四种模式对比

| 配置选项 | `update` 事件返回内容 | 性能与一致性权衡 | 适用场景 |
| :--- | :--- | :--- | :--- |
| `"default"`（默认） | 仅返回 `updateDescription` 增量差异（`updatedFields` / `removedFields`） | 性能最高，无额外回表 IO | 缓存精准失效（只需 `_id`）、增量字段审计 |
| `"updateLookup"` | 驱动事件后向主/从节点反查当前最新完整文档 | 存在一次点查开销；**若文档连续更新，可能读到更新后的版本而非本次变更瞬间版本** | ES 增量同步（最终一致可接受）、低并发业务通知 |
| `"whenAvailable"`（6.0+） | 返回变更瞬间的精确 Post-Image；若未开启镜像配置则返回 `null` | 无并发脏读，但会增加服务端镜像存储与写入开销 | 强时序审计、需精准回放每次状态流转的订单流 |
| `"required"`（6.0+） | 强制要求返回精确 Post-Image，否则抛出异常中断流 | 强一致保证，需提前为集合开启 `changeStreamPreAndPostImages` | 金融对账、风控流水严格 CDC |

### 开启 6.0+ 前后镜像与服务端管道过滤示例

```javascript
// 1. 为核心集合开启 Change Stream 变更前后镜像（MongoDB 6.0+）
db.runCommand({ collMod: "products", changeStreamPreAndPostImages: { enabled: true } });

// 2. 配置镜像最短保留时长（默认随 Oplog 清理，显式设定防止消费积压丢镜像）
db.adminCommand({ setClusterParameter: { changeStreamOptions: { preAndPostImages: { expireAfterSeconds: 3600 } } } });

// 3. 在 mongosh 中验证管道过滤：仅监听状态或价格字段发生变更的事件
const pipeline = [
  {
    $match: {
      operationType: { $in: ["insert", "update", "replace", "delete"] },
      $or: [
        { operationType: { $ne: "update" } },
        { "updateDescription.updatedFields.price": { $exists: true } },
        { "updateDescription.updatedFields.status": { $exists: true } }
      ]
    }
  },
  { $project: { _id: 1, operationType: 1, clusterTime: 1, documentKey: 1, updatedFields: "$updateDescription.updatedFields", fullDocument: 1 } }
];

const cursor = db.products.watch(pipeline, { fullDocument: "updateLookup", maxAwaitTimeMS: 2000 });
```

## `resumeToken` 持久化落库与断点续传机制

每条 Change Stream 事件均包含一个全局单调递增的 `_id` 字段，即 **`resumeToken`**（内部编码了集群时间戳 `clusterTime`、分片标识与事件序号）。要实现消费进程重启、发版或网络抖动时的 **零丢失断点续传（At-Least-Once）**，必须将 `resumeToken` 持久化到外部可靠存储中。

关键工程细节与常见陷阱：
- **`resumeAfter` vs `startAfter`**：常规网络断连使用 `resumeAfter: savedToken` 即可续传；但如果监听的集合触发了 `invalidate` 事件（例如集合被 `drop` 或 `rename`），`resumeAfter` 会直接报错，必须改用 `startAfter: invalidateEvent._id` 跨越失效边界重启新流。
- **空转期间 Token 过期陷阱（`ChangeStreamHistoryLost`，ErrorCode 286）**：如果监听管道过滤条件非常严格，连续 24 小时没有任何匹配事件下发，消费者本地保存的 `resumeToken` 会一直停留在 24 小时前；一旦 Oplog 滚动覆盖了该时间点，进程重启就会报 `286` 无法续传！**解法**：定期从游标读取驱动暴露的 **`postBatchResumeToken`**（即使当前批次返回 0 条匹配事件，服务端每次 `getMore` 也会推进该 Token）并异步落盘刷新检查点。
- **Oplog 保留窗口兜底**：生产集群务必配置 `storage.oplogMinRetentionHours >= 24`（建议 48~72 小时），确保消费者故障停机数小时修复后仍能从容续传。

## 生产实战一：Change Streams 驱动 Redis 缓存精准淘汰

传统业务代码采用“先更新 DB 再删 Redis”双写模式，一旦应用进程在写库后宕机或网络超时，就会遗留长期不一致的脏缓存。引入独立的 Change Streams 缓存失效守护进程后，业务写路径彻底与缓存解耦：

```javascript
// cache-invalidator.js (Node.js mongodb 官方驱动 6.x + ioredis)
const { MongoClient } = require("mongodb");
const Redis = require("ioredis");

const mongo = new MongoClient("mongodb://cdc_reader:StrongPass@10.0.1.11:27017,10.0.1.12:27017/mall?replicaSet=rs0&readPreference=secondaryPreferred");
const redis = new Redis({ host: "10.0.2.10", port: 6379, maxRetriesPerRequest: 3 });

const CHECKPOINT_ID = "cache_inv_products_v1";

async function runInvalidator() {
  await mongo.connect();
  const db = mongo.db("mall");
  const checkpointCol = db.collection("cdc_checkpoints");
  const productsCol = db.collection("products");

  const saved = await checkpointCol.findOne({ _id: CHECKPOINT_ID });
  const watchOpts = {
    fullDocument: "default",        // 淘汰缓存无需回查完整文档，极低开销
    batchSize: 200,
    maxAwaitTimeMS: 1000
  };
  if (saved && saved.resumeToken) {
    watchOpts.resumeAfter = saved.resumeToken;
  }

  const pipeline = [
    { $match: { operationType: { $in: ["update", "replace", "delete"] } } }
  ];

  const stream = productsCol.watch(pipeline, watchOpts);
  let lastSavedAt = Date.now();

  stream.on("change", async (event) => {
    const skuId = String(event.documentKey._id);
    const cacheKeys = [`mall:product:detail:${skuId}`, `mall:product:price:${skuId}`];

    // 1. 幂等删除 Redis 缓存（可按需改为 Lua 脚本按版本号条件更新）
    await redis.del(...cacheKeys);

    // 2. 每 500ms 或批量提交时持久化最新 resumeToken，避免每条事件都写库
    if (Date.now() - lastSavedAt >= 500) {
      await checkpointCol.updateOne(
        { _id: CHECKPOINT_ID },
        { $set: { resumeToken: event._id, updatedAt: new Date() } },
        { upsert: true }
      );
      lastSavedAt = Date.now();
    }
  });

  stream.on("error", async (err) => {
    console.error("[CDC Error]", err.codeName, err.message);
    if (err.code === 286) {
      // ChangeStreamHistoryLost：告警并触发全量缓存 TTL 兜底或清除陈旧 token 重建
      console.error("Oplog 窗口已覆盖 resumeToken，需要告警介入并校准缓存！");
    }
    setTimeout(runInvalidator, 3000); // 指数退避重连
  });
}

runInvalidator();
```

> **为什么推荐从 Secondary 读取 Change Streams？** 在连接串配置 `readPreference=secondaryPreferred`（或定向连专用分析 Secondary），可将 Oplog 扫描与 `updateLookup` 回表读流量隔离出 Primary，避免影响核心交易写入性能；前提是确保该 Secondary 复制延迟稳定在 `< 1s`。

## 生产实战二：增量同步文档到 Elasticsearch

将 MongoDB 订单或商品文档实时同步至 Elasticsearch 支撑全文检索与多维聚合时，核心难点在于 **批量吞吐优化** 与 **乱序写覆盖防护**（例如历史全量回补任务与实时 Change Streams 并行时，老数据不能覆盖新数据）：

```javascript
// es-sync-worker.js 核心批量写入与外部版本号防乱序逻辑
async function flushToElasticsearch(esClient, events, checkpointCol, checkpointId) {
  if (events.length === 0) return;

  const bulkBody = [];
  for (const ev of events) {
    const docId = String(ev.documentKey._id);
    // 将 MongoDB clusterTime 转为单调递增的 64 位整数版本号，彻底杜绝乱序覆盖
    const extVersion = (BigInt(ev.clusterTime.high) << 32n) | BigInt(ev.clusterTime.low);

    if (ev.operationType === "delete") {
      bulkBody.push({
        delete: {
          _index: "mall_products_v2",
          _id: docId,
          version: Number(extVersion),
          version_type: "external"
        }
      });
    } else if (ev.fullDocument) {
      const { _id, ...payload } = ev.fullDocument;
      bulkBody.push({
        index: {
          _index: "mall_products_v2",
          _id: docId,
          version: Number(extVersion),
          version_type: "external"
        }
      });
      bulkBody.push(payload);
    }
  }

  const resp = await esClient.bulk({ operations: bulkBody, refresh: false });
  if (resp.errors) {
    for (const item of resp.items) {
      const op = item.index || item.delete;
      // 409 version_conflict_engine_exception 表示 ES 已有更新版本，属于预期幂等跳过
      if (op.error && op.status !== 409) {
        // 写入死信队列（DLQ）供人工重试，不阻塞主链路
        await sendToDeadLetterQueue(op);
      }
    }
  }

  // 整批 ES 确认落盘后再推进 resumeToken，确保 At-Least-Once 不丢数
  const lastToken = events[events.length - 1]._id;
  await checkpointCol.updateOne(
    { _id: checkpointId },
    { $set: { resumeToken: lastToken, updatedAt: new Date() } },
    { upsert: true }
  );
}
```

## 线上运维风险与高可用避坑清单

- **严禁在业务微服务每个 Pod 上直接开启 Change Stream**：如果某个服务扩容到 50 个 Pod，每个 Pod 都调用 `watch()`，MongoDB 服务端将同时维持 50 个全量 Oplog 扫描游标，引发严重的 CPU 飙升与连接池耗尽。**标准架构**：由独立的单活 CDC Worker（基于 Kubernetes Lease / etcd / Redis 分布式锁选主）统一消费并投递至 Kafka，再由下游多消费组水平扩展消费。
- **防范大文档触发 `ChangeStreamEventTooLarge`（16MB 限制）**：Change Stream 事件本身也是一条 BSON 文档；当 `update` 同时携带 `fullDocumentBeforeChange`、`fullDocument` 和 `updateDescription` 时，如果原文档已接近 8MB，拼接后的事件极易突破 16MB 导致流崩溃。解法是在管道 `$project` 中剔除无用大字段，或对大文档集合仅透传 `documentKey` 由下游反查。
- **分片集群空分片延迟问题**：在分片集群中，`mongos` 需要汇聚所有分片的事件并按 `clusterTime` 全局排序后才能输出；若某冷分片长期无写入，`mongos` 会等待 `periodicNoopIntervalSecs`（默认 **10 秒**）的心跳推进全局时钟。对实时性要求 `< 2s` 的分片业务，可将该集群参数调低至 `1~2` 秒。
- **监控指标必配**：持续采集消费者的 `checkpoint_lag_seconds`（当前系统时间减去最新落盘事件的 `clusterTime`）与 `dlq_message_count`，一旦同步延迟超过 30 秒立即触发告警，防止滞后超过 Oplog 窗口引发不可逆的 `286` 断流。
