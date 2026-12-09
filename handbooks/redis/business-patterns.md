## 秒杀高并发扣减：Lua 原子防超卖与 MQ 异步落库

秒杀场景的核心矛盾是**瞬时十万级并发争抢极少量库存**。若直接走 MySQL `UPDATE stock = stock - 1 WHERE stock >= 1`，行锁竞争会瞬间打满数据库连接池。生产标准架构采用 **网关限流 → Redis Lua 原子预扣减 → MQ 异步落库建单 → 延迟队列关单回补库存** 的漏斗模型。

### 1. 生产级 Lua 原子扣减脚本（状态检查 + 防重限购 + 扣库存）

将多个读写步骤封装在单条 Lua 脚本中由 Redis 单线程原子执行，彻底杜绝并发竞态超卖与“一人多单”刷单。注意在 **Redis Cluster** 模式下，同一个脚本操作的多个 Key 必须使用相同 HashTag（如 `{sku:10086}`）确保落在同一分片槽位。

```lua
-- KEYS[1]: 库存 Hash Key，例如 seckill:{10086}:meta (字段: stock, status, limit)
-- KEYS[2]: 已购用户计数 Hash Key，例如 seckill:{10086}:bought
-- ARGV[1]: userId
-- ARGV[2]: 购买数量 qty (正整数)
-- ARGV[3]: 请求幂等号 reqId（可选用于日志追踪）
-- 返回值: 1=扣减成功, -1=活动未开始/不存在, -2=超过个人限购, -3=库存不足

local metaKey   = KEYS[1]
local boughtKey = KEYS[2]
local userId    = ARGV[1]
local qty       = tonumber(ARGV[2])

if not qty or qty <= 0 then
    return -4
end

-- 1. 校验活动状态与库存数据存在性
local status = redis.call('HGET', metaKey, 'status')
if status ~= '1' then
    return -1
end

local stock = tonumber(redis.call('HGET', metaKey, 'stock') or '0')
local limit = tonumber(redis.call('HGET', metaKey, 'limit') or '1')

-- 2. 校验用户个人限购（防并发重复提交超买）
local userBought = tonumber(redis.call('HGET', boughtKey, userId) or '0')
if userBought + qty > limit then
    return -2
end

-- 3. 校验库存充足性
if stock < qty then
    return -3
end

-- 4. 原子扣减库存并累加用户已购数
redis.call('HINCRBY', metaKey, 'stock', -qty)
redis.call('HINCRBY', boughtKey, userId, qty)
return 1
```

### 2. MQ 异步落库与异常兜底链路

Redis 扣减返回 `1` 后，应用层**不要同步写 MySQL**，而是立即向 RocketMQ / Kafka 发送建单消息并响应前端“排队中”：

1. **防“Redis 扣减成功但发 MQ 失败”丢单**：发 MQ 失败或超时时，立即执行补偿 Lua 脚本（回加 `stock` 并扣减 `boughtKey` 中该用户计数）；若应用进程在扣减后直接崩溃，通过定时对账任务比对 Redis 扣减明细流水（可在 Lua 中额外 `XADD` 写入一条轻量 Stream 流水）与订单表，自动补单或回补库存。
2. **消费者幂等落库**：MySQL 订单表建立 `(activity_id, user_id, req_id)` 唯一索引，消费端严格防重；扣减 MySQL 实际库存成功后写订单。
3. **超时未支付自动回补**：订单创建后发 15 分钟延迟消息；关单成功（数据库状态由 `UNPAID` CAS 改为 `CLOSED`）后，再回调 Redis 恢复库存与用户限购额度，**防止重复回补导致库存虚增**。

---

## ZSet 实时排行榜与“同分先达成排前面”复合 Score 编码

电商热销榜、游戏战力榜、直播间打赏榜通常要求：**分数高者排前；分数完全相同时，更早达到该分数的用户排在前面**。而 Redis ZSet 仅支持按 `double` 类型单维度排序，同分时默认按 Member 字典序排序，无法满足业务诉求。

### 核心陷阱：IEEE 754 `double` 53 位精度红线

