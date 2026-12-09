## 核心索引类型与适用场景

MongoDB 底层采用 **B-Tree（WiredTiger 实际实现为 B+Tree 变体）** 维护索引。合理设计索引是规避全集合扫描（`COLLSCAN`）的第一道防线，常见索引类型与生产用法如下：

| 索引类型 | 创建语法示例 | 典型场景与注意事项 |
| :--- | :--- | :--- |
| 单键索引 | `{ userId: 1 }` | 等值点查或单字段范围排序；`_id` 默认自带唯一索引 |
| 复合索引 | `{ tenantId: 1, status: 1, createdAt: -1 }` | 多条件组合查询，必须严格遵循最左前缀与 ESR 原则 |
| 多键索引（Multikey） | `{ tags: 1 }`（字段为数组时自动识别） | 数组元素匹配；**复合索引中最多只允许一个数组字段**，避免笛卡尔积爆炸 |
| TTL 过期索引 | `{ expireAt: 1 }, { expireAfterSeconds: 0 }` | 自动清理会话、验证码、短期日志；后台线程每 60s 巡检删除，不保证毫秒级精确 |
| 唯一索引 | `{ email: 1 }, { unique: true }` | 业务唯一约束；注意文档缺失该字段会被视为 `null`，多条缺失将冲突（需配合部分索引） |
| 部分索引（Partial） | `{ orderNo: 1 }, { partialFilterExpression: { status: "ACTIVE" } }` | 仅索引满足过滤条件的热数据，大幅缩小索引体积，替代已废弃的 `sparse` 索引 |

生产环境创建高频核心索引示例：

```javascript
// 1. 复合索引：按租户+状态查最新订单
db.orders.createIndex(
  { tenantId: 1, status: 1, createdAt: -1 },
  { name: "idx_tenant_status_created" }
);

// 2. 部分唯一索引：仅对未软删除且 phone 非空的记录强校验唯一性
db.users.createIndex(
  { phone: 1 },
  {
    unique: true,
    partialFilterExpression: {
      deletedAt: { $exists: false },
      phone: { $type: "string" }
    },
    name: "uk_active_phone"
  }
);

// 3. TTL 索引：基于 expireAt 字段精确指定每条文档的过期时间
db.audit_logs.createIndex(
  { expireAt: 1 },
  { expireAfterSeconds: 0, name: "ttl_expire_at" }
);
```

## 复合索引 ESR（Equality → Sort → Range）黄金法则

设计多字段复合索引时，字段顺序直接决定查询是否会退化为低效的内存排序（`SORT` Stage）或扫描海量无效索引键。**ESR 原则** 规定了最优字段排列次序：

1. **E（Equality，等值匹配）放最前**：如 `status: "PAID"`、`tenantId: 1001`，第一时间将 B-Tree 搜索空间收窄到极小子区间。多个等值字段之间，通常将区分度（基数）高的字段靠前，或在多查询共用时把公共前缀靠前。
2. **S（Sort，排序字段）放中间**：如 `.sort({ createdAt: -1 })`。在等值字段锁定后，索引键已天然按 `createdAt` 排好序，查询引擎直接顺序读取，彻底消除内存排序。
3. **R（Range，范围过滤）放最后**：如 `amount: { $gte: 100, $lte: 500 }`、`createdAt: { $gt: ... }`、`$in`（多值时等价于范围）、`$ne`。

### 正反例深度对比

假设核心业务查询为：查询指定商户（`merchantId = "M01"`）下、金额大于 500（`amount > 500`）的订单，并按创建时间倒序取前 20 条（`sort({ createdAt: -1 }).limit(20)`）。

- **反例索引（E-R-S）**：`{ merchantId: 1, amount: 1, createdAt: -1 }`
  - `amount > 500` 是范围匹配，命中后底层的 `createdAt` 处于无序状态。
  - 执行计划被迫出现 **`SORT`（内存排序）**，MongoDB 必须把该商户所有大于 500 元的几万条文档全部加载进内存排序后再截断前 20 条，一旦排序内存超过 **32MB**（7.0 默认 `internalQueryMaxBlockingSortMemoryUsageBytes` 为 100MB）直接报错失败。
