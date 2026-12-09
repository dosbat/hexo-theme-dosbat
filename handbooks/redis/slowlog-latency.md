## 慢查询日志（SLOWLOG）配置与常见误区

Redis 核心命令执行采用单线程事件循环模型，任何一条耗时 20ms 的慢命令都会把排在其后的所有请求全部拖慢 20ms，导致业务 P99 延迟陡增。`SLOWLOG` 是定位命令级瓶颈的第一现场工具。

### 生产推荐动态/静态配置

```conf
# 超过 5000 微秒（5ms）即记录进慢查询日志（默认 10000us=10ms，高并发核心库建议收紧至 2000~5000us）
# 设为 0 表示记录全部命令（仅短时调试用），设为 -1 表示关闭
slowlog-log-slower-than 5000

# 内存中保留的慢查询最大条数（FIFO 环形队列，默认 128 极易被冲刷丢失，生产建议 1000~2048）
slowlog-max-len 1024
```

也可以在线热修改（记得执行 `CONFIG REWRITE` 落盘）：

```bash
redis-cli CONFIG SET slowlog-log-slower-than 5000
redis-cli CONFIG SET slowlog-max-len 1024
redis-cli CONFIG REWRITE

# 读取最近 20 条慢查询与总计数
redis-cli SLOWLOG GET 20
redis-cli SLOWLOG LEN
```

### `SLOWLOG GET` 输出字段精准解读

```text
1) 1) (integer) 4821                # 唯一递增日志 ID
   2) (integer) 1733754120          # 命令执行的 Unix 时间戳（秒）
   3) (integer) 18420               # 纯命令执行耗时（微秒！此处为 18.42ms）
   4) 1) "HGETALL"                  # 命令名及参数（超长参数会被截断）
      2) "cart:items:992018"
   5) "10.0.2.35:51422"             # 来源客户端 IP:Port（快速定位罪魁应用节点）
   6) "order-svc-pod-3"             # 客户端名称（需业务在连接池配置 CLIENT SETNAME）
```

> **核心认知误区（面试与排障高频坑）**：`SLOWLOG` 统计的耗时**仅仅包含命令在 Redis 内存中执行的纯 CPU 时间**，**不包含**网络 RTT 传输时间、TCP 缓冲区读写耗时，也**不包含**该命令在队列中等待前序慢命令的排队时间！因此经常出现“业务端超时 500ms，但 `SLOWLOG` 里什么都没记”的情况，此时必须结合延迟监控排查阻塞源。

---

## 高危慢命令黑名单与生产安全替代方案

在 Redis 单线程模型下，所有 $O(N)$ 且 $N$ 不可控的命令都应列入生产禁令清单（建议在 `redis.conf` 中使用 `rename-command` 或 Redis 6+ ACL 直接禁用高危命令）：

| 高危命令 | 风险与复杂度 | 生产安全替代方案 |
| :--- | :--- | :--- |
| `KEYS *` / `KEYS prefix:*` | 全库遍历 $O(N)$，百万 Key 卡死秒级 | 改用游标分批迭代 `SCAN cursor MATCH prefix:* COUNT 100` |
| `FLUSHALL` / `FLUSHDB` | 同步清空整库并释放海量内存 | 必须清空时加异步参数 `FLUSHALL ASYNC`（生产 ACL 禁止应用账号调用） |
| `HGETALL` / `SMEMBERS` / `LRANGE 0 -1` | 遇到大集合一次返回数万元素，占满 CPU 与网卡 | 改用 `HSCAN` / `SSCAN`、分页 `LRANGE key 0 99` 或按需 `HMGET` |
| `DEL bigkey` | 同步回收数万子元素阻塞主线程 | 改用异步 `UNLINK bigkey`（后台 BIO 线程释放） |
| `SINTER` / `SUNION` / `SDIFF` | 多大集合聚合复杂度 $O(N \times M)$ | 拉取到应用层计算，或使用 `SINTERSTORE` 在专用只读从库离线计算 |
| `MONITOR` | 全量复制每条命令输出，性能腰斩且吃爆输出缓冲区 | 禁止主库长时间开启；排障改用 `tcpdump` 旁路抓包分析 |

