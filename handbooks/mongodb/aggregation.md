## 聚合管道核心架构与常用阶段

MongoDB 的 **Aggregation Pipeline（聚合管道）** 将文档流依次传入多个处理阶段（Stage），完成过滤、变形、分组统计与跨集合关联。相比已废弃的 MapReduce，聚合管道由 C++ 原生引擎执行，并可利用底层索引下推（Pushdown）与流水线优化。

生产环境中最核心的 7 个管道阶段及其工程注意点如下：

| 阶段 | 核心作用 | 内存与性能特征 |
| :--- | :--- | :--- |
| `$match` | 按条件过滤文档 | **必须尽量置于管道最前端**，只有前置 `$match` 能命中 B-Tree 索引 |
| `$sort` | 按指定字段排序 | 位于 `$match` 之后且与索引一致时免排序；否则为阻塞阶段，受 100MB 内存限制 |
| `$project` / `$unset` | 裁剪或重塑输出字段 | 尽早剔除大文本/大数组字段，减少后续阶段在内存中的文档拷贝体积 |
| `$group` | 分组聚合（`$sum`/`$avg`/`$push`） | **阻塞阶段（Blocking Stage）**，需缓存全部分组状态，易触发 100MB 内存阈值 |
| `$unwind` | 将数组拆分为多条文档 | 会成倍放大文档数；若必须在拆包后过滤，先用 `$match` 缩窄母文档集合 |
| `$lookup` | 左外连接其他集合 | 被关联集合的 `foreignField` **必须建立索引**，否则退化为嵌套循环全表扫描 |
| `$facet` | 单次输入并行执行多条子管道 | 常用于分页同时统计 `total` 与 `items`；**注意 `$facet` 内部各子管道无法使用索引** |

### 生产级聚合查询范例

以下示例展示统计最近 7 天已支付订单的商户 GMV 排行，同时关联商户名称并输出分页结果：

```javascript
db.orders.aggregate([
  // 1. 最前置 $match，精准命中复合索引 { status: 1, paidAt: -1, merchantId: 1 }
  {
    $match: {
      status: "PAID",
      paidAt: { $gte: new Date(Date.now() - 7 * 86400 * 1000) }
    }
  },
  // 2. 尽早投影，仅保留参与分组的精简字段，降低内存占用
  {
    $project: {
      _id: 0,
      merchantId: 1,
      payAmount: 1
    }
  },
  // 3. 按商户汇总订单数与总金额
  {
    $group: {
      _id: "$merchantId",
      orderCount: { $sum: 1 },
      totalGMV: { $sum: "$payAmount" }
    }
  },
  // 4. 按 GMV 倒序取 Top 20（触发 Top-K 堆排序优化，而非全量排序）
  { $sort: { totalGMV: -1 } },
  { $limit: 20 },
  // 5. 在 $limit 缩窄为 20 条后再执行 $lookup，极大减少关联次数
  {
    $lookup: {
      from: "merchants",
      localField: "_id",
      foreignField: "merchantId",     // merchants.merchantId 必须存在索引
      pipeline: [
        { $project: { _id: 0, name: 1, region: 1 } }
      ],
      as: "merchantInfo"
    }
  },
  { $unwind: { path: "$merchantInfo", preserveNullAndEmptyArrays: true } }
], {
  allowDiskUse: true,
  maxTimeMS: 5000
});
```

## 管道阶段顺序优化与引擎自动重写

MongoDB 查询优化器会在执行前对管道进行静态重写（如将 `$sort + $limit` 合并为有界堆排 Top-K、尝试将紧跟 `$project` 后的 `$match` 前移），但生产代码仍应遵循以下显式优化原则：