- **正例索引（E-S-R）**：`{ merchantId: 1, createdAt: -1, amount: 1 }`
  - `merchantId` 精准定位后，引擎沿着 `createdAt: -1` 的有序链表直接扫描，每遇到一条 `amount > 500` 即收集，凑满 20 条立即停止（无 `SORT` 阶段，无内存爆炸风险）。

> 唯一例外：若某范围条件过滤性极强（例如 `amount > 100000` 全库仅匹配 5 条记录），此时将 Range 置于 Sort 之前（E-R-S）扫描 5 条再内存排序反而快于沿时间倒序扫描数百万条低额订单。上线前务必用 `explain("executionStats")` 实测对比。

## 覆盖查询（Covered Query）极致优化

当查询的所有过滤条件与返回字段（Projection）**完全包含在同一个索引中**，且显式排除了 `_id`（`{ _id: 0 }`）时，MongoDB 无需回表读取原始数据页，称为 **覆盖查询**。在 `explain("executionStats")` 中表现为 **`totalDocsExamined: 0`** 且执行计划不含 `FETCH` 阶段：

```javascript
// 索引: { merchantId: 1, createdAt: -1, orderNo: 1 }
db.orders.find(
  { merchantId: "M01" },
  { _id: 0, orderNo: 1, createdAt: 1 }
).sort({ createdAt: -1 }).limit(20).explain("executionStats");
```

注意：如果索引字段包含数组（Multikey Index）或嵌套子文档的模糊匹配，覆盖查询可能失效，必须通过执行计划中的 `IXSCAN -> PROJECTION_COVERED` 确认。

## 索引基数、内存代价与冗余索引治理

每多建一条索引，都会带来三重隐性开销：**写入放大**（每次插入/更新需同步修改所有受影响索引 B-Tree）、**WiredTiger Cache 挤占**（索引常驻内存挤出热数据页）、**查询优化器计划缓存变复杂**。生产环境应定期巡检并清理低效或冗余索引：

1. **避免低基数单列索引**：例如在布尔字段 `isDeleted` 或仅 2 个枚举值的 `gender` 上单独建索引，过滤比极差，几乎不会被优化器选中（若只查占比 1% 的稀有值，应使用**部分索引**）。
2. **合并前缀冗余索引**：若已存在 `{ a: 1, b: 1, c: 1 }`，则单独的 `{ a: 1 }` 和 `{ a: 1, b: 1 }` 属于完全前缀冗余，可以直接删除。
3. **基于 `$indexStats` 识别僵尸索引**：

```javascript
// 统计 orders 集合各索引自上次重启以来的命中次数与占用体积
db.orders.aggregate([
  { $indexStats: {} },
  {
    $project: {
      name: 1,
      key: 1,
      ops: "$accesses.ops",
      since: "$accesses.since"
    }
  },
  { $sort: { ops: 1 } }
]);

// 确认业务已不再使用后，先隐藏索引观察一周再彻底删除（4.4+ 零风险下线姿势）
db.orders.hideIndex("idx_legacy_unused");
// 若发现慢查询回退，可秒级恢复：db.orders.unhideIndex("idx_legacy_unused");
// 观察无异常后正式删除：
db.orders.dropIndex("idx_legacy_unused");
```

## 生产变更与建索引避坑清单

- **4.2+ 混合式建索引**：现代 MongoDB 已弃用 `background: true` 选项，默认采用 **Hybrid Index Build**（仅在开始和结束阶段加极短的排他锁，中间构建过程不阻塞业务读写）。但大表建索引仍会消耗大量磁盘 IO 与 WiredTiger 缓存，**严禁在业务高峰期对亿级大表建索引**。
- **使用 `hideIndex` 灰度下线索引**：删除老索引前务必先 `hideIndex()` 观察至少 1 个完整业务周期（含周报/月结定时任务），确认无慢查询告警再执行 `dropIndex()`。
- **控制单集合索引数量**：生产规范建议单集合索引不超过 **8~10 个**，且总索引大小控制在 WiredTiger Cache 容量之内，避免热索引被反复换出磁盘。
