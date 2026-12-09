## 九大数据结构全景与典型场景选型

Redis 的核心竞争力在于“内存操作 + 贴近业务语义的数据结构”。生产中切忌把所有业务对象都序列化为 JSON 丢进 `String`，而应结合读写模式、单条体积、范围查询需求与内存成本做精准选型。

| 数据结构 | 典型生产场景 | 高频命令与时间复杂度 | 核心底层编码（Redis 7.x） |
| :--- | :--- | :--- | :--- |
| `String` | 缓存、分布式锁、全局计数器、Session | `GET`/`SET`/`INCR` $O(1)$；`MGET` $O(N)$ | `int`、`embstr`、`raw`（SDS） |
| `Hash` | 用户画像、商品属性、千万小 Key 分桶压缩 | `HGET`/`HSET` $O(1)$；`HGETALL` $O(N)$ | `listpack`、`hashtable` |
| `List` | 轻量队列、最新动态 Feed、固定长度窗口 | `LPUSH`/`RPOP` $O(1)$；`LRANGE` $O(S+N)$ | `listpack`、`quicklist` |
| `Set` | 标签体系、共同好友、抽奖去重 | `SADD`/`SISMEMBER` $O(1)$；`SINTER` $O(N \times M)$ | `intset`、`listpack`、`hashtable` |
| `ZSet` | 实时排行榜、延时队列、限流滑动窗口 | `ZADD`/`ZREM` $O(\log N)$；`ZRANGEBYSCORE` $O(\log N + M)$ | `listpack`、`skiplist` + `dict` |
| `Bitmap` | 日活签到、千万用户布尔标记 | `SETBIT`/`GETBIT` $O(1)$；`BITCOUNT` $O(N)$ | 基于 `String`（最大 512MB） |
| `HyperLogLog` | UV 近似去重统计（误差 ~0.81%） | `PFADD` $O(1)$；`PFCOUNT` $O(1)$（固定 12KB） | 稀疏/稠密矩阵（基于 `String`） |
| `GEO` | 附近门店、骑手实时距离计算 | `GEOADD` $O(\log N)$；`GEOSEARCH` $O(N+\log M)$ | 基于 `ZSet`（52 位 Geohash） |
| `Stream` | 持久化消息队列、消费者组与 ACK 确认 | `XADD` $O(1)$；`XREADGROUP` $O(M)$ | `Radix Tree` + `listpack` |

---

## 底层编码演进与转换阈值参数

Redis 通过 `redisObject` 封装键的值对象，并根据数据规模在**紧凑编码（省内存、CPU 缓存友好）**与**标准哈希/跳表编码（查询稳定 $O(1)$/$O(\log N)$）**之间自动单向升级（注意：元素删减后**不会**自动降级回紧凑编码）。

### 1. String 的三种编码：`int` / `embstr` / `raw`

- **`int`**：64 位有符号整数直接内联在 `redisObject.ptr` 指针中，零额外堆分配。
- **`embstr`**：字符串长度 $\le 44$ 字节时，`redisObject`（16B）与 SDS 头部和字符数组在一次 `malloc` 中连续分配（总计 $\le 64$ 字节，刚好契合单个 CPU Cache Line）。
- **`raw`**：超过 44 字节或对 `embstr` 执行 `APPEND`/`SETRANGE` 修改后，转为独立两次分配的动态字符串（SDS）。

### 2. 集合类型紧凑编码与 `redis.conf` 阈值

Redis 7.0 已全面使用 `listpack` 替代旧版 `ziplist`（彻底消除 `ziplist` 级联更新导致的毛刺）。关键转换参数如下：

```conf
# Hash：字段数 <= 512 且每个 field/value 长度 <= 64 字节时使用 listpack
hash-max-listpack-entries 512
hash-max-listpack-value 64

# ZSet：成员数 <= 128 且每个 member 长度 <= 64 字节时使用 listpack
zset-max-listpack-entries 128
zset-max-listpack-value 64

# Set：全为整数且元素数 <= 512 用 intset；非整数小集合（Redis 7.2+）用 listpack
set-max-intset-entries 512
set-max-listpack-entries 128
set-max-listpack-value 64

# List：单节点 listpack 大小上限（-2 表示 8KB，推荐默认）与两端不压缩节点数
list-max-listpack-size -2
list-compress-depth 0
```

使用 `OBJECT ENCODING` 和 `MEMORY USAGE` 可直接验证线上 Key 的实际编码与内存开销：

