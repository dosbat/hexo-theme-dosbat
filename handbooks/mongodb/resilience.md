## MongoDB 线上三大雪崩诱因拆解

在高并发生产架构中，MongoDB 很少因为“单纯 QPS 略高”而缓慢退化，绝大多数严重宕机都表现为**级联雪崩（Cascading Avalanche）**。核心诱因集中在以下三条路径：

1. **诱因一：无索引慢查询堆积耗尽 Tickets 与连接池**
   某次新功能上线漏建索引，导致单条查询从 2ms 退化为 5 秒全表扫描。高并发请求瞬间占满 WiredTiger 默认的 **128 张 Read Tickets**，后续原本毫秒级的正常点查全部卡在 `globalLock.currentQueue` 排队；应用端连接池随之耗尽并不断超时重试，进一步把流量放大 3~5 倍，彻底拖死整套副本集。
2. **诱因二：WiredTiger Cache 脏页率破 20% 触发应用线程同步驱逐**
   大批量导入脚本、集中式 TTL 过期清理或无节流的 BulkWrite 瞬间写入海量文档，磁盘 IOPS 写满导致后台驱逐线程跟不上刷脏速度。一旦脏页占比触碰 **20%** 红线，所有业务读写线程被迫挂起去同步刷脏页，全库 P99 延迟从 5ms 断崖式暴跌至 10 秒以上。
3. **诱因三：缓存层失效或穿透流量直打 MongoDB**
   Redis 缓存集群抖动、大促热点 Key 集体过期（缓存雪崩）或恶意请求穿透查询不存在的 ID，导致数万 QPS 绕过缓存直接击穿 MongoDB；若底层还伴随冷数据磁盘随机读，WiredTiger Cache 命中率骤降引发磁盘 IO 打满雪崩。

## 第一道防线：查询强制 `maxTimeMS` 超时熔断

**客户端驱动的 Socket Timeout 不会终止 MongoDB 服务端的查询执行！** 即使应用层 3 秒超时断开连接，那条全表扫描的慢查询依然会在 `mongod` 后台继续狂飙几分钟吞噬 CPU 与 Tickets。

生产规范要求：**所有在线业务查询与聚合必须强制携带服务端超时参数 `maxTimeMS`**（如核心接口 1500ms~3000ms，列表查询 5000ms），超时后由 `mongod` 服务端主动中断释放资源：

```javascript
// Node.js / mongosh 强制配置服务端执行超时，杜绝僵尸慢查询拖垮 Tickets
const docs = await db.collection("orders")
  .find({ tenantId: "T100", status: "PENDING" })
  .sort({ createdAt: -1 })
  .limit(50)
  .maxTimeMS(2000)
  .toArray();

// 聚合管道同样必须在 options 中传入 maxTimeMS
const stats = await db.collection("orders").aggregate(
  [
    { $match: { status: "PAID", paidAt: { $gte: startTime } } },
    { $group: { _id: "$merchantId", total: { $sum: "$amount" } } }
  ],
  { maxTimeMS: 5000, allowDiskUse: false }
).toArray();
```

此外，可在服务底座（Repository/DAO 中间件）全局拦截所有无 `maxTimeMS` 的查询并注入默认上限，在测试/预发环境开启 `notablescan` 参数直接拒绝任何未命中索引的 `COLLSCAN` 请求：

```javascript
// 仅限测试/压测环境开启：强制拦截一切全表扫描查询并直接抛错，上线前消灭隐患
db.adminCommand({ setParameter: 1, notablescan: true });
```

## 第二道防线：连接池精细治理与上限测算

MongoDB 每个客户端连接在服务端会占用约 **1MB 栈内存**与独立工作线程。若 50 个微服务 Pod 每个盲目配置 `maxPoolSize=500`，瞬间就会向单台 `mongod` 压出 25,000 条连接，引发严重的线程上下文切换风暴与 OOM。

### 生产级连接串与连接池基线配置

```text
mongodb://app_order:StrongPass@10.0.1.11:27017,10.0.1.12:27017,10.0.1.13:27017/order_db?replicaSet=rs_order_prod&maxPoolSize=50&minPoolSize=10&maxIdleTimeMS=60000&waitQueueTimeoutMS=2000&connectTimeoutMS=3000&socketTimeoutMS=5000&serverSelectionTimeoutMS=5000&retryWrites=true&appName=order-api
```