Redis ZSet 的 Score 是 IEEE 754 双精度浮点数（64 位），其**能够精确表示且不丢失末尾精度的最大连续整数仅为 $2^{53} - 1 = 9,007,199,254,740,991$（约 15~16 位十进制数）**。

**常见错误**：把秒级时间戳（10 位）拼到分数小数部分或直接乘以 $10^{10}$，一旦分数超过 $10^6$，总有效数字超过 16 位，低位时间戳就会被浮点舍入截断，导致“同分排序随机失效”！

### 生产推荐位运算编码方案（严格控制在 53 位内）

使用相对纪元时间偏移量压缩时间戳位宽，例如：
- **低 28 位（时间位）**：以活动开始或 `2025-01-01 00:00:00` 为纪元起点 `EPOCH = 1735689600`，28 位无符号整数可表示约 **8.5 年** 的秒级时间（$2^{28} - 1 = 268,435,455$）。取反编码 `timePart = MAX_OFFSET - (nowSec - EPOCH)`，时间越早 `timePart` 越大。
- **高 25 位（分数位）**：可精确支持 `0 ~ 33,554,431`（约 3355 万）的整数分值；若业务分数更大，可按活动周期（如 30 天仅需 22 位，约 419 万秒）压缩时间位，为分数留出 **31 位（支持 21 亿）**。

```go
package rank

import "time"

const (
	epochSec   int64 = 1735689600 // 2025-01-01 00:00:00 UTC
	timeBits   uint  = 28         // 覆盖约 8.5 年（秒级）
	maxTimeOff int64 = (1 << timeBits) - 1
	maxScore   int64 = (1 << (53 - timeBits)) - 1 // 33,554,431
)

// EncodeCompositeScore 编码复合分值：分数高者靠前，同分达成时间早者靠前
func EncodeCompositeScore(score int64, achievedAt time.Time) float64 {
	if score < 0 {
		score = 0
	}
	if score > maxScore {
		score = maxScore
	}
	offset := achievedAt.Unix() - epochSec
	if offset < 0 {
		offset = 0
	}
	if offset > maxTimeOff {
		offset = maxTimeOff
	}
	// 达成越早，offset 越小，invertedTime 越大
	invertedTime := maxTimeOff - offset
	combined := (score << timeBits) | invertedTime
	return float64(combined)
}

// DecodeScore 从 ZSet 返回的 Score 中还原真实业务整数分数
func DecodeScore(composite float64) int64 {
	return int64(composite) >> timeBits
}
```

对于跨周期榜单（如“近 7 日热榜”），按天写入 `rank:daily:20261209`，每日定时用 `ZUNIONSTORE rank:weekly 7 rank:daily:... WEIGHTS 1 1 ...` 聚合生成周榜，避免单 Key 无限膨胀。

---

## HyperLogLog：12KB 实现亿级 UV 统计

传统用 `Set` 记录亿级活跃用户 ID，假设每个 UID 占 16 字节，1 亿 UV 需消耗超过 **2GB** 内存；而 Redis **HyperLogLog（HLL）** 是基于概率基数估计的数据结构，**无论统计 1 万还是 10 亿独立元素，单 Key 固定最多占用 12KB 内存**，标准误差仅 **0.81%**，极其适合页面 UV、搜索独立用户数、广告独立曝光统计。

```bash
# 1. 记录单日页面访问用户（返回 1 表示基数估值发生变化）
PFADD uv:page:home:20261209 "u_10001" "u_10002" "u_10003"
PFADD uv:page:home:20261210 "u_10002" "u_10004"

# 2. 获取单日近似 UV
PFCOUNT uv:page:home:20261209

# 3. 跨多天去重合并计算周 UV（直接将多日 HLL 合并到目标 Key，内存依然仅 12KB）
PFMERGE uv:page:home:week50 uv:page:home:20261209 uv:page:home:20261210
PFCOUNT uv:page:home:week50
```

