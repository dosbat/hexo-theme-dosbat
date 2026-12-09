## 从关系范式到文档建模：四大核心生产模式

关系型数据库强调第三范式（3NF）以消除冗余、依赖运行时 `JOIN` 拼装视图；而 MongoDB 的底层存储单元是单条连续 BSON 文档（上限 **16MB**），WiredTiger 每次读写均以整页为单位进入内部缓存。因此 MongoDB 建模的第一性原则是 **“经常一起读取的数据应当存放在一起（Data that is accessed together should be stored together）”**，同时严格控制单文档体积与热数据集（Working Set）膨胀。

在生产实践中，以下四种设计模式能够覆盖 80% 以上的高并发读写与存储成本优化场景：

| 设计模式 | 核心解决痛点 | 典型业务场景 | 关键收益 |
| :--- | :--- | :--- | :--- |
| **Bucket（分桶模式）** | 时序/日志文档数爆炸、索引体积占满内存 | IoT 传感器上报、接口监控指标、交易流水归档 | 文档数与索引体积骤降 **90%~99%** |
| **Computed（预计算模式）** | 每次读请求实时 `$group` 聚合耗尽 CPU | 商品总销量/好评率、账户总资产、实时大盘 | 读延迟从百毫秒降至 `< 2ms`，读写解耦 |
| **Subset（子集模式）** | 文档携带超大冷数据数组挤爆 WiredTiger Cache | 商品详情页评论、用户历史操作记录、帖子回帖 | 热工作集缩小 5~20 倍，显著提升缓存命中率 |
| **Extended Reference（扩展引用）** | 高频列表查询反复 `$lookup` 引发严重读放大 | 订单列表展示买家/商户信息、审批流展示发起人 | 彻底消除高频跨集合关联，避免分片散射聚集 |

## Bucket 分桶模式：物联网与日志索引体积缩减 90%

在 IoT 监控、埋点日志或行情采集场景中，若每台设备每秒写入 1 条独立文档，10,000 台设备一天将产生 **8.64 亿条文档**。每条文档仅 `_id` 和 `{ deviceId: 1, ts: 1 }` 索引就需消耗数十字节元数据，很快导致索引体积突破百 GB 并将 WiredTiger Cache 彻底打满。

**Bucket 模式**将同一设备在固定时间窗口（如每小时）或固定数量上限（如每桶最多 200 条）的采样点打包为一条文档，并在桶顶层同步维护 `count`、`min`、`max`、`sum` 预聚合指标：

```javascript
// 1. 创建支撑原子分桶与范围查询的复合索引
db.sensor_buckets.createIndex({ deviceId: 1, bucketHour: 1, count: 1 }, { name: "idx_device_hour_count" });

// 2. 原子写入分桶：按设备 + 小时 + 每桶上限 200 条自动切新桶
const now = new Date();
const bucketHour = new Date(Math.floor(now.getTime() / 3600000) * 3600000);
const temp = 37.4;

db.sensor_buckets.updateOne(
  { deviceId: "DEV-8801", bucketHour, count: { $lt: 200 } },
  {
    $push: { readings: { ts: now, temp, hum: 48.2 } },
    $inc: { count: 1, sumTemp: temp },
    $min: { minTemp: temp },
    $max: { maxTemp: temp },
    $setOnInsert: { deviceId: "DEV-8801", bucketHour, createdAt: now }
  },
  { upsert: true }
);

// 3. 范围查询与按小时聚合：无需展开 readings 即可直接读取桶级统计
db.sensor_buckets.aggregate([
  { $match: { deviceId: "DEV-8801", bucketHour: { $gte: ISODate("2026-12-09T00:00:00Z"), $lt: ISODate("2026-12-09T23:59:59Z") } } },
  { $project: { _id: 0, bucketHour: 1, avgTemp: { $divide: ["$sumTemp", "$count"] }, minTemp: 1, maxTemp: 1, samples: "$count" } }
]);
```

> **Bucket 模式 vs 原生 Time Series Collections（MongoDB 5.0+）**：MongoDB 5.0+ 内置了自动列式压缩的时序集合（`timeseries: { timeField, metaField, granularity }`），底层同样采用自动分桶。如果业务仅做纯时序追加与 TTL 过期，优先选用原生 Time Series Collection；如果需要自定义桶内预聚合字段（如 `sumTemp`/`p99`）或对单桶进行复杂原地更新，手动 Bucket 模式可控性更高。

