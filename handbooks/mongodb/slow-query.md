## 慢查询阈值与 Database Profiler 级别管理

MongoDB 默认将执行耗时超过 **100ms** 的操作记录为慢查询（输出至 `mongod.log`）。在生产环境中，高频核心库往往需要将阈值收紧至 **50ms** 甚至 **20ms**，以提前捕捉退化的索引查询。

**Database Profiler** 可以将慢操作结构化写入当前库的固定大小集合（Capped Collection）`system.profile`，支持动态调整级别而无需重启实例：

| Profiler 级别 | 行为说明 | 生产使用建议 |
| :--- | :--- | :--- |
| `0`（默认） | 关闭 `system.profile` 写入，仅慢于阈值的操作仍会写入 `mongod.log` | 高并发核心库日常稳态运行 |
| `1` | 仅采集耗时超过 `slowms` 的慢操作（支持配合 `sampleRate` 采样） | 日常巡检与灰度定位慢查询，开销极低 |
| `2` | 采集**全部**读写操作写入 `system.profile` | **严禁在生产高峰长时间开启**，仅限短时（1~2 分钟）排查特定异常 |

### 在线配置 Profiler 与固定集合扩容

`system.profile` 默认大小仅 1MB，高流量业务几秒就会循环覆盖。建议先关闭 Profiler，删除重建为 100MB~512MB，再按需开启级别 `1` 并结合采样率：

```javascript
// 1. 查看当前数据库 Profiling 配置
db.getProfilingStatus();

// 2. 在线调整 system.profile 容量为 256MB 并开启 1 级慢查询采集（阈值 50ms，采样 50%）
db.setProfilingLevel(0);
db.system.profile.drop();
db.createCollection("system.profile", { capped: true, size: 256 * 1024 * 1024 });
db.setProfilingLevel(1, { slowms: 50, sampleRate: 0.5 });

// 3. 也可以仅记录特定集合或全表扫描操作（filter 过滤，4.4+ 支持）
db.setProfilingLevel(1, {
  slowms: 50,
  filter: {
    $or: [
      { millis: { $gt: 100 } },
      { planSummary: /COLLSCAN/ }
    ]
  }
});
```

### 查询 `system.profile` 排查实战

```javascript
// 查找最近 1 小时内最慢的 10 条非系统慢查询，关注扫描比与执行计划摘要
db.system.profile.find({
  ns: { $not: /\.system\./ },
  ts: { $gte: new Date(Date.now() - 3600 * 1000) }
}, {
  ts: 1, op: 1, ns: 1, millis: 1,
  keysExamined: 1, docsExamined: 1, nreturned: 1,
  planSummary: 1, command: 1
}).sort({ millis: -1 }).limit(10);

// 按集合与执行计划聚合，快速揪出高频全表扫描（COLLSCAN）或内存排序（SORT）
db.system.profile.aggregate([
  { $match: { ns: { $not: /\.system\./ } } },
  {
    $group: {
      _id: { ns: "$ns", plan: "$planSummary", op: "$op" },
      count: { $sum: 1 },
      avgMs: { $avg: "$millis" },
      maxMs: { $max: "$millis" },
      totalDocsExamined: { $sum: "$docsExamined" }
    }
  },
  { $sort: { count: -1 } },
  { $limit: 15 }
]);
```

## 解析 `mongod.log` 结构化 JSON 慢日志

自 MongoDB 4.4 起，`mongod.log` 全面切换为 **JSON Lines** 格式。即使未开启 Profiler（级别 0），所有超过 `operationProfiling.slowOpThresholdMs` 的慢操作都会以 `"msg":"Slow query"` 落盘到日志文件。使用 `jq` 可在命令行秒级聚合分析线上慢日志：

