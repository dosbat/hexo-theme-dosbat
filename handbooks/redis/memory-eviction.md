## 键过期淘汰机制：惰性删除 + 定期采样

Redis 不会为每个带 TTL 的 Key 创建独立定时器（千万级定时器会耗尽 CPU），而是组合采用两种策略平衡 CPU 占用与内存回收：

1. **惰性删除（Lazy Expiration）**：客户端读写某个 Key 时，Redis 先检查 `expires` 字典中该 Key 是否过期；若已过期则立即同步删除（或开启 `lazyfree-lazy-expire yes` 后异步释放）并返回空。优点是零额外 CPU，缺点是“冷过期 Key”无人访问时会长期滞留内存。
2. **定期采样删除（Active Expiration）**：Redis 默认每秒执行 `hz`（默认 10）次 `activeExpireCycle`，每次从设置了过期时间的 Key 集合中随机抽取 20 个样本，删除其中已过期的 Key；若本轮过期比例超过 **25%**，则继续循环采样，直到过期比例低于 25% 或单次耗时达到上限（默认 25ms，避免卡死主线程）。

> **注意**：在主从架构中，从库**不会**自主过期删除 Key，而是等待主库删除后同步发送 `DEL` 命令，以此保证主从数据严格一致。Redis 3.2+ 对已过期但尚未收到主库 `DEL` 的读请求会由从库逻辑返回 `nil`。

---

## 内存上限与 8 种 `maxmemory-policy` 选型指南

生产环境**必须显式配置 `maxmemory`**（禁止不设上限导致吃光宿主机内存被 OOM Killer 强杀）。当已用内存达到 `maxmemory` 时，新写入请求会触发淘汰策略：

| 策略名称 | 淘汰范围 | 算法原理 | 适用场景与生产建议 |
| :--- | :--- | :--- | :--- |
| `noeviction`（默认） | 不淘汰 | 直接拒绝所有增加内存的写命令，返回 OOM 错误 | **持久化/分布式锁/队列类严禁丢数据实例** |
| `allkeys-lru` | 全量 Key | 近似 LRU（随机采样 `maxmemory-samples` 个，淘汰最久未用） | **最通用的纯缓存默认首选**（幂律访问明显） |
| `allkeys-lfu` | 全量 Key | 近似 LFU（按访问频率与时间衰减综合淘汰最冷 Key） | **热点分布稳定、防范偶发全表扫描污染缓存** |
| `volatile-lru` | 仅设 TTL 的 Key | 在带过期时间的 Key 中按近似 LRU 淘汰 | 同一实例混用永久配置 Key 与临时缓存 Key |
| `volatile-lfu` | 仅设 TTL 的 Key | 在带过期时间的 Key 中按近似 LFU 淘汰 | 同上，且需保留高频热点 Key |
| `volatile-ttl` | 仅设 TTL 的 Key | 优先淘汰剩余存活时间（TTL）最短的 Key | 业务按时间先后自然失效的场景 |
| `allkeys-random` | 全量 Key | 随机淘汰 | 所有 Key 访问概率近乎均匀的极少数场景 |
| `volatile-random` | 仅设 TTL 的 Key | 在带过期时间的 Key 中随机淘汰 | 极少使用 |

```conf
# 生产推荐内存与异步释放配置（以 16GB 宿主机单实例为例）
maxmemory 10gb
maxmemory-policy allkeys-lfu
maxmemory-samples 10

# Redis 4.0+ 强烈建议开启异步释放（Lazy Free），避免淘汰或过期大 Key 阻塞主线程
lazyfree-lazy-eviction yes
lazyfree-lazy-expire yes
lazyfree-lazy-server-del yes
replica-lazy-flush yes
```

---

## 内存碎片率诊断与 `activedefrag` 自动整理

通过 `INFO memory` 中的 `mem_fragmentation_ratio = used_memory_rss / used_memory` 可判断 jemalloc 内存碎片健康度：

- **`1.0 ~ 1.5`**：健康区间（jemalloc 预分配页造成的正常开销）。
- **`> 1.5` 且 `used_memory_rss - used_memory` 较大**：存在明显内存碎片（常见于频繁增删大小不一的 Key 或大量过期集中释放）。
- **`< 1.0`**：**严重危险信号！** 说明操作系统已经开始使用磁盘 Swap，延迟将暴增数个数量级，必须立刻扩容内存并排查 Swap。

```conf
# Redis 4.0+ 生产按需开启在线碎片整理（注意会占用额外 CPU，建议监控 CPU 水位）
activedefrag yes
active-defrag-ignore-bytes 200mb
active-defrag-threshold-lower 20
active-defrag-threshold-upper 100
active-defrag-cycle-min 1
active-defrag-cycle-max 25
```

