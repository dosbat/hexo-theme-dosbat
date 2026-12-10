![Nginx Master/Worker 与 epoll 零拷贝架构](/manual-assets/diagrams/nginx-architecture.svg)

Nginx 能在单机轻松承载十万级并发连接（C100K），并非依靠多线程堆砌，而是建立在 **Master/Worker 多进程分工 + 单线程非阻塞 `epoll` 事件循环 + 内核零拷贝** 三大基石之上。理解底层进程模型与信号机制，是做高并发容量规划与零中断运维的前提。

---

## 一、Master 与 Worker 进程分工模型

Nginx 启动后在操作系统中表现为“1 个特权 Master 进程 + N 个非特权 Worker 进程”（开启缓存时会额外派生 `cache manager` 与 `cache loader` 进程）：

| 进程角色 | 运行权限 | 核心职责 | 是否处理业务请求 |
| :--- | :--- | :--- | :--- |
| **Master** | `root`（绑定 80/443 等特权端口） | 解析/校验配置、绑定监听 Socket、派生与监控 Worker、接收 `HUP`/`USR1`/`USR2` 信号执行平滑重载与热升级 | **否**（绝不阻塞在网络 I/O） |
| **Worker** | 普通用户（如 `nginx` / `www-data`） | 继承监听 Socket，独立运行 `epoll` 事件循环处理所有客户端与上游 I/O、TLS 握手、代理与缓存读写 | **是**（1 核绑 1 Worker） |
| **Cache Manager** | 同 Worker | 周期巡检 `proxy_cache` 目录，按 LRU 与 `max_size` 淘汰冷缓存文件 | 否 |
| **Cache Loader** | 同 Worker | 启动后一次性扫描磁盘缓存并重建共享内存元数据索引，完成后自动退出 | 否 |

```nginx
user  nginx;
worker_processes  auto;           # 自动匹配物理/容器可用 CPU 核数
worker_cpu_affinity  auto;        # 自动将每个 Worker 绑定到独立 CPU 核，减少 L1/L2 Cache 抖动
worker_rlimit_nofile  1048576;    # 提升单个 Worker 可打开的 FD 上限，必须与 systemd LimitNOFILE 对齐
worker_shutdown_timeout  30s;     # reload 时老 Worker 优雅排空长连接的最大等待时间，防止老进程常驻泄漏
```

> **生产踩坑**：在 Docker/K8s 容器环境中，如果宿主机是 64 核而容器仅分配了 `limits.cpu: 2`，Nginx 1.24 及更早版本在某些 cgroup v2 环境下 `worker_processes auto` 仍可能读到宿主机 64 核，导致创建 64 个 Worker 激烈争抢 2 核 CPU。容器内建议显式写死 `worker_processes 2;`（或升级至支持 cgroup CPU 配额感知的 1.25+ 版本并实测验证）。

---

## 二、epoll 事件驱动与惊群效应治理

传统 Apache prefork/worker 模式为每个连接分配进程或线程，上万并发下仅线程栈与内核上下文切换就能拖垮 CPU。Nginx 每个 Worker 内部只有一条主线程，借助 Linux `epoll`（边缘触发 `EPOLLET`）将成千上万个非阻塞 Socket 托管给内核，仅在 Socket 真正可读/可写时才返回就绪队列。

### 惊群效应（Thundering Herd）演进对比

当多个 Worker 共享同一个监听 Socket（如 `:443`），新 TCP 连接到达时内核若同时唤醒所有 Worker，只有 1 个能 `accept()` 成功，其余全部空转返回 `EAGAIN`。Nginx 对此经历了三代演进：

| 机制 | 配置方式 | 原理与内核要求 | 生产建议 |
| :--- | :--- | :--- | :--- |
| **`accept_mutex`** | `events { accept_mutex off; }` | 早期通过共享内存互斥锁让同一时刻仅一个 Worker 监听，高并发下锁争抢严重 | Nginx 1.11.3+ 默认关闭，**现代内核勿开启** |
| **`EPOLLEXCLUSIVE`** | Nginx 1.11.3+ 自动启用 | Linux 4.5+ 内核级单次唤醒标志，避免多 Worker 同时唤醒，但仍共享单个 accept 队列 | 默认保底方案，无须额外配置 |
| **`SO_REUSEPORT`** | `listen 443 ssl reuseport;` | Linux 3.9+ 为每个 Worker 创建独立监听 Socket，由内核按四元组 Hash 直接分流，彻底消除 accept 队列锁争抢 | **高并发大流量首选**（性能提升 15%~30%） |

```nginx
events {
    use epoll;
    worker_connections 65535;
    multi_accept on;         # 单次 epoll 事件尽可能 accept 队列中全部就绪新连接
    accept_mutex off;        # 现代 Linux 4.5+ 保持关闭
}

http {
    server {
        # 注意：reuseport 在同一 IP:Port 上只能声明一次（通常写在 default_server）
        listen 443 ssl reuseport;
        listen [::]:443 ssl reuseport;
        server_name _;
    }
}
```

---

## 三、并发连接数与内存容量精确核算

生产常见误区是认为 `worker_connections 10240` 就能支撑 1 万反向代理并发。实际上，**反向代理场景下，1 个客户端请求会占用 2 个连接（1 个客户端 Socket + 1 个上游后端 Socket）**，HTTP/2 多路复用则共享同一条 TCP 连接但消耗额外流内存：

