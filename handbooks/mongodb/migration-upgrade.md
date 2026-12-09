## 大版本零停机升级铁律与前置核查

MongoDB 副本集与分片集群天然支持 **滚动升级（Rolling Upgrade）**，只要遵循严格顺序与兼容约束，即可实现业务无感知（仅 Primary 切换瞬间产生 1~3 秒可自动重试的切主抖动）。升级前必须遵守以下三条铁律：

1. **严禁跨大版本直跳**：必须逐级升级（如 `5.0 → 6.0 → 7.0 → 8.0`），绝不允许从 `5.0` 直接替换 `7.0` 二进制，否则元数据格式不兼容将直接导致节点拒绝启动或数据损坏。
2. **确认前置 `fCV` 已就绪**：升级到版本 `N+1` 前，当前集群的 `featureCompatibilityVersion (fCV)` 必须已设置为 `N`（而非处于 `N-1` 兼容态）。
3. **两阶段提交思想（先升二进制，观察稳定后再提 `fCV`）**：在调用 `setFeatureCompatibilityVersion` 之前，集群仅使用新内核但保持旧版磁盘格式，支持随时快速降级回滚；一旦提升 `fCV`，持久化格式不可逆前移（虽有 `downgrade` 流程但风险极高）。

### 升级前 6 项必检清单

```javascript
// 1. 核验当前版本与 featureCompatibilityVersion
db.version();
db.adminCommand({ getParameter: 1, featureCompatibilityVersion: 1 });

// 2. 核验副本集所有成员均健康（无 RECOVERING / DOWN）且延迟 < 2s
rs.status().members.map(m => ({
  name: m.name,
  state: m.stateStr,
  health: m.health,
  optime: m.optimeDate
}));

// 3. 核验 Oplog 保留窗口充足（建议 >= 24h，防止单节点升级重启耗时过长掉队）
rs.printReplicationInfo();
```

同时务必在业务侧核验三点：**驱动程序已升级至支持目标大版本的兼容矩阵**、**连接串已开启 `retryWrites=true&retryReads=true`**、**已对当前集群完成一份可验证的全量物理/逻辑备份**。

## 副本集零停机滚动升级完整 SOP

以 3 节点 PSS 副本集从 `6.0` 升级至 `7.0` 为例，严格按照 **“先 Hidden/延迟节点 → 再逐台普通 Secondary → 切主 → 原 Primary → 观察期后提 `fCV`”** 执行：

```bash
# ========== 阶段 1：逐台升级所有 Secondary 节点（每次仅操作 1 台！） ==========
# 1.1 在目标 Secondary 节点优雅停库，确保脏页刷盘与干净退出
mongosh --host 10.0.1.12:27017 -u admin -p --authenticationDatabase admin \
  --eval 'db.adminCommand({ shutdown: 1, timeoutSecs: 60 })'

# 1.2 替换 7.0 二进制包 / RPM / 容器镜像并启动服务
dnf install -y mongodb-org-7.0.14 mongodb-org-server-7.0.14
systemctl start mongod

# 1.3 验证节点恢复为 SECONDARY 且复制延迟归零后，再继续下一台 Secondary
mongosh --host 10.0.1.12:27017 -u admin -p --authenticationDatabase admin \
  --eval 'rs.hello().secondary; rs.printSecondaryReplicationInfo();'

# ========== 阶段 2：优雅切主（StepDown）并升级原 Primary ==========
# 2.1 在当前 Primary (10.0.1.11) 执行优雅降级：先等待从节点追平，再冻结 60 秒不参选
mongosh --host 10.0.1.11:27017 -u admin -p --authenticationDatabase admin \
  --eval 'rs.stepDown(60, 30)'

# 2.2 确认新主已在已升级的 7.0 节点选出，随后关闭原 Primary (10.0.1.11) 并升级至 7.0
mongosh --host 10.0.1.11:27017 -u admin -p --authenticationDatabase admin \
  --eval 'db.adminCommand({ shutdown: 1, timeoutSecs: 60 })'
dnf install -y mongodb-org-7.0.14 mongodb-org-server-7.0.14
systemctl start mongod
```

