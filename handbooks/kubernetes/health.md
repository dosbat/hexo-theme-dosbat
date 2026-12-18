## 资源管理机制：Requests、Limits 与内核底层行为

在 Kubernetes 中，容器资源规格由 `requests`（调度保底值）与 `limits`（运行天花板）组成，但 **CPU 与 Memory 在底层 Linux cgroups 中的行为截然不同**：

- **CPU 属于可压缩资源（Compressible）**：`requests.cpu` 映射为 cgroups 的 `cpu.shares` / `cpu.weight`，仅在宿主机 CPU 争抢时按比例分配时间片；而 `limits.cpu` 映射为 **CFS Quota**（`cpu.cfs_quota_us` / `cpu.max`，默认周期 100ms）。一旦容器在 100ms 周期内用完配额，即便宿主机此时有大量空闲 CPU 核心，内核也会强行把该容器所有线程挂起直到下一个 100ms 周期，这就是生产中臭名昭著的 **CPU Throttling（CPU 节流）**——表现为服务整体 CPU 利用率不高，但接口 P99 延迟突然飙升数十至数百毫秒。
- **Memory 属于不可压缩资源（Incompressible）**：内核无法「限流」内存。当容器实际常驻内存（Working Set，含 Page Cache 中的匿名页）超过 `limits.memory` 时，Linux 内核会立即触发 **OOM Killer** 直接杀掉容器内主进程，Pod 状态记录为 **`OOMKilled`（退出码 `137` = 128 + SIGKILL 9）**。

### 三类 QoS 服务质量等级与 OOM 驱逐优先级

Kubernetes 会根据 Pod 内所有容器的 `requests` 与 `limits` 配置组合，自动计算其 **QoS（Quality of Service）等级**，并直接决定宿主机内存耗尽时内核 `oom_score_adj` 的击杀顺序：

| QoS 等级 | 判定条件 | 宿主机内存紧张时的命运 | 生产推荐适用对象 |
| --- | --- | --- | --- |
| **`Guaranteed`**（最高保障） | Pod 内**所有容器**均同时设置了 CPU 和 Memory 的 `requests` 与 `limits`，且二者**完全相等** | 最后才会被杀（`oom_score_adj = -997`），CPU 可申请独占核（Static CPU Manager） | 数据库、消息队列、核心支付/交易网关、对延迟极度敏感的服务 |
| **`Burstable`**（中等弹性） | 至少有一个容器设置了 CPU 或 Memory 的 `requests` 或 `limits`，但不满足 Guaranteed | 优先于 Guaranteed 被驱逐（`oom_score_adj` 按内存占比动态计算） | 绝大多数常规微服务（推荐设置合理 `requests`，Memory 设 `limits`，谨慎评估是否设置 `limits.cpu`） |
| **`BestEffort`**（最低优先级） | Pod 内所有容器均未设置任何 `requests` 与 `limits` | 资源紧张时**第一个被无情击杀**（`oom_score_adj = 1000`） | 严禁出现在生产集群，仅限临时一次性调试任务 |

> **现代生产 CPU Limits 最佳实践**：对于 Java/Go/Node.js 等多线程微服务，过度收紧 `limits.cpu`（例如设为 `200m` 或 `500m`）会导致多线程瞬间耗尽 100ms 配额而遭遇严重 CFS Throttling。越来越多的云原生团队在生产中采取 **「必设 `requests.cpu` + 必设 `requests.memory == limits.memory` + 放宽或省略 `limits.cpu`」** 的策略（同时依靠命名空间配额与节点监控防止单容器恶意霸占 CPU），并重点监控 Prometheus 指标 `container_cpu_cfs_throttled_periods_total / container_cpu_cfs_periods_total`，确保节流率低于 5%。

## Pod 生命周期、三类健康探针与优雅停机闭环

仅靠「容器进程 PID 1 还活着」远远不足以判断服务健康：JVM 可能陷入 Full GC 假死，Go 服务可能发生死锁，或者应用刚刚启动还在加载缓存尚未准备好接收流量。Kubernetes 提供了三类各司其职的探针，与优雅停机机制共同构成完整的零停机生命周期闭环。

![Kubernetes Pod 生命周期、三类探针与优雅停机](/manual-assets/diagrams/k8s-pod-lifecycle-probes.svg)

如上图所示，Pod 从创建到销毁的完整流转由三类探针和停机钩子精密编排：

### 1. StartupProbe（启动探针）：慢启动应用的保护伞

- **核心职责**：判定应用是否已完成初始化启动。
- **联动机制**：只要配置了 `startupProbe`，在它首次探测成功之前，**`readinessProbe` 和 `livenessProbe` 会被完全禁用**。
- **为什么必须用它**：对于冷启动需要 40–90 秒的传统 Java/Spring Boot 或大模型加载服务，过去工程师被迫把 `livenessProbe.initialDelaySeconds` 设得很大（如 120 秒），导致运行期死锁检测极度迟钝。使用 `startupProbe`（例如 `failureThreshold: 30` × `periodSeconds: 5` = 最长容忍 150 秒启动窗口）后，一旦启动完成（哪怕只用了 15 秒），立刻无缝切入高频的 Readiness 与 Liveness 检测。

### 2. ReadinessProbe（就绪探针）：流量接入的总开关

- **核心职责**：判定该容器当前是否具备处理业务请求的能力。
- **失败动作**：**不会重启容器**！kubelet 仅将 Pod 的 `Ready` 状态设为 `False`，EndpointSlice Controller 随即将其 IP 从 Service 后端剔除，不再向其转发新流量；恢复探测成功后自动重新接入。
- **典型用途**：应用预热（加载本地缓存、建立连接池）、主动下线摘流、过载保护（如线程池队列满时临时返回 503 卸压）。

