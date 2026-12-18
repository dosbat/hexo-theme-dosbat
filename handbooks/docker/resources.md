<!-- 中文整理版 · 参考 Docker 官方文档 · Dosbat 改写，保留来源与许可 -->
## 为什么必须为每个生产容器设置资源边界

默认情况下，Docker 对单个容器**不施加任何 CPU、内存或进程数限制**。容器内进程理论上可以吃光整台宿主机的全部物理内存、占满全部 CPU 核心，或者通过一个失控递归脚本瞬间耗尽宿主机内核进程表（Fork Bomb）。在共享宿主机上，一个次要日志采集容器发生内存泄漏，完全可能触发宿主机级 OOM Killer 把核心数据库甚至 `sshd`/`dockerd` 杀掉，引发整机失联（即“吵闹邻居效应 / Noisy Neighbor”）。

现代 Linux（Ubuntu 22.04+、Debian 12+、RHEL 9+）统一采用 **Cgroups v2** 层级树对容器资源进行内核级记账与硬限流。生产环境必须把**内存、CPU、PID 数量与必要时的磁盘 I/O 限额**作为所有容器上线的强制基线。

## 内存限制：Hard Limit、Soft Limit 与 Swap 陷阱

内存是容器最不可压缩的稀缺资源——CPU 满了只是响应变慢，内存满了则会立刻触发内核 OOM Killer 强杀进程（`ExitCode 137`）。

| 参数 | Cgroups v2 映射文件 | 工程含义与生产建议 |
| --- | --- | --- |
| `--memory` / `-m` | `memory.max` | **硬上限**。超出后内核尝试回收页缓存，仍不足则触发容器内 OOM Killer |
| `--memory-reservation` | `memory.low` | **软保留/软上限**。宿主机空闲时允许突破，宿主机内存紧张时内核优先将该容器回收到此值附近（必须小于 `--memory`） |
| `--memory-swap` | `memory.swap.max` | **物理内存 + Swap 的总和上限**！不是单独的 Swap 大小 |
| `--oom-kill-disable` | 仅限 cgroups v1 | **生产严禁使用**。禁用 OOM Killer 会导致超限容器永久卡死（D 状态）甚至拖死整个宿主机 |

### 必须牢记的 `--memory-swap` 计算规则

新手极易误解 `--memory-swap` 的含义：

- 设置 `-m 1g` 但**不设置** `--memory-swap`：Docker 默认赋予容器 `1g 物理内存 + 1g Swap`（总计 `2g`）。一旦触发频繁 Swap 抖动，应用延迟会从 5ms 暴涨至 5000ms，拖垮上游线程池。
- 设置 **`-m 1g --memory-swap 1g`**：总和等于物理内存，即**彻底禁用该容器的 Swap（推荐生产数据库与低延迟 API 使用）**，确保内存失控时快速 OOM 重启而非雪崩式假死。
- 设置 `-m 1g --memory-swap -1`：允许使用宿主机全部可用 Swap（高危，容易引发宿主机磁盘 I/O 暴涨）。

## CPU、PID 数量与磁盘 I/O 限额

```bash
docker run -d \
  --name worker-node \
  --memory=1g \
  --memory-reservation=768m \
  --memory-swap=1g \
  --cpus=1.5 \
  --cpu-shares=512 \
  --pids-limit=256 \
  --device-write-bps=/dev/sda:50mb \
  registry.example.com/shop/worker:2.4.1
```

各项限额的内核行为与适用场景：

1. **CPU 硬限额（`--cpus=1.5`）**：基于 Linux CFS（Completely Fair Scheduler）时间片配额实现，底层将 `cpu.max` 设为 `150000 100000`（每 100ms 周期最多消耗 150ms CPU 时间）。无论宿主机多空闲，容器都不可突破该硬上限，适合稳定容量规划。
2. **CPU 相对权重（`--cpu-shares` / `cpu.weight`）**：默认 1024。**仅在宿主机 CPU 发生争抢时生效**；宿主机空闲时低权重容器依然可以跑满全部空闲核心，适合对突发流量友好的弹性服务。
3. **绑核（`--cpuset-cpus="0-3"`）**：把对缓存局部性或 NUMA 敏感的高吞吐网关/Redis 固定到指定物理核，减少跨核上下文切换。
4. **防 Fork 炸弹（`--pids-limit=256`）**：直接限制容器可创建的进程与线程总数（Linux 中每个线程也占用一个 PID）。如果某段有 Bug 的代码在死循环里疯狂起线程，容器会在触及 256 上限时直接抛出 `fork: retry: Resource temporarily unavailable`，从而保护宿主机安然无恙。注意 Java/Go 多线程服务需结合压测峰值留足余量（例如 `512` 或 `1024`）。
5. **磁盘 I/O 限速（`--device-write-bps` / `--device-read-iops`）**：写入 cgroups v2 的 `io.max` 限制块设备吞吐（如限制备份容器不打满宿主机磁盘队列）。需注意该限流对 **Direct I/O** 最精准，对普通 Buffered I/O 的异步回写（Writeback）控制精度在较新内核 + Cgroups v2 下才完善。