```bash
# 观察 String 编码随长度和修改动作的变化
redis-cli SET k:num 10086
redis-cli OBJECT ENCODING k:num
# 输出: "int"

redis-cli SET k:short "12345678901234567890123456789012345678901234"
redis-cli OBJECT ENCODING k:short
# 输出: "embstr"（刚好 44 字节）

redis-cli APPEND k:short "!"
redis-cli OBJECT ENCODING k:short
# 输出: "raw"（超过 44 字节或就地修改均升级为 raw）

# 查看紧凑 Hash 与普通 Hash 的内存占用对比
redis-cli HSET user:bucket:1001 9921 "1"
redis-cli OBJECT ENCODING user:bucket:1001
# 输出: "listpack"
redis-cli MEMORY USAGE user:bucket:1001 SAMPLES 5
```

---

## 实战：Hash 分桶压缩千万级小 Key 内存

在风控标签、短链映射、设备状态等场景中，如果直接存储 1,000 万个 `String` 键值（例如 `SET dev:10000001 "1"`），每个 Key 除了数据本身，还会产生约 64~96 字节的全局字典 `dictEntry`、`redisObject` 和 SDS 元数据开销，1,000 万个 Key 往往吃掉 **800MB~1.1GB** 内存。

### 分桶设计原则

将数值 ID 按固定桶大小（如每桶 `500` 个字段，贴近 `hash-max-listpack-entries 512`）折叠进同一个 `Hash`：

- **桶 Key 计算**：`bucket_id = id / 500` → `dev:b:{bucket_id}`
- **字段名计算**：`field = id % 500`
- **编码收益**：20,000 个 Hash 取代 10,000,000 个顶层 Key，所有 Hash 均保持 `listpack` 连续内存布局，总内存可从 ~900MB 骤降至 **120MB~160MB**（节省 **80%+**）。

```bash
# 原方案：每个 ID 一个独立 String Key（顶层字典膨胀严重）
SET dev:1000499 "active"

# 分桶方案：bucket = floor(1000499 / 500) = 2000，field = 1000499 % 500 = 499
HSET dev:b:2000 499 "active"
HGET dev:b:2000 499

# 验证整个桶仍处于 listpack 编码
OBJECT ENCODING dev:b:2000
# 期望输出: "listpack"
```

### 调优与避坑清单

1. **桶大小不要盲目调大**：`listpack` 查找是 $O(N)$ 线性扫描。`hash-max-listpack-entries` 建议控制在 `512~1000`；一旦超过 2000，CPU 遍历开销会显著抬升延迟。
2. **字段过期限制**：Redis 7.4 之前 `Hash` 不支持单字段独立 TTL（7.4 新增 `HEXPIRE`）。若旧版本需要单记录过期，只能在 value 中拼入过期时间戳并在业务层校验，或按天/小时建立滚动桶 Key 整体 `EXPIRE`。
3. **警惕 `Bitmap` 稀疏空洞**：对自增 ID 使用 `SETBIT` 极省内存，但若业务传入一个随机超大偏移量（如 `SETBIT uv 1000000000 1`），Redis 会立刻分配约 128MB 连续零填充内存，瞬间引发阻塞和 OOM。
4. **`ZSet` 精度陷阱**：`ZSet` 的 score 是 IEEE 754 双精度浮点数，精确表示的整数上限为 $2^{53} \approx 9 \times 10^{15}$，切勿直接把 19 位雪花算法 ID 或纳秒时间戳直接塞进 score，否则高位相同、低位截断导致排序错乱。
5. **生产优先 `HyperLogLog` 替代 `Set` 算 UV**：百万级 UV 用 `Set` 需上百 MB，用 `HyperLogLog` 仅固定 12KB，且支持 `PFMERGE` 跨天聚合周活/月活。
6. **编码不会自动降级**：当某个 `Hash` 因突发流量超过 512 个字段升级为 `hashtable` 后，即使后续通过 `HDEL` 删到只剩 10 个字段，其底层编码仍会永久保持 `hashtable`（直到 Key 被删除重建或经过 RDB 重启加载）。

---

## 生产 Key 命名与容量规划规范

为了便于运维排查、统计业务内存占比以及避免跨业务 Key 冲突，推荐统一遵循 **`业务域:实体:主键[:子属性]`** 命名规范：

- **长度精简**：高基数场景下 Key 名本身会占据大量内存，建议控制单 Key 长度 $\le 48$ 字节（例如用 `u:p:10086` 替代 `ecommerce:user:profile:detail:10086`）。
- **禁止特殊字符**：避免在 Key 中包含空格、换行符、引号或转义字符，防止脚本和 CLI 运维时解析异常。
- **按业务前缀做内存核算**：配合定期离线 RDB 分析，按前两段前缀聚合内存和 Key 数量，提前识别异常增长的业务模块。