- **静态文件服务器最大并发**：`worker_processes × worker_connections`
- **反向代理最大并发（保守估算）**：`worker_processes × worker_connections ÷ 2`
- **文件描述符约束**：单 Worker 的 `worker_rlimit_nofile` 必须大于 `worker_connections`（建议 `≥ 1.5 × worker_connections`），因为静态文件、缓存文件、日志文件、Unix Socket 同样消耗 FD。
- **单连接内存开销**：一条空闲 Keepalive TCP 连接在 Nginx 侧仅占约 **2.5KB~4KB** 内存；10 万条长连接仅需约 300MB~400MB，真正吃内存的是 TLS Session 缓冲区（每条活跃 HTTPS 连接约 30KB~50KB）和 `proxy_buffer`。

---

## 四、零拷贝 `sendfile` 与 TCP 传输协同

传统静态文件发送经历 4 次上下文切换与 4 次数据拷贝：`磁盘 → 内核 Page Cache → 用户态 Nginx Buffer → 内核 Socket Buffer → 网卡`。开启 `sendfile on;` 后，内核直接通过 DMA 将 Page Cache 数据送入网卡驱动（支持 Scatter-Gather DMA 时 CPU 拷贝为 0），大幅降低 CPU sys 占比。

生产中 `sendfile`、`tcp_nopush` 与 `tcp_nodelay` 必须**同时开启**以兼顾吞吐与低延迟：

```nginx
http {
    sendfile        on;       # 启用内核零拷贝发送静态文件
    sendfile_max_chunk 512k;  # 单次 sendfile 最大字节数，防止超大文件下载独占 Worker 阻塞其他小请求
    tcp_nopush      on;       # 仅在 sendfile on 时生效：启用 TCP_CORK，凑齐整 MSS 数据包再发，减少小包碎片
    tcp_nodelay     on;       # 长连接 Keepalive 或动态流式响应时立即发送最后一包，避免与延迟确认叠加触发 40ms 卡顿
}
```

> **为何 `tcp_nopush` 和 `tcp_nodelay` 不冲突？** 在 Linux 2.5.9+ 内核中，二者协同工作：发送文件主体时 `TCP_CORK` 攒满整包发以提升带宽利用率；发到最后一个不足 MSS 的分片或切换到 Keepalive/动态响应时，内核自动解除 CORK 并通过 `TCP_NODELAY` 立即送出，既省包头开销又无 40ms 延迟。

---

## 五、平滑重载（Reload）与零停机二进制热升级

### 1. 信号速查与日常重载

| 信号 | 命令 / 触发方式 | 底层行为 |
| :--- | :--- | :--- |
| `HUP` | `nginx -s reload` | Master 校验新配置 → Fork 新 Worker 接管新连接 → 向旧 Worker 发 `QUIT` 优雅排空存量请求后退出 |
| `USR1` | `nginx -s reopen` | 通知所有 Worker 重新打开 `access_log`/`error_log` 文件描述符（`logrotate` 日志切割必备） |
| `QUIT` | `nginx -s quit` | 优雅停机：不再接收新连接，处理完当前请求后退出 |
| `TERM` / `INT` | `nginx -s stop` | 快速停机：立即断开连接并退出（线上慎用） |
| `USR2` / `WINCH` | 手工 `kill -USR2 <master_pid>` | 二进制版本原地热升级，全程客户端零断连 |

### 2. 生产级原地热升级标准 SOP（Zero-Downtime Upgrade）

```bash
# 1. 备份旧二进制，替换为新编译/安装的 nginx 二进制文件，并校验配置兼容性
cp /usr/sbin/nginx /usr/sbin/nginx.old
nginx -t

# 2. 向旧 Master 发送 USR2：旧 Master 将 pid 重命名为 nginx.pid.oldbin，并拉起新 Master + 新 Worker
OLD_PID=$(cat /run/nginx.pid)
kill -USR2 "$OLD_PID"
sleep 2
ps -ef | grep '[n]ginx:'   # 此时可见新旧两套 Master 与 Worker 并存

# 3. 向旧 Master 发送 WINCH：平滑关闭旧 Worker，所有新流量由新 Worker 承接（旧 Master 仍保留便于秒级回滚）
kill -WINCH "$OLD_PID"

# 4. 观察新版本指标（5xx、延迟、内存）5~10 分钟无异常后，优雅退出旧 Master
kill -QUIT "$OLD_PID"

# 若发现新版本异常需要回滚：向旧 Master 发 HUP 拉回旧 Worker，再向新 Master 发 QUIT 即可
# kill -HUP "$OLD_PID" && kill -QUIT "$(cat /run/nginx.pid)"
```

### 3. 日常状态核验命令

```bash
# 查看 Worker 数量、CPU 绑核与进程运行状态
ps -eo pid,ppid,psr,pcpu,pmem,cmd | grep '[n]ginx:'

# 校验生效中的完整配置并检查每个 Worker 的实际打开文件描述符上限
nginx -T 2>/dev/null | head -n 40
for pid in $(pgrep -f 'nginx: worker'); do
    echo "Worker $pid:" $(grep 'Max open files' /proc/$pid/limits) "used=$(ls /proc/$pid/fd | wc -l)"
done
```