---

## BigKey 发现与无阻塞分批清理

**BigKey 定义标准（生产经验红线）**：
- `String` 类型单值体积 **> 10KB**（严控 > 1MB）；
- `Hash` / `List` / `Set` / `ZSet` 集合元素个数 **> 5,000** 或总内存 **> 10MB**。

**核心危害**：单次读取占满千兆网卡带宽造成全实例超时、同步 `DEL` 阻塞主线程数百毫秒、Cluster 模式下导致单分片内存与流量严重倾斜、触发全量同步或持久化 COW 内存飙升。

### 发现手段

```bash
# 1. 官方采样扫描（生产务必加 -i 0.1 限速，每次扫描休眠 100ms，最好在从库执行）
redis-cli -h 10.0.0.12 -p 6379 --bigkeys -i 0.1

# 2. 离线分析从库 RDB 文件（零线上影响，精确列出 Top N 大 Key，推荐 rdr / rdbtools）
rdb -c memory /data/backup/dump.rdb --bytes 102400 -f bigkeys_report.csv

# 3. 精准核算单个嫌疑 Key 的实际内存（SAMPLES 0 表示遍历全部元素，谨慎对超大 Key 使用）
redis-cli MEMORY USAGE order:detail:20261209 SAMPLES 100
```

### 生产无阻塞清理方案

切勿直接对百万级元素的 Hash/ZSet 执行 `DEL`！优先使用 `UNLINK`（后台 BIO 线程异步回收）或在极超大 Key（数百万成员、几百 MB）时先分批渐进式删成员，再删顶层 Key：

```bash
# 方式一：常规大 Key 直接异步删除（Redis 4.0+）
redis-cli UNLINK big:hash:key

# 方式二：超大规模 Hash 分批渐进式清理脚本（避免后台线程释放瞬间抖动）
cursor=0
while true; do
  res=$(redis-cli HSCAN big:hash:key "$cursor" COUNT 500)
  cursor=$(echo "$res" | head -n 1)
  fields=$(echo "$res" | tail -n +2 | awk 'NR%2==1')
  if [ -n "$fields" ]; then
    echo "$fields" | xargs -r redis-cli HDEL big:hash:key >/dev/null
  fi
  [ "$cursor" = "0" ] && break
  sleep 0.05
done
redis-cli UNLINK big:hash:key
```

---

## HotKey 定位与多级打散架构

当单个 Key 承担数万甚至数十万 QPS（如明星官宣、秒杀商品详情），即使它是小 Key 也会瞬间打满单个 Redis 节点的 CPU 与网卡，且在 Cluster 架构下无法靠水平加节点分摊。

### 发现方法

```bash
# 1. Redis 4.0+ 内置热点扫描（前提：maxmemory-policy 必须为 allkeys-lfu 或 volatile-lfu）
redis-cli -h 10.0.0.11 -p 6379 --hotkeys -i 0.1

# 2. 短时抓包统计热 Key（不依赖 LFU 策略，对线上零侵入，采样 10 秒即可定位）
# 可使用开源工具 hotkeys / redis-faina / proxy 层（Codis/Twemproxy/云厂商 Proxy）实时统计
redis-cli monitor | head -n 10000 | awk '{print $4, $5}' | sort | uniq -c | sort -nr | head -n 20
```

> **警告**：高并发生产主库严禁长时间执行 `MONITOR`（会导致内存和 CPU 暴涨），抓包优先用 `tcpdump` 离线分析或仅在低流量窗口抓取极短样本。

### 生产级根治四板斧

1. **应用层二级本地缓存（最有效）**：在业务进程内引入 Caffeine / Guava / Ristretto 缓存热点 Key，设置极短 TTL（如 3~15 秒）加容量上限，直接拦截 95%+ 流量，保护后端 Redis。
2. **HotKey 分片复制打散（Key 拆槽）**：对只读热点 Key，写入时同步写 $N$ 份副本（如 `hotkey:sku:1001#0` ~ `hotkey:sku:1001#15`），读取时客户端随机拼接 `#0..#15` 后缀，将单槽流量均匀分散至 Cluster 的全部主节点。
3. **读写分离扩容从库**：将热点只读流量路由至多个只读从节点横向分摊。
4. **热点探测组件自动化**：在大规模电商/社交场景引入 JD HotKey 等探针框架，毫秒级识别全集群突发热 Key 并自动推送至应用本地内存。
