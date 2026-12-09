## 多文档 ACID 事务演进与架构前提

MongoDB 从一开始就支持**单文档级别原子性**（修改同一文档内多个字段与内嵌数组天然具备 ACID 语义）。随着金融、电商核心账务场景普及，MongoDB 逐步补齐了跨文档与跨分片的完整多文档事务能力：

- **MongoDB 4.0+**：支持**副本集**内跨集合、跨数据库的多文档 ACID 事务（基于 WiredTiger 的快照隔离 Snapshot Isolation）。
- **MongoDB 4.2+**：扩展支持**分片集群**的分布式跨分片多文档事务（底层采用两阶段提交 2PC 协议协调各 Shard）。
- **前置强制条件**：多文档事务**仅支持 WiredTiger 引擎且必须部署在副本集或分片集群上**（单机 Standalone 实例不支持事务）；此外，事务中涉及的集合在 4.4 之前必须预先创建（4.4+ 已支持在事务内隐式创建集合与索引，但生产仍强烈建议提前预建）。

## `session.withTransaction()` 标准用法与自动重试机制

分布式环境下，多文档事务极易因主从切换、写写锁冲突（WriteConflict）或网络瞬断而中断。MongoDB 官方驱动提供了高级回调 API **`session.withTransaction()`**，它会自动捕获并透明重试两类可恢复错误标签：

1. **`TransientTransactionError`**：事务执行阶段遭遇写冲突或节点切换，自动回滚并重新执行整个事务闭包。
2. **`UnknownTransactionCommitResult`**：`commitTransaction` 阶段网络超时导致客户端无法确定提交是否成功，驱动会自动安全重试提交命令（借助 `txnNumber` 幂等校验），彻底避免重复扣款或状态错乱。

### 生产级转账扣库存多文档事务示例（Node.js / mongosh 风格）

```javascript
const session = client.startSession();

const txOptions = {
  readPreference: "primary",                   // 事务内的读操作必须路由至主节点
  readConcern: { level: "snapshot" },          // 快照隔离，保证事务期间看到一致数据视图
  writeConcern: { w: "majority", j: true }     // 多数派落盘确认，防止主从切换事务回滚
};

try {
  await session.withTransaction(async () => {
    const accounts = client.db("finance").collection("accounts");
    const ledger = client.db("finance").collection("ledger_logs");

    // 1. 条件扣款（必须传入 { session }，否则该操作会脱离事务独立提交！）
    const debitRes = await accounts.updateOne(
      { accountId: "A1001", balance: { $gte: Decimal128.fromString("100.00") } },
      { $inc: { balance: Decimal128.fromString("-100.00") } },
      { session }
    );
    if (debitRes.modifiedCount !== 1) {
      throw new Error("INSUFFICIENT_BALANCE"); // 抛出业务异常将自动 abortTransaction
    }

    // 2. 目标账户入账
    await accounts.updateOne(
      { accountId: "A2002" },
      { $inc: { balance: Decimal128.fromString("100.00") } },
      { session }
    );

    // 3. 写入资金流水凭证
    await ledger.insertOne(
      {
        txId: "TX202612090001",
        from: "A1001",
        to: "A2002",
        amount: Decimal128.fromString("100.00"),
        createdAt: new Date()
      },
      { session }
    );
  }, txOptions);
} finally {
  await session.endSession();
}
```

**编码铁律**：事务回调内部必须是**完全幂等**的业务逻辑！严禁在 `withTransaction` 闭包内直接调用发短信、扣外部第三方支付接口等不可回滚的副作用操作，因为发生 `TransientTransactionError` 时闭包会被自动重跑多次。

## 事务硬限制、性能边界与 WiredTiger 缓存代价

过度滥用多文档事务是 MongoDB 性能退化的经典杀手，架构师必须清晰认知以下三条硬边界：

| 限制维度 | 默认硬约束 | 生产越界后果与规避策略 |
| :--- | :--- | :--- |
| 事务存活超时 | `transactionLifetimeLimitSeconds: 60`（默认 60 秒） | 超过 60 秒自动强制中止回滚；**严禁在事务内夹杂 RPC 调用或人工审批等待**，单事务执行时间应严格控制在 **< 200ms** |
| Oplog 体积限制 | 4.0 单事务受 16MB Oplog 限制；4.2+ 已支持拆分多条 Oplog | 虽然取消了 16MB 硬上限，但单事务修改数万条文档仍会造成 Oplog 瞬间暴涨与从节点严重复制延迟；单事务修改文档数建议控制在 **< 1000 条** |
| WiredTiger 缓存钉住（Cache Pinning） | 活跃长事务会阻止 WiredTiger 释放旧 MVCC 快照历史页 | 长事务不提交会导致大量历史版本滞留内存，迅速推高 **WiredTiger Cache 使用率与脏页率**，引发整库驱逐卡顿 |

### 监控线上事务运行健康度

```javascript
// 通过 serverStatus 查看事务提交、中止与当前活跃长事务数
const tx = db.serverStatus().transactions;
printjson({
  currentActive: tx.currentActive,
  currentOpen: tx.currentOpen,
  totalStarted: tx.totalStarted,
  totalCommitted: tx.totalCommitted,
  totalAborted: tx.totalAborted,
  abortRatioPct: tx.totalStarted > 0
    ? +((tx.totalAborted / tx.totalStarted) * 100).toFixed(2)
    : 0
});
```

若 `abortRatioPct` 持续升高，通常意味着存在热点文档写写并发争抢（`WriteConflict`），应优化业务锁粒度或改为异步队列串行化更新。

## 建模抉择：何时坚持单文档原子性而非跨文档事务？

MongoDB 官方最佳实践反复强调：**80% 以上本以为需要多文档事务的场景，其实通过合理的文档内嵌建模就可以消除**。

- **优先单文档原子操作**：
  - 订单与订单商品明细：将明细数组内嵌在订单文档内，创建/取消订单天然单文档原子，性能是跨文档事务的 3~5 倍。
  - 库存扣减与乐观锁防超卖：利用 `findOneAndUpdate({ skuId: "S01", stock: { $gte: qty } }, { $inc: { stock: -qty } })` 即可一步完成原子校验与扣减，完全无需开启事务。
- **确需使用多文档事务的场景**：
  - 跨账户双边资金划转（借方扣款 + 贷方入账 + 审计流水）。
  - 跨集合状态强一致流转且无法合并为一个聚合根文档的金融/计费核心链路。

## 事务生产避坑清单

- **切勿忘记给每个操作透传 `{ session }`**：漏传 `{ session }` 不会报错，但该语句会逃逸到事务之外立即提交，一旦后续回滚将造成极其隐蔽的账务不平！
- **事务内严禁执行非索引慢查询**：长事务长时间持有意向锁并钉住 MVCC 快照，事务中所有读写必须 100% 精准命中索引。
- **警惕热点账户死锁与频繁重试**：电商平台大商户统一收款账户高并发入账时，切勿把所有并发支付都放入修改同一商户余额文档的大事务中，应改用“异步流水入账 + 定时汇总入余额”的削峰模式。