### 3. LivenessProbe（存活探针）：死锁自愈的最后手段

- **核心职责**：判定进程是否已进入无法自我恢复的死锁或假死状态。
- **失败动作**：连续失败达到 `failureThreshold` 次后，kubelet 直接杀掉容器并按 `restartPolicy` 重启它。

### 生产血泪教训：LivenessProbe 的三大致命误区

1. **绝不在 Liveness 接口中检查外部依赖（数据库、Redis、下游微服务）！** 如果数据库短暂抖动 10 秒，你的 Liveness 接口跟着返回 500，Kubernetes 会把集群里所有健康的业务 Pod 全部集体重启，重启时的冷启动流量和重连风暴会直接把刚恢复的数据库彻底打死，酿成经典的**级联雪崩**。Liveness 应只检测本进程内部的轻量级活跃性（如事件循环未阻塞）；外部强依赖检查（若确实必要）最多只应谨慎评估是否放在 Readiness 中。
2. **慎用 `exec` 探针**：每次执行 `exec` 都要在容器内 `fork` 新进程（如运行 curl/bash/python），在大规模高密度节点上会显著抬高宿主机 CPU 负载，甚至在高负载时因进程创建超时误杀容器。优先选用 **`httpGet`**、**`grpc`**（原生支持 gRPC Health Checking Protocol）或 **`tcpSocket`**。
3. **探测超时与周期过短**：`timeoutSeconds` 默认只有 **1 秒**！一旦服务轻微 GC 抖动超过 1 秒就会判定失败。生产环境建议将 `timeoutSeconds` 设为 `3–5` 秒，`failureThreshold` 设为 `3`。

## 零停机优雅停机（Graceful Shutdown）全流程

即便配置了探针，很多团队在滚动发布时依然会在网关监控里看到零星的 `502 Bad Gateway` 或 `Connection Reset`。根源在于 **Kubernetes 中「向容器发 SIGTERM」与「从 Service/Ingress 摘除 Pod IP」是完全异步并发进行的**！

当 Pod 被标记为 `Terminating` 时：
- 一条路径：kubelet 立刻向容器发 `SIGTERM`；如果应用收到 `SIGTERM` 瞬间关闭监听端口，而此时另一条路径上的 `kube-proxy` 或 `ingress-nginx` 还没来得及在全集群节点刷新完 iptables/EndpointSlice 规则（通常耗时 1–5 秒），**仍有在途新请求源源不断打向已关闭端口的旧 Pod，直接报错 502**。

**标准零停机配方（三步缺一不可）**：
1. **`lifecycle.preStop` 延迟缓冲**：收到删除指令后先执行 `sleep 10`（或让应用先将 Readiness 标为不健康并持续处理完剩余请求），给全网 EndpointSlice、kube-proxy 和 Ingress Controller 留足 5–10 秒完成端点摘除。
2. **应用层捕获 `SIGTERM` 优雅排水（Drain）**：停止接收新连接，等待正在处理的 HTTP/RPC 请求和数据库事务执行完毕后再退出（例如 Go 的 `http.Server.Shutdown(ctx)`、Spring Boot 的 `server.shutdown=graceful`）。
3. **充足的 `terminationGracePeriodSeconds`**：默认 30 秒包含 `preStop` 的全部耗时！若 `preStop` 休眠 10 秒 + 业务最长事务耗时 30 秒，则 `terminationGracePeriodSeconds` 必须设为至少 **45–60 秒**，否则超时后 kubelet 会强发 `SIGKILL` 拦腰斩断在途交易。

```yaml
# 生产级资源配额、三类探针与优雅停机完整片段
spec:
  terminationGracePeriodSeconds: 60
  containers:
    - name: checkout-service
      image: registry.example.com/shop/checkout:v3.2.0
      ports:
        - name: http
          containerPort: 8080
      resources:
        requests:
          cpu: 500m
          memory: 512Mi
        limits:
          # 内存 requests == limits 避免宿主机内存超卖引发不可预测的 OOM
          memory: 512Mi
          # CPU 留出充足突发余量，避免 100ms CFS 周期节流推高 P99 延迟
          cpu: "2"
      startupProbe:
        httpGet:
          path: /healthz/startup
          port: http
        periodSeconds: 5
        timeoutSeconds: 3
        failureThreshold: 24   # 最长允许 120 秒冷启动
      readinessProbe:
        httpGet:
          path: /healthz/ready
          port: http
        periodSeconds: 5
        timeoutSeconds: 3
        successThreshold: 1
        failureThreshold: 2
      livenessProbe:
        httpGet:
          path: /healthz/live   # 仅检测进程内部存活，严禁探测 DB/Redis
          port: http
        periodSeconds: 10
        timeoutSeconds: 3
        failureThreshold: 3
      lifecycle:
        preStop:
          exec:
            # 确保集群数据面完全摘除流量后，再由 kubelet 发送 SIGTERM 给应用进程
            command: ["/bin/sh", "-c", "sleep 10"]
```

## 健康状态与资源瓶颈验证命令

```bash
# 1. 查看 Pod 分配的 QoS 等级以及容器最近一次退出码与终止原因（如 OOMKilled / Error）
kubectl -n production get pod <pod-name> -o jsonpath='QoS={.status.qosClass} LastState={.status.containerStatuses[0].lastState}'

# 2. 核查探针失败事件（Unhealthy）与 CPU/内存实时消耗
kubectl -n production describe pod <pod-name> | grep -A 15 "Events:"
kubectl -n production top pod -l app=checkout-service --containers

# 3. 验证优雅停机是否零报错：在一台终端持续压测，另一台终端触发滚动重启
kubectl -n production rollout restart deployment/checkout-service
```