## 关键隐形杀手：语言运行时对容器限额的“错觉”

即使正确配置了 `--memory` 和 `--cpus`，如果容器内的应用运行时仍然去读取 `/proc/meminfo` 和 `/proc/cpuinfo`（它们默认显示的是**宿主机物理机总核数与总内存**），就会引发两类极其隐蔽的生产事故：

### 1. JVM 内存超配触发 OOMKilled

Java 11+ 已默认开启容器感知（`UseContainerSupport`），但默认最大堆占比仅 25%（小内存容器浪费严重），而人工硬编码 `-Xmx1g` 给一个 `-m 1g` 的容器又必然因为缺少 Metaspace、线程栈、DirectByteBuffer 与 CodeCache 空间而被内核秒杀！

**生产黄金配比**：永远使用百分比参数并预留 20%～25% 给堆外内存与操作系统缓冲区：

```bash
java \
  -XX:InitialRAMPercentage=50.0 \
  -XX:MaxRAMPercentage=75.0 \
  -XX:+ExitOnOutOfMemoryError \
  -XX:+HeapDumpOnOutOfMemoryError \
  -XX:HeapDumpPath=/tmp/heapdump.hprof \
  -jar /app/service.jar
```

### 2. Go 程序的 `GOMAXPROCS` 限流风暴与 `GOMEMLIMIT`

假设你的宿主机是 64 核物理机，但你只给 Go 容器分配了 `--cpus=2`。Go 运行时默认按宿主机核心数将 **`GOMAXPROCS` 设为 64**，一口气启动几十个 OS 线程并发抢占 CPU——结果在每个 100ms CFS 周期的前 3ms 内就把 200ms 配额全部烧光，接下来整整 97ms 整个进程被内核彻底挂起（CFS CPU Throttling），导致接口 P99 延迟莫名飙升到百毫秒级！

**生产必配两项**：

- 引入 Uber `go.uber.org/automaxprocs` 或在启动环境变量中显式设置 **`GOMAXPROCS=2`**（与 `--cpus` 向上取整一致）。
- Go 1.19+ 强烈推荐配置软内存上限 **`GOMEMLIMIT`**（设为容器 `--memory` 的 80%～85%，例如 `1g` 容器设 `GOMEMLIMIT=850MiB`），让 GC 在逼近硬上限前主动积极回收，大幅降低突发峰值导致的 `OOMKilled`。

### 3. Node.js V8 堆上限对齐

V8 引擎同样可能按宿主机内存估算堆上限。在 1 GB 容器中启动 Node.js 服务时，应显式限制老生代空间：

```bash
NODE_OPTIONS="--max-old-space-size=768" node dist/server.js
```

## 线上诊断 SOP：定位 OOMKilled 与 CFS CPU 限流

当接口 P99 抖动但 `docker stats` 显示 CPU 平均利用率并不高，或者容器无故重启时，用以下脚本直接读取 Cgroups v2 底层真实计数：

```bash
# 1. 动态热更新运行中容器的资源限额（无需重启业务容器！）
docker update --memory=2g --memory-swap=2g --cpus=2.0 worker-node

# 2. 实时观察所有容器 CPU/内存/网络/PIDs（--no-stream 适合巡检脚本采集）
docker stats --no-stream --format \
  "table {{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}\t{{.MemPerc}}\t{{.PIDs}}"

# 3. 检查容器是否遭遇严重的 CFS CPU 限流（nr_throttled 与 throttled_usec 持续增长即确诊）
PID=$(docker inspect --format '{{.State.Pid}}' worker-node)
CG=$(awk -F: '{print $3}' "/proc/$PID/cgroup")
echo "=== CPU Throttling ==="
cat "/sys/fs/cgroup${CG}/cpu.stat"

echo "=== Memory Events (oom / oom_kill / high) ==="
cat "/sys/fs/cgroup${CG}/memory.events"
cat "/sys/fs/cgroup${CG}/memory.peak"
```

判断阈值参考：若 `cpu.stat` 中 `nr_throttled / nr_periods` 持续超过 5%～10%，说明容器在高频撞击 CFS 配额天花板，应优先排查语言运行时线程数（如 Go `GOMAXPROCS`）或适度放宽 `--cpus`；若 `memory.events` 中的 `oom_kill` 计数大于 0，说明容器已触碰 `memory.max`，需要结合应用内存 Profile 排查泄漏或扩容。
