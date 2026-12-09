## 生产 `redis.conf` 核心基线模板

Redis 默认配置文件面向开发与本地测试，直接上线会面临内存无上限、连接数受限、同步删除阻塞主线程、安全暴露等严重隐患。以下是适用于 **Redis 6.2 / 7.x**、单实例内存 8GB~16GB 的生产基线配置模板（持久化、ACL 与 TLS 专项参数见对应章节）：

```conf
# === 网络与连接治理 ===
bind 10.0.12.15 127.0.0.1
port 6379
protected-mode yes
# 必须与 Linux 内核 net.core.somaxconn 对齐，防止高并发建连丢包
tcp-backlog 2048
# 开启 TCP Keepalive 及时清理半开僵尸连接（秒）
tcp-keepalive 60
# 释放超过 300 秒无交互的空闲客户端连接（需配合客户端连接池空闲检测）
timeout 300
# 最大并发连接数，受限于进程 LimitNOFILE（需预留 32 个给内部使用）
maxclients 10000

# === 内存上限与淘汰 ===
# 单实例建议不超过 10GB~16GB，且不超过宿主机物理内存的 60%~70%
maxmemory 12gb
maxmemory-policy volatile-lru
# 开启后台自动内存碎片整理（jemalloc），避免长期运行 RSS 虚高
activedefrag yes
active-defrag-ignore-bytes 200mb
active-defrag-threshold-lower 15
active-defrag-threshold-upper 100
active-defrag-cycle-min 1
active-defrag-cycle-max 25

# === 惰性释放（消除删 BigKey / 淘汰导致的毫秒级毛刺） ===
lazyfree-lazy-eviction yes
lazyfree-lazy-expire yes
lazyfree-lazy-server-del yes
replica-lazy-flush yes
lazyfree-lazy-user-del yes
lazyfree-lazy-user-flush yes

# === 客户端输出缓冲区保护 ===
# 普通客户端放宽限制避免误断连；Pub/Sub 与从库必须明确限流
client-output-buffer-limit normal 0 0 0
client-output-buffer-limit replica 512mb 256mb 60
client-output-buffer-limit pubsub 64mb 16mb 60

# === 后台任务频率与日志 ===
hz 10
dynamic-hz yes
loglevel notice
logfile "/var/log/redis/redis-6379.log"
dir "/data/redis/6379"
```

---

## Linux 内核关键参数调优（`/etc/sysctl.d/99-redis.conf`）

Redis 的极致低延迟高度依赖操作系统内核行为。如果宿主机保持 Linux 默认内核参数，极易在流量洪峰或 `BGSAVE` 期间出现建连超时、Fork 失败或数百毫秒延迟尖刺。

### 1. `vm.overcommit_memory = 1`：根治 Fork 失败

Linux 默认 `vm.overcommit_memory = 0`（启发式检查）：当 Redis 已使用 10GB 内存、宿主机总内存 16GB 时，执行 `BGSAVE` 或 `BGREWRITEAOF` 调用 `fork()`，内核会悲观估算“子进程可能需要再申请 10GB”，因剩余内存不足而直接拒绝，日志报错：

```text
Can't save in background: fork: Cannot allocate memory
```

实际上 Redis Fork 依赖操作系统的 **COW（写时复制）**，并不需要立即复制全部物理页。将其设为 `1` 允许内核放行虚拟内存申请，同时通过合理的 `maxmemory` 水位控制实际物理内存不触发 OOM。

### 2. `net.core.somaxconn` 与 `tcp-backlog` 对齐

Redis 启动日志若出现如下警告，说明全连接队列被内核截断：

```text
WARNING: The TCP backlog setting of 2048 cannot be enforced because /proc/sys/net/core/somaxconn is set to the lower value of 128.
```

高并发突发建连或主从切换瞬间重连时，过小的全连接队列（Accept Queue）会导致内核静默丢弃 `ACK`，触发客户端 1s/3s 指数级 TCP 重传超时。必须同时调大内核半连接队列 `tcp_max_syn_backlog` 与全连接队列 `somaxconn`。