## Computed 预计算模式：消除高频实时聚合

当某类聚合指标满足 **“读远多于写”**（如读/写比 > 10:1）时，不应在每次查询时执行 `$group` 扫描成千上万条明细，而应采用 **Computed 模式**在写入路径或异步任务中增量维护结果。

```javascript
// 场景：订单支付成功后，同时写入订单明细并原子累加当日商户汇总（Computed 桶）
const session = db.getMongo().startSession();
try {
  session.startTransaction({ writeConcern: { w: "majority" } });
  const ordersCol = session.getDatabase("mall").getCollection("orders");
  const statsCol = session.getDatabase("mall").getCollection("merchant_daily_stats");

  ordersCol.insertOne({
    _id: "ORD-20261209-9001",
    merchantId: "M-1024",
    amount: NumberDecimal("299.00"),
    statDate: "2026-12-09",
    paidAt: new Date()
  });

  // 直接用 $inc 维护预计算指标，读大盘时单条主键点查即可 O(1) 返回
  statsCol.updateOne(
    { merchantId: "M-1024", statDate: "2026-12-09" },
    {
      $inc: { orderCount: 1, gmv: NumberDecimal("299.00") },
      $set: { updatedAt: new Date() }
    },
    { upsert: true }
  );

  session.commitTransaction();
} catch (err) {
  session.abortTransaction();
  throw err;
} finally {
  session.endSession();
}
```

对于热点极高的单行计数器（如双十一全平台 GMV 单文档高频 `$inc` 引发写冲突），应采用 **分片计数器（Sharded Counter）**，将写入打散到 `shardSlot: 0..15` 共 16 条文档中，读时仅聚合这 16 条文档即可消除单文档锁争抢。

## Subset 子集模式：解决大数组拖垮 WiredTiger Cache

WiredTiger 以整个文档（及其所在 B-Tree 页）为粒度加载进内部缓存。如果 `products` 集合的每个商品文档里都内嵌了全部 3,000 条用户评价（单文档达 1.2MB），哪怕商品详情页首屏只展示最新 10 条评论，系统也会被迫将 1.2MB 冷数据全部载入内存，很快挤爆 Working Set 并引发高频磁盘换页。

**Subset 模式**将主文档严格瘦身，只保留高频首屏所需的“热子集”，完整历史存入独立集合：

```javascript
// 1. 新评论写入全量集合 reviews（独立持久化、支持分页与检索）
const newReview = {
  _id: ObjectId(), productId: "SKU-5501", userId: "U-9012",
  userName: "陈工", rating: 5, content: "固态盘读写稳定，温控优秀", createdAt: new Date()
};
db.reviews.insertOne(newReview);

// 2. 原子刷新主集合 products 内的热点子集：仅保留最新 10 条，杜绝文档膨胀
db.products.updateOne(
  { _id: "SKU-5501" },
  {
    $push: {
      topReviews: {
        $each: [{ reviewId: newReview._id, userName: newReview.userName, rating: newReview.rating, content: newReview.content, createdAt: newReview.createdAt }],
        $sort: { createdAt: -1 },
        $slice: 10
      }
    },
    $inc: { reviewCount: 1, ratingSum: newReview.rating }
  }
);
```

通过 `topReviews` 截断为 10 条，单商品文档体积从 1.2MB 压降至 **< 4KB**，同等 32GB WiredTiger Cache 可常驻的热点商品数提升 **300 倍**。

## Extended Reference 扩展引用模式：消除高频 `$lookup`

在微服务或电商订单系统中，`orders` 集合如果仅存 `customerId` 和 `merchantId`，每次渲染订单列表页都要通过 `$lookup` 去关联 `users` 与 `merchants` 集合。在分片集群中，跨集合 `$lookup` 极易触发全分片散射聚集与高延迟。

**Extended Reference 模式**在写入订单时，把目标实体中 **高频展示且低频变更的少量字段** 冗余嵌入订单快照：

```json
{
  "_id": "ORD-20261209-9001",
  "status": "PAID",
  "totalAmount": { "$numberDecimal": "299.00" },
  "customer": {
    "id": "U-9012",
    "nickname": "陈工",
    "vipLevel": "GOLD"
  },
  "merchant": {
    "id": "M-1024",
    "shopName": "极客硬件官方旗舰店"
  },
  "createdAt": { "$date": "2026-12-09T14:20:00Z" }
}
```