| 参数 | 推荐基线 | 工程作用与雪崩防护意义 |
| :--- | :--- | :--- |
| `maxPoolSize` | 单实例 **20 ~ 100**（确保全集群总连接数 `< 5000`） | 防止应用扩容后总连接数打爆 `mongod` 内存与线程调度 |
| `minPoolSize` | **5 ~ 15** | 保持最小温热长连接，避免流量突刺时集中 TLS 握手与 SCRAM 认证打满 CPU |
| `waitQueueTimeoutMS` | **1000 ~ 3000ms** | 连接池满时快速失败（Fail-Fast）触发上层限流降级，绝不能设为 `0`（无限等待） |
| `socketTimeoutMS` | 略大于 `maxTimeMS`（如 `5000ms`） | 防止网络半开连接导致业务协程永久挂死 |
| `maxIdleTimeMS` | `60000ms` | 流量低谷期自动回收闲置连接，释放服务端内存 |

## 第三道防线：读写分离与离线流量物理隔离

- **在线读写分离**：对于允许秒级延迟的详情页、商品列表等高并发读流量，使用 `readPreference=secondaryPreferred&maxStalenessSeconds=90`，将读压力分摊至 2 个从节点，保护主节点专心处理写请求与核心强一致读。
- **离线/BI/导出大查询硬隔离**：报表统计、运营后台模糊导出等“重查询”**严禁打到线上主从节点**！应专门挂载一个 **Hidden 隐藏从节点**（独立配置大内存规格），由报表服务使用直连（`directConnection=true`）或通过副本集 Tag Set（`readPreferenceTags=workload:analytics`）精准路由过去，彻底隔绝缓存污染与 Tickets 抢占。
- **写入侧流量整形（Write Throttling）**：批量回刷数据或历史迁移脚本必须按每批 `500~1000` 条做 `bulkWrite({ ordered: false })`，并在批次间休眠 `50~200ms`，同时轮询 `serverStatus().wiredTiger.cache` 脏页率，一旦超过 `12%` 自动降速暂停：

```javascript
// 带 WiredTiger 脏页率背压感知的安全批量写入脚本片段
async function safeBulkFlush(collection, ops, batchSize = 500) {
  for (let i = 0; i < ops.length; i += batchSize) {
    // 实时检查主库脏页率，超过 12% 主动避让，严防触发 20% 同步驱逐雪崩
    const wt = (await adminDb.command({ serverStatus: 1 })).wiredTiger.cache;
    const dirtyPct = (wt["tracked dirty bytes in the cache"] / wt["maximum bytes configured"]) * 100;
    if (dirtyPct > 12) {
      await new Promise(r => setTimeout(r, 1000));
    }
    await collection.bulkWrite(ops.slice(i, i + batchSize), {
      ordered: false,
      writeConcern: { w: "majority" }
    });
    await new Promise(r => setTimeout(r, 80)); // 稳定写入节奏，平滑从节点 Oplog 延迟
  }
}
```

## 第四道防线：Redis 缓存协同与 Change Streams 实时失效

面对超高 QPS 热点读场景，MongoDB 必须与 Redis 形成纵深防线：

1. **防缓存穿透与击穿**：空结果缓存短 TTL（如 30 秒）或前置布隆过滤器；热点 Key 回源加分布式互斥锁（Singleflight），避免万级并发同时回源打穿 MongoDB；TTL 统一附加 `±15%` 随机抖动防止集体过期。
2. **基于 Change Streams 解耦缓存失效**：相比在业务代码各处散落 `redis.del()`（极易漏删或因进程崩溃导致双写不一致），利用 MongoDB 原生 **Change Streams**（底层订阅 Oplog）可实时监听集合变更并精准清理或更新 Redis 缓存：

```javascript
// 独立缓存同步 Worker：监听 products 集合变更，实时失效 Redis 对应缓存
const pipeline = [
  { $match: { operationType: { $in: ["update", "replace", "delete"] } } }
];

// 持久化 resumeToken，保证 Worker 重启后断点续传不丢事件
const changeStream = db.collection("products").watch(pipeline, {
  resumeAfter: lastSavedResumeToken
});

for await (const event of changeStream) {
  const docId = event.documentKey._id.toString();
  await redis.del(`product:detail:${docId}`);
  await saveResumeToken(event._id);
}
```

## 高并发压测与雪崩演练清单

- **禁止在应用层对超时查询盲目重试**：读超时重试只会向濒临崩溃的数据库泼油救火；仅对幂等写操作保留驱动层内置的 `retryWrites=true`。
- **提前预热与限流降级**：大促前核对全部核心接口执行计划，在 API 网关层按 QPS 与错误率配置熔断器（Circuit Breaker），当 MongoDB P99 超过 200ms 时优先降级非核心推荐与统计模块。