```conf
# Redis 6.0+ 推荐通过 ACL 限制业务账号执行危险命令（比 rename-command 更灵活）
user app_rw on >AppStrongPass! ~* &* +@all -@dangerous -keys -flushdb -flushall -debug -config
```

---

## 延迟尖刺诊断三板斧：`--latency`、`--intrinsic-latency` 与 `LATENCY DOCTOR`

当 `SLOWLOG` 干净但业务侧持续报超时毛刺（Latency Spike），按以下三步系统性定位根因：

### 第一斧：探测 Redis 端到端响应基线与抖动

```bash
# 持续每秒发送 PING 观测 min/avg/max 延迟（毫秒）
redis-cli -h 10.0.0.11 -p 6379 --latency

# 每 15 秒输出一个时间窗口的统计，适合长时间值守捕捉偶发尖刺
redis-cli -h 10.0.0.11 -p 6379 --latency-history -i 15
```

### 第二斧：测试宿主机系统级固有延迟（排除硬件/虚拟化/内核抖动）

```bash
# 必须在 Redis 宿主机本机运行，压测 60 秒内核调度与硬件固有延迟
redis-cli --intrinsic-latency 60
# 若输出 Max latency so far 超过数毫秒，说明宿主机存在 CPU 抢占、超卖或中断风暴，非 Redis 本身问题
```

### 第三斧：开启内置延迟事件追踪器与智能诊断

```bash
# 开启延迟事件采样阈值（例如超过 10ms 的内部阻塞事件均记录）
redis-cli CONFIG SET latency-monitor-threshold 10

# 查看各类内部事件的最新尖刺（如 fork、aof-fsync-always、command、expire-cycle）
redis-cli LATENCY LATEST
redis-cli LATENCY HISTORY fork

# 一键输出官方根因分析与调优建议报告
redis-cli LATENCY DOCTOR
```

---

## 四大经典系统级毛刺根因与根治清单

1. **透明大页（THP, Transparent Huge Pages）引发 Fork 暴涨**：Linux 默认开启 THP 会把页表粒度从 4KB 放大到 2MB。一旦 `BGSAVE` 期间触发 COW 写时复制，哪怕只改 1 个字节也要复制整块 2MB 内存页，造成数百毫秒级延迟毛刺与内存暴涨。
   ```bash
   # 立即关闭 THP 并写入 /etc/rc.local 或 systemd 启动项持久化
   echo never > /sys/kernel/mm/transparent_hugepage/enabled
   echo never > /sys/kernel/mm/transparent_hugepage/defrag
   ```
2. **Fork 阻塞主线程**：查看 `INFO stats` 中的 `latest_fork_usec`。若单次 Fork 超过 50~100ms，说明单实例内存过大或运行在半虚拟化宿主机，应拆分分片将单实例控制在 10GB 以内，并将持久化迁移至从库。
3. **操作系统触发 Swap**：一旦 Redis 热数据被换出到磁盘，读取延迟会从 0.2ms 飙升至几十毫秒。立即检查 `/proc/<redis_pid>/smaps` 中的 `Swap:` 总和，并调低内核 `vm.swappiness=1`（或云主机直接关闭 Swap）。
4. **AOF `fsync` 磁盘 I/O 竞争**：当后台 `BGSAVE` 或 `BGREWRITEAOF` 持续大吞吐写盘时，主线程每秒调用的 `fsync` 可能被磁盘队列卡住超过 2 秒，触发主线程 `write()` 阻塞。生产应配置 `no-appendfsync-on-rewrite yes`，并将持久化目录挂载至独立高性能 NVMe SSD。