数据一致性维护策略需分场景处理：
- **历史凭证类字段（如订单下单时的收货人、商品快照名、单价）**：天然要求不可变，无需回刷。
- **弱一致展示类字段（如商户改名、用户头像变更）**：监听源集合的 Change Streams 或消息队列，异步批量更新近 90 天内活跃单据即可（如 `updateMany({ "merchant.id": id, status: { $in: ["CREATED", "PAID"] } }, ...)`）。

## 四大线上经典反模式与治理清单

生产故障复盘中，超过半数的 MongoDB 性能雪崩并非源于硬件瓶颈，而是以下四类典型反模式所致：

| 线上反模式 | 底层性能劣化机制 | 生产预警信号 | 根治重构方案 |
| :--- | :--- | :--- | :--- |
| **1. 无界数组（Unbounded Array）** | 每次 `$push` 引发整条 BSON 重写、Oplog 暴涨、多键索引维护风暴，最终撞上 16MB 硬限制写入失败 | Oplog 窗口急剧缩短、文档平均体积持续增长、`dirty%` 飙升 | 改用 **Bucket 分桶**、**Subset 子集** 或独立子集合（引用模式） |
| **2. 单库上万集合（Massive Collections）** | WiredTiger 为每个集合与每个索引维护独立 `.wt` 文件句柄与内存元数据，Checkpoint 需遍历所有句柄导致严重卡顿与内存膨胀 | 单副本集集合 + 索引总数 `> 10,000`，`flushes` 耗时数秒且内存居高不下 | 严禁“按租户建库/按天建集合”；改为共享集合 + `tenantId` 复合前缀索引 + TTL 自动清理 |
| **3. 过多索引与冗余索引写放大** | 每增加 1 个二级索引，单次写入就要多维护 1 棵 B-Tree，产生多倍脏页与 WiredTiger 内存占用 | 写延迟高、`totalIndexSize > dataSize`、存在大量未命中索引 | 单集合索引严格控制在 **5~8 个**以内，定期跑 `$indexStats` 删除 0 命中与前缀冗余索引 |
| **4. 当作强 JOIN 关系库用** | 过度 3NF 拆表 + 多层嵌套 `$lookup` + 大范围多文档事务，彻底丧失文档局部性与单文档原子性优势 | 慢日志充斥 `$lookup` 与 `COLLSCAN`、事务锁冲突 `WriteConflict` 频发 | 合并强内聚子实体、落地 Extended Reference；若确需强关联分析，应选用 PostgreSQL/MySQL |

### 生产 Schema 体检脚本与 `$jsonSchema` 强校验

定期在从节点运行以下巡检脚本，第一时间发现超大文档、集合爆炸与僵尸索引：

```javascript
// 1. 巡检当前实例总集合与索引文件数（警惕逼近 10,000 红线）
let totalCols = 0, totalIdxs = 0;
db.adminCommand({ listDatabases: 1 }).databases.forEach(d => {
  const curDb = db.getSiblingDB(d.name);
  curDb.getCollectionNames().forEach(c => {
    totalCols++;
    totalIdxs += curDb.getCollection(c).getIndexes().length;
  });
});
printjson({ totalCollections: totalCols, totalIndexes: totalIdxs });

// 2. 为核心集合开启服务端 JSON Schema 校验，拦截脏数据类型与超限数组
db.runCommand({
  collMod: "products",
  validator: {
    $jsonSchema: {
      bsonType: "object",
      required: ["_id", "price", "topReviews"],
      properties: {
        price: { bsonType: "decimal", description: "金额必须为 Decimal128" },
        topReviews: {
          bsonType: "array",
          maxItems: 20,
          description: "热评论子集数组硬上限，防止演化为无界数组"
        }
      }
    }
  },
  validationLevel: "moderate",   // 仅拦截新写入与修改的合法文档，避免阻断历史存量更新
  validationAction: "error"
});
```

- **上线前必查**：所有数组字段在设计评审阶段都必须回答“最大元素上限是多少”；无法给出确定上限（例如 `<= 200`）的数组一律禁止直接内嵌。
- **治理节奏**：每个季度对核心库执行一次 `$indexStats` 与 `collStats` 审计，核验 `avgObjSize`、`totalIndexSize / dataSize` 比值及索引命中率。