1. **尽早过滤与截断（Filter & Limit Early）**：把 `$match` 放在第 1 阶段，把 `$lookup`、`$unwind`、`$addFields` 等昂贵操作尽量推迟到 `$limit` 或 `$group` 之后。
2. **避免在 `$facet` 中包揽前置过滤**：`$facet` 会阻断索引下推，务必把公共的 `$match` 和 `$sort` 写在 `$facet` 之前，`$facet` 内部仅保留轻量级的 `$count` 与 `$skip/$limit`。
3. **警惕 `$skip` 深分页**：当 `$skip` 达到十万级时，引擎仍需扫描并丢弃前面全部索引键。海量数据翻页应改用 **游标分页（Seek Pagination）**，以上一页最后一条的 `_id` 或 `(createdAt, _id)` 作为下一页 `$match` 条件。
4. **`$lookup` 防范 16MB 文档溢出**：如果主文档关联出数万条子文档，直接写入 `as` 数组会瞬间突破 16MB 上限。应在 `$lookup` 内嵌 `pipeline` 做聚合或 `$limit`，或在应用层拆分为批量 `$in` 查询。

## 100MB 内存阶段限制与 `allowDiskUse` 治理

MongoDB 对单个阻塞聚合阶段（如 `$group`、`$sort`、`$bucket`、`$setWindowFields`）默认设置了 **100MB 内存上限**。若数据量超标且未开启磁盘溢写，引擎将直接抛出错误：

```text
Exceeded memory limit for $group, but didn't allow external sort. Pass allowDiskUse: true to opt in.
```

- **开启 `allowDiskUse: true` 的双刃剑**：允许超限阶段在 `dbPath/_tmp` 目录落盘执行外部归并排序或哈希分组，避免查询失败（MongoDB 6.0+ 默认已将 `allowDiskUseByDefault` 设为 `true`）。但磁盘溢写会带来极高的随机磁盘 IO，若高并发在线接口频繁触发落盘，极易拖垮整个实例的磁盘吞吐。
- **治理原则**：
  - **在线核心交易接口**：必须通过索引消除内存排序，通过预聚合或物化视图（`$merge` 定时生成汇总表）避免大范围 `$group`，不应依赖 `allowDiskUse` 掩盖架构缺陷。
  - **离线报表/BI 聚合**：开启 `allowDiskUse: true` 的同时，将其路由至 **Hidden 隐藏从节点** 或独立分析节点，并设置合理的 `maxTimeMS` 上限。

## 使用 `explain()` 深度剖析聚合管道

对复杂聚合查询，上线前必须执行 `explain("executionStats")` 核查两点：一是 `stages[0].$cursor` 是否命中预期索引，二是是否出现全表扫描或磁盘溢写：

```javascript
db.orders.explain("executionStats").aggregate([
  { $match: { status: "PAID", paidAt: { $gte: ISODate("2025-01-01T00:00:00Z") } } },
  { $group: { _id: "$merchantId", total: { $sum: "$payAmount" } } },
  { $sort: { total: -1 } },
  { $limit: 10 }
]);
```

重点解读返回 JSON 中的关键位置：

- `stages[0].$cursor.queryPlanner.winningPlan`：确认包含 `IXSCAN` 且没有 `COLLSCAN`；若能做到覆盖扫描（仅需索引列即可完成 `$group`），则不会出现 `FETCH`。
- `stages[0].$cursor.executionStats`：检查 `nReturned`、`totalKeysExamined`、`totalDocsExamined` 与 `executionTimeMillis`。
- 后续阶段对象中的 `nReturned` 与 `executionTimeMillisEstimate`：快速定位是 `$group`、`$lookup` 还是 `$sort` 消耗了绝大部分耗时。若某 `$group` 阶段出现 `usedDisk: true`，即说明已突破 100MB 内存红线。

## 生产避坑清单

- **禁止用 `$group` + `$push: "$$ROOT"` 聚合超大数组**：一旦某个分组包含数千条完整文档，不仅突破 100MB 阶段限制，生成的单条输出文档也会超过 16MB BSON 上限。
- **时区与日期截断**：使用 `$dateTrunc`（5.0+）或 `$dateToString` 按天统计时，务必显式传入 `timezone: "+08:00"`，否则默认按 UTC 切分导致国内业务报表出现 8 小时偏移。
- **高频看板改用增量物化**：每分钟被刷数百次的统计大盘严禁实时聚合百万级流水表，应通过定时任务配合 `$merge` 增量写入汇总集合，将聚合耗时从秒级降至毫秒级。