| 统计方案 | 1 亿 UV 内存消耗 | 精确度 | 支持明细判断（是否访问过） | 适用场景 |
| :--- | :--- | :--- | :--- | :--- |
| `Set` | ~2.5 GB | 100% 精确 | 支持（`SISMEMBER`） | 百万以内精确集合、需反查个体 |
| `Bitmap` | ~12.5 MB（连续整型 ID） | 100% 精确 | 支持（`GETBIT`） | 连续数字 UID、需位运算求留存 |
| `HyperLogLog` | **固定 12 KB** | 误差约 0.81% | **不支持** | 亿级大盘 UV、跨天去重聚合、允许微小误差 |

---

## Bitmap 签到、活跃统计与次日留存位运算

Bitmap 底层复用 String，每个用户仅占 **1 bit**，1 亿连续整型用户仅需 `10^8 / 8 ≈ 12MB`，且支持硬件级按位逻辑运算（`BITOP AND/OR/XOR`），非常适合用户签到与留存分析。

```bash
# 场景 A：按月记录单个用户签到状态（Key: sign:uid:10086:202612，offset=日期-1）
SETBIT sign:uid:10086:202612 0 1   # 12月1日签到
SETBIT sign:uid:10086:202612 1 1   # 12月2日签到
SETBIT sign:uid:10086:202612 2 1   # 12月3日签到
# 统计本月累计签到天数
BITCOUNT sign:uid:10086:202612
# 使用 BITFIELD 一次性读取前 3 天无符号 3 位整数（返回 7 = 二进制 111），在应用层快速计算连续签到天数
BITFIELD sign:uid:10086:202612 GET u3 0

# 场景 B：大盘日活（DAU）与次日留存计算（offset=用户连续自增 ID）
SETBIT dau:20261209 10086 1
SETBIT dau:20261210 10086 1
# 交集运算得出 12月9日 与 12月10日 两天均活跃的次日留存用户位图
BITOP AND retention:20261209:d1 dau:20261209 dau:20261210
BITCOUNT retention:20261209:d1
EXPIRE retention:20261209:d1 86400
```

> **生产 BigKey 避坑**：`SETBIT` 偏移量上限为 $2^{32}-1$（512MB）。**严禁直接拿雪花算法 64 位 ID 或稀疏大 ID（如 `offset = 800000000`）作为 Bitmap 偏移量**！即便只写入 1 个用户，Redis 也会瞬间分配上百 MB 连续零填充内存导致主线程阻塞。稀疏 ID 必须先做分片取模或通过连续整型映射表转换，且单 Bitmap Key 建议按 1000 万用户分桶（`dau:20261209:shard:{uid/10000000}`）。

---

## 分布式幂等 Token 设计（防表单重复提交与支付重入）

面对网络超时重试、用户狂点提交按钮或 MQ 重复投递，需采用 **“预签发 Token + 原子消费状态机”** 实现严格接口幂等：

1. **预签发阶段**：前端打开下单/支付页时调用服务端生成唯一 `token`（UUID/Snowflake），写入 `SET idemp:token:<token> "INIT" EX 1800`。
2. **原子校验与状态流转（切忌先 `GET` 再 `DEL` 导致并发穿透！）**：请求提交时执行 Lua 脚本将状态原子从 `INIT` 切换为 `PROCESSING`（带短 TTL 防节点崩溃死锁）；业务执行成功后更新为 `DONE` 或缓存结果，若业务因瞬时故障可重试则删除或回滚状态。

```lua
-- KEYS[1]: idemp:token:<token>
-- ARGV[1]: 处理中锁超时（秒，例如 30）
-- 返回值: 1=首次合法请求（已进入处理中）, 0=正在处理中（拦截并发重入）, -1=Token不存在或已消费
local cur = redis.call('GET', KEYS[1])
if not cur then
    return -1
elseif cur == 'INIT' then
    redis.call('SET', KEYS[1], 'PROCESSING', 'EX', tonumber(ARGV[1]))
    return 1
else
    return 0
end
```

该模式相比直接 `GET + DEL` 的优势在于：若第一次请求执行业务逻辑耗时 2 秒期间发生了网络重试，服务端可清晰返回“请求处理中，请勿重复提交”，而非误报“Token 无效”，大幅提升金融支付与核心写接口的健壮性。