完成全部节点二进制升级后，**保持观察 24~72 小时**（重点观察慢日志、CPU、脏页率与业务驱动报错）。确认一切平稳后，在当前 Primary 执行 `fCV` 升级（MongoDB 7.0+ 必须显式携带 `confirm: true` 防误操作）：

```javascript
// 阶段 3：业务稳定观察期结束后，正式开启 7.0 持久化新特性
db.adminCommand({
  setFeatureCompatibilityVersion: "7.0",
  confirm: true
});
```

## 分片集群零停机滚动升级拓扑顺序

分片集群组件众多，**拓扑升级顺序绝不可颠倒**（例如严禁先升级 `mongos` 再升级 Config Server，否则新版 `mongos` 下发新协议会直接被旧版 CSRS 拒绝）：

| 升级步骤 | 目标组件 | 核心操作与注意事项 |
| :--- | :--- | :--- |
| **Step 1** | **全局 Balancer** | 在任意 `mongos` 执行 `sh.stopBalancer()` 并等待 `sh.isBalancerRunning() === false`，禁止升级期间 Chunk 迁移 |
| **Step 2** | **Config Server (CSRS)** | 按副本集滚动 SOP 逐台升级所有 Secondary → `rs.stepDown()` → 升级原 Primary |
| **Step 3** | **各 Shard 副本集** | 可多个 Shard 并行，但**每个 Shard 内部**必须严格遵循先 Secondary 后 Primary 的滚动顺序 |
| **Step 4** | **`mongos` 路由层** | 配合负载均衡器（LB）逐台摘除流量 → 升级二进制并重启 → 探活通过后重新挂回流量 |
| **Step 5** | **恢复 Balancer 与提 `fCV`** | 执行 `sh.startBalancer()`；灰度观察 24~72 小时后，在 `mongos` 统一执行 `setFeatureCompatibilityVersion` |

## 跨机房 / 跨云实时迁移：`mongosync` 无缝割接实战

对于 TB 级跨云/跨机房迁移，或需要从单副本集平滑升级为分片集群的场景，官方 **Cluster-to-Cluster Sync (`mongosync`)** 是唯一推荐的企业级零停机方案。

### 迁移方案选型对比

| 迁移方案 | 停机窗口 | 支持架构转换 | 支持跨大版本 | 适用场景 |
| :--- | :--- | :--- | :--- | :--- |
| `mongodump` / `mongorestore` | 长（需停写保证一致） | 支持 | 有限支持 | `< 50GB` 测试库或可接受小时级停机窗口的离线库 |
| 副本集加节点同步切主 | 秒级 | 不支持（仅同拓扑） | 不支持 | 同机房/内网直连的同大版本硬件换代 |
| **官方 `mongosync`** | **秒级（< 10s）** | **支持（RS↔RS / RS→Sharded / Sharded→Sharded）** | **支持（6.0+ 跨版）** | **核心生产集群跨云、跨机房、拓扑重构与零停机割接** |

### `mongosync` 配置文件与全生命周期割接流程

前提：源集群与目标集群均开启副本集且 `fCV >= 6.0`，目标集群必须为空（无用户业务集合），同步账号具备相应迁移权限。

```yaml
# /etc/mongosync.conf
cluster0: "mongodb://sync_user:SrcPass@src-1:27017,src-2:27017/?replicaSet=rs_src&authSource=admin"
cluster1: "mongodb://sync_user:DstPass@dst-1:27017,dst-2:27017/?replicaSet=rs_dst&authSource=admin"
logPath: "/var/log/mongosync"
port: 27182
verbosity: "INFO"
```

启动 `mongosync --config /etc/mongosync.conf` 后，通过内置 REST API 控制全量初始化、增量追平与割接提交：