### 3. 禁用 Swap 与网络内核基线配置

将热点内存页换出到磁盘 Swap 会让 Redis 延迟从微秒级瞬间退化为几十毫秒级，是生产环境的致命杀手。

```bash
cat <<'EOF' > /etc/sysctl.d/99-redis.conf
# 允许内存过量分配，防止 BGSAVE/AOF 重写时 fork() 失败
vm.overcommit_memory = 1
# 极大降低内核使用 Swap 的倾向（生产物理机更推荐直接 swapoff -a）
vm.swappiness = 0
# 全连接与半连接队列上限（需 >= redis.conf 的 tcp-backlog）
net.core.somaxconn = 4096
net.ipv4.tcp_max_syn_backlog = 4096
# 加速 TIME_WAIT 端口回收（仅适用于客户端短连接较多场景，切勿在 NAT 网关开启 tcp_tw_recycle）
net.ipv4.tcp_tw_reuse = 1
net.ipv4.tcp_fin_timeout = 15
# 调大网卡接收队列与 Socket 缓冲区上限，减少高吞吐丢包
net.core.netdev_max_backlog = 16384
net.core.rmem_max = 16777216
net.core.wmem_max = 16777216
EOF

# 立即生效并永久关闭宿主机 Swap
sysctl --system
swapoff -a
sed -i '/\sswap\s/s/^/#/' /etc/fstab
```

---

## 永久禁用透明大页（THP）消除 COW 延迟毛刺

Linux 透明大页（Transparent Huge Pages，THP）将常规 `4KB` 内存页自动合并为 `2MB` 大页。对 Redis 而言这是**灾难性的负面优化**：

1. **COW 内存放大 512 倍**：`BGSAVE` 期间，哪怕主进程只修改了一个 10 字节的 Key，内核也必须拷贝整个 `2MB` 大页而非 `4KB` 小页，导致物理内存暴涨并引发严重缺页延迟。
2. **后台内存整理阻塞**：内核 `khugepaged` 线程合并碎片内存时会持有内存锁，造成 Redis 偶发 10ms~100ms 级别的不可解释毛刺。

**必须通过内核启动参数 + systemd 服务双重确保重启后永久关闭**：

```bash
# 1. 临时立即关闭（验证当前状态：方括号落在 [never] 即生效）
echo never > /sys/kernel/mm/transparent_hugepage/enabled
echo never > /sys/kernel/mm/transparent_hugepage/defrag
cat /sys/kernel/mm/transparent_hugepage/enabled
# 预期输出：always madvise [never]

# 2. 写入 GRUB 内核启动参数实现永久关闭（以 RHEL/Rocky/CentOS 或 Ubuntu 为例）
# 在 /etc/default/grub 的 GRUB_CMDLINE_LINUX 追加 transparent_hugepage=never
grubby --update-kernel=ALL --args="transparent_hugepage=never"   # RHEL 8/9 家族
# Ubuntu/Debian 使用：sed -i 's/GRUB_CMDLINE_LINUX="/&transparent_hugepage=never /' /etc/default/grub && update-grub
```

---

## NUMA 亲和性、绑核与 Systemd 资源限制

在多路 CPU 服务器上，内存分属不同 NUMA Node。若未做 NUMA 治理，当单个 Node 内存耗尽时，即使另一 Node 仍有大量空闲内存，内核也可能触发本地回收（甚至触发 Swap）或频繁跨 QPI/UPI 总线访问远端内存，造成显著延迟抖动。

- **单机多实例部署**：推荐每个 Redis 实例绑定到单一 NUMA 节点的独立物理核心，避免不同实例争抢 L1/L2 Cache，同时**切勿把子进程 `BGSAVE` 和主线程绑在同一个物理核上**（应绑定到同一 NUMA Node 下的不同核或整组 NUMA 核，避免子进程占满 CPU 饿死主线程）。
- **大内存单实例部署**：使用 `numactl --interleave=all` 让内存页在所有 NUMA 节点间均匀交错分配，杜绝单 Node 内存耗尽触发异常回收。