```bash
# 1. 筛选耗时超过 200ms 的慢查询，输出时间、集合、执行计划、扫描文档数与耗时
jq -r 'select(.msg=="Slow query" and .attr.durationMillis > 200) |
  [.t."$date", .attr.ns, .attr.planSummary, "docs:" + (.attr.docsExamined|tostring), "ms:" + (.attr.durationMillis|tostring)] | @tsv' \
  /var/log/mongodb/mongod.log | tail -n 30

# 2. 按集合（ns）与执行计划（planSummary）统计慢查询频次 Top 10
jq -r 'select(.msg=="Slow query") | "\(.attr.ns)\t\(.attr.planSummary)"' \
  /var/log/mongodb/mongod.log | sort | uniq -c | sort -rn | head -n 10

# 3. 专门抓取发生全表扫描（COLLSCAN）或磁盘溢写排序（usedDisk）的危险查询
jq -c 'select(.msg=="Slow query" and ((.attr.planSummary // "" | contains("COLLSCAN")) or .attr.usedDisk == true)) |
  {ts: .t."$date", ns: .attr.ns, ms: .attr.durationMillis, plan: .attr.planSummary, cmd: .attr.command}' \
  /var/log/mongodb/mongod.log | tail -n 20
```

## `explain("executionStats")` 执行计划深度解读

`explain()` 支持三种模式：`queryPlanner`（仅看优化器选出的计划，不实际执行）、`executionStats`（真正执行并返回详细统计，**调优首选**）和 `allPlansExecution`（同时展示候选索引竞争过程）。

```javascript
db.orders.find({
  tenantId: "T100",
  status: "PAID",
  amount: { $gte: 200 }
}).sort({ createdAt: -1 }).limit(20).explain("executionStats");
```

阅读 `executionStats` 输出时，必须逐项核验以下核心信号：

| 关键字段 / Stage | 健康表现 | 危险信号与优化方向 |
| :--- | :--- | :--- |
| `winningPlan.stage` | `IXSCAN`、`PROJECTION_COVERED`、`LIMIT` | 出现 `COLLSCAN`（全表扫描）或 `SORT`（无索引内存排序）必须立即建/改索引 |
| `FETCH` | 紧跟高选择性 `IXSCAN` 之后，且回表数接近 `nReturned` | 回表过滤掉大量文档（`totalDocsExamined >> nReturned`），说明索引缺过滤列 |
| `totalKeysExamined` | 接近或略大于 `nReturned` | 远大于 `nReturned`（如扫 10 万键返回 10 条），说明索引列顺序违反 ESR |
| `totalDocsExamined` | `0`（覆盖查询）或接近 `nReturned` | 扫描文档数 / 返回文档数 **比值 > 10** 即需警惕；比值 > 100 属于严重性能缺陷 |
| `executionTimeMillis` | 核心在线查询 < 20ms | > 100ms 需结合 `storage.data.bytesRead` 判断是索引问题还是磁盘 IO 抖动 |

## `db.currentOp()` 与 `db.killOp()` 紧急止血

当线上突发无索引大查询拖垮 CPU 或占满连接池时，DBA 必须在分钟级内定位并终止失控操作：

```javascript
// 1. 查找当前正在运行且耗时超过 5 秒的活跃业务操作（过滤掉副本集内部复制线程）
db.currentOp({
  active: true,
  secs_running: { $gte: 5 },
  ns: { $not: /^local\./ },
  "command.hello": { $exists: false }
}).inprog.forEach(op => {
  printjson({
    opid: op.opid,
    secs: op.secs_running,
    ns: op.ns,
    client: op.client,
    appName: op.appName,
    planSummary: op.planSummary,
    waitingForLock: op.waitingForLock,
    command: op.command
  });
});

// 2. 终止单个失控查询（opid 取自上一步输出）
db.killOp(128945);

// 3. 紧急批量清理同一类耗时超 30 秒且正在全表扫描的 find 查询（止血利器）
db.currentOp({
  active: true,
  op: "query",
  secs_running: { $gt: 30 },
  planSummary: "COLLSCAN"
}).inprog.forEach(op => {
  print("Killing opid: " + op.opid + " ns: " + op.ns);
  db.killOp(op.opid);
});
```

## 慢查询常态化治理清单

- **在连接串强制注入 `appName`**：例如 `mongodb://.../?appName=order-service-prod`，使 `mongod.log` 和 `currentOp()` 直接暴露发起慢查询的微服务名，避免定位责任人耗时。
- **每周定时巡检 `planSummary: COLLSCAN`**：配合 Filebeat 将 `mongod.log` 接入 Elasticsearch/Loki，对全表扫描和大扫描比查询配置每日汇总报表。
- **区分查询优化器缓存过期**：当集合数据分布剧变导致老执行计划劣化时，可用 `db.collection.getPlanCache().clear()` 强制清理计划缓存触发重新评估。