```bash
# 1. 启动同步任务（启用 enableUserWriteBlocking=true 确保割接瞬间源库写阻塞、零脏写）
curl -s -X POST http://127.0.0.1:27182/api/v1/start \
  -H "Content-Type: application/json" \
  -d '{
    "source": "cluster0",
    "destination": "cluster1",
    "reversible": true,
    "enableUserWriteBlocking": true
  }'

# 2. 持续轮询同步进度，等待 state="RUNNING"、canCommit=true 且 lagTimeSeconds <= 1
curl -s http://127.0.0.1:27182/api/v1/progress | jq '{
  state, canCommit, lagTimeSeconds,
  copiedBytes: .progress.collectionCopy.copiedBytes,
  totalBytes: .progress.collectionCopy.totalBytes
}'

# 3. 进入割接窗口：应用暂停写请求（或由 mongosync 自动拦截用户写入），执行 Commit
curl -s -X POST http://127.0.0.1:27182/api/v1/commit \
  -H "Content-Type: application/json" -d '{}'

# 4. 轮询直到 state="COMMITTED"，确认数据校验通过后将业务连接串/DNS 切至目标集群
curl -s http://127.0.0.1:27182/api/v1/progress | jq '{state, canWrite}'
```

## 割接数据一致性校验与分级回退预案

切流前必须完成 **“元数据/索引核对 → 精确文档计数 → 采样内容哈希”** 三层校验，切忌依赖 `estimatedDocumentCount()`（其读取元数据估算值，异常重启后可能失真）。

### 快速核对脚本（源/目标库双端比对）

```javascript
// verify-migration.js：在源库与目标库分别执行，比对集合数、索引定义、精确条数及抽样校验和
const dbName = "mall";
const targetDb = db.getSiblingDB(dbName);
const report = [];

targetDb.getCollectionNames().sort().forEach(colName => {
  if (colName.startsWith("system.")) return;
  const col = targetDb.getCollection(colName);
  const exactCount = col.countDocuments({});
  const indexes = col.getIndexes().map(i => ({ name: i.name, key: i.key })).sort((a, b) => a.name.localeCompare(b.name));

  // 对首尾各 500 条文档（按 _id 排序）做确定性摘要抽样，快速捕获字段截断或类型漂移
  const headSample = col.find({}).sort({ _id: 1 }).limit(500).toArray();
  const tailSample = col.find({}).sort({ _id: -1 }).limit(500).toArray();
  const digest = hex_md5(EJSON.stringify({ headSample, tailSample }));

  report.push({
    collection: colName,
    exactCount: exactCount,
    indexCount: indexes.length,
    sampleMd5: digest
  });
});

printjson(report);
```

对于百亿级金融账务库，建议搭配 MongoDB 官方开源工具 **`migration-verifier`** 在后台全量分片比对每条文档的 BSON 哈希值，实现 100% 字节级一致性验证。

### 分级回退预案（保障最坏情况下分钟级恢复）

- **场景 A：大版本滚动升级期间（尚未提升 `fCV`）出现性能严重回退**：按相反步骤将已升级节点逐台降级回原版本二进制包并重启，全程零数据丢失。
- **场景 B：`mongosync` 割接切流后新集群发现业务异常**：由于启动同步时显式开启了 `"reversible": true`，一旦新集群切入流量后需要紧急回退，**立刻调用反向同步接口**将新集群在割接后产生的新增量反向同步回原集群，随后再无损切回老集群：

```bash
# 仅在启动时配置了 reversible=true 且当前处于 COMMITTED 状态时可用
curl -s -X POST http://127.0.0.1:27182/api/v1/reverse \
  -H "Content-Type: application/json" -d '{}'
```

- **场景 C：保留旧集群只读快照至少 7 天**：割接成功后切勿立即销毁旧集群，应停止业务写入但保持快照留存至少 7 天，为延迟暴露的长尾数据核对问题留出兜底溯源依据。