```ini
# /etc/systemd/system/redis-6379.service 关键片段
[Service]
User=redis
Group=redis
# 使用 numactl 交错分配内存（或单机多实例时用 --cpunodebind=0 --membind=0）
ExecStart=/usr/bin/numactl --interleave=all /usr/local/bin/redis-server /etc/redis/6379.conf --supervised systemd
ExecStop=/usr/local/bin/redis-cli -p 6379 shutdown
Type=notify
# 文件描述符上限必须大于 maxclients + 32，否则 Redis 启动自动降级 maxclients
LimitNOFILE=65535
LimitNPROC=65535
# 禁止内存耗尽时被系统直接优先杀掉（视宿主机混布情况谨慎调整）
OOMScoreAdjust=-500
# 注意：主库若关闭持久化，严禁配置 Restart=always，避免空库重启清空从库！
Restart=on-failure
RestartSec=5s
```

---

## Redis 6/7 `io-threads` 多线程网络模型与开启阈值

Redis 6.0 引入了多线程 I/O 模型，但必须明确其核心边界：**命令执行（内存读写、数据结构操作、Lua 脚本）依然是严格单线程**，多线程仅负责分担 **Socket 读取（`read`）、RESP 协议解析** 与 **响应结果写回（`write`）** 的网络编解码开销。

```conf
# 开启多线程网络读写（包含主线程在内共 4 个 I/O 线程）
io-threads 4
# Redis 6/7 默认仅加速写回（write）；若读入解析也存在瓶颈才开启读多线程
io-threads-do-reads yes
```

### 何时开启 vs 盲目开启的副作用

| 评估维度 | 建议开启 `io-threads` | **切勿开启（保持默认关闭）** |
| :--- | :--- | :--- |
| **物理 CPU 核数** | 宿主机/容器独占 `>= 4` 物理核 | `<= 2` 核容器或高超卖虚机 |
| **瓶颈定位特征** | `INFO commandstats` 单命令极快，但 QPS > 8万~10万或平均 Value > 4KB 时 `sys` CPU 飙高、单核跑满 | 瓶颈在慢命令（`HGETALL`/Lua）、Fork 或持久化磁盘 I/O |
| **线程数建议** | 4 核设 `2~3`，8 核设 `4~6`，**绝不超过 8**（超过 8 后同步自旋开销抵消收益） | 直接设为 CPU 总核数（如 16/32） |

**盲目开启的三大副作用**：
1. **低负载延迟反升**：主线程每次分派任务给 I/O 线程后需忙等（busy-loop）同步，小包、低 QPS 场景下线程切换与缓存行同步反而使 P99 延迟恶化。
2. **CPU 空转与宿主机争抢**：在 Kubernetes CPU Limit 场景下，I/O 线程自旋会迅速耗尽 CFS 配额导致严重 `cpu_throttled`，拖垮整体吞吐。
3. **无助于解决慢查询**：多线程不会加速 `SMEMBERS`、`ZRANGE` 或复杂 Lua 的执行，反而容易掩盖真实的 BigKey/慢查询问题。

### 生产上线前内核与实例核查清单

- [ ] `cat /proc/sys/vm/overcommit_memory` 输出为 `1`，`somaxconn >= tcp-backlog`。
- [ ] `cat /sys/kernel/mm/transparent_hugepage/enabled` 与 `defrag` 均为 `[never]`。
- [ ] `free -m` 确认 Swap 为 `0` 或 `vm.swappiness = 0`，且 `redis-server` 进程的 `/proc/<pid>/limits` 中 `Max open files >= 65535`。
- [ ] 所有 `lazyfree-*` 参数已开启，单实例 `maxmemory` 未超过宿主机物理内存的 70%。
