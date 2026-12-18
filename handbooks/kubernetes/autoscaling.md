## 弹性伸缩体系与 HPA 核心闭环

生产流量往往存在明显的波峰波谷（如电商大促、早晚通勤高峰或突发营销流量）。纯靠人工静态设置副本数，要么平时大量机器闲置浪费成本，要么突发流量来袭时响应不及导致服务雪崩。Kubernetes 提供了三个维度的自动化弹性体系：

- **HPA（HorizontalPodAutoscaler）**：水平调整 Pod **副本数量**，是最核心、最安全的无状态业务弹性手段。
- **VPA（VerticalPodAutoscaler）**：垂直调整单个 Pod 的 **CPU/Memory Requests 与 Limits**，适合无法简单水平拆分的单体或有状态负载。
- **Cluster Autoscaler / Karpenter**：当集群剩余算力不足、出现 `Pending` Pod 时，自动向云平台增购或回收底层 **Node 宿主机**。

![Kubernetes 持久化存储动态供给与 HPA 弹性闭环](/manual-assets/diagrams/k8s-storage-hpa-flow.svg)

如上图右侧 HPA 弹性闭环所示：`kubelet` 暴露节点与容器的实时指标 → **`metrics-server`** 周期性聚合汇总并通过 `metrics.k8s.io` 聚合 API 暴露 → **HPA Controller** 默认每 **15 秒**同步一次当前指标值 → 基于目标利用率算出期望副本数 → 调用目标工作负载（Deployment/StatefulSet）的 `/scale` 子资源完成扩缩容。

## HPA 核心算法与 `requests` 前置条件

HPA 计算目标副本数的底层数学公式极为简洁：

$$\text{desiredReplicas} = \left\lceil \text{currentReplicas} \times \frac{\text{currentMetricValue}}{\text{desiredMetricValue}} \right\rceil$$

举个直观例子：当前运行 4 个副本，每个 Pod 的 `requests.cpu` 为 `500m`，HPA 设定的目标平均利用率 `averageUtilization` 为 `70%`（即目标值 350m）。当流量暴涨导致当前 4 个副本的平均 CPU 达到 `700m`（利用率 140%）时：

$$\text{desiredReplicas} = \lceil 4 \times (140 / 70) \rceil = 8$$

为了防止指标在阈值边缘微小波动引发频繁扩缩，HPA 内置了 **10% 容差带（Tolerance，默认 0.1）**：只要 $\left|\frac{\text{currentMetricValue}}{\text{desiredMetricValue}} - 1.0\right| \le 0.1$，HPA 将保持现有副本数不变。

> **两个最常导致 HPA 失效（显示 `<unknown>/70%`）的前提条件**：
> 1. 集群未正常运行 `metrics-server`（可执行 `kubectl top pods` 验证）。
> 2. **Pod 模板中任何容器缺失对应的 `resources.requests.cpu` 或 `resources.requests.memory`！** 因为利用率的分母是 `requests` 而非 `limits`，只要 Pod 里哪怕一个 Sidecar 容器没写 `requests.cpu`，HPA 就无法计算整个 Pod 的 CPU 利用率百分比，直接拒绝扩缩容。

## 生产级 `autoscaling/v2` HPA 清单与防抖动（Anti-Flapping）调优

在真实生产环境中，流量往往呈锯齿状剧烈波动。如果不对扩缩容速率加以约束，HPA 可能会在几分钟内反复「急扩 → 急缩 → 再急扩」，导致缓存冷启动抖动与连接重置。`autoscaling/v2` 提供的 **`behavior`** 字段是实现「**快扩慢缩**」的黄金标准：

```yaml
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: order-api-hpa
  namespace: production
spec:
  scaleTargetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: order-api
  minReplicas: 3
  maxReplicas: 20
  metrics:
    # 指标 1：CPU 平均利用率达到 requests.cpu 的 65% 即触发扩容
    - type: Resource
      resource:
        name: cpu
        target:
          type: Utilization
          averageUtilization: 65
    # 指标 2：多指标并存时，HPA 会分别计算每个指标的期望副本数并取最大值（宁多勿少）
    - type: Resource
      resource:
        name: memory
        target:
          type: Utilization
          averageUtilization: 80
  behavior:
    scaleUp:
      # 扩容防抖窗口设为 0，发现突增流量立刻响应，不犹豫
      stabilizationWindowSeconds: 0
      selectPolicy: Max
      policies:
        # 每 60 秒最多翻倍扩容（+100%）或至少增加 4 个副本，取更激进者应对秒杀峰值
        - type: Percent
          value: 100
          periodSeconds: 60
        - type: Pods
          value: 4
          periodSeconds: 60
    scaleDown:
      # 缩容冷静期 300 秒（5 分钟）：取过去 5 分钟内计算出的最大期望副本数，彻底消除毛刺误缩
      stabilizationWindowSeconds: 300
      selectPolicy: Min
      policies:
        # 每 60 秒最多只缩容当前副本数的 10%，且单次最多裁撤 2 个，平滑回落
        - type: Percent
          value: 10
          periodSeconds: 60
        - type: Pods
          value: 2
          periodSeconds: 60
```

## 自定义指标、事件驱动（KEDA）与 VPA 冲突规避

### 为什么 CPU/Memory 有时不够用？引入 Custom Metrics 与 KEDA

许多 I/O 密集型服务（如消费 Kafka/RabbitMQ 队列的异步 Worker、调用外部大模型 API 的网关）在请求积压严重时，容器自身的 CPU 利用率可能连 15% 都不到，此时基于 CPU 的 HPA 完全无动于衷。

生产中解决业务指标扩缩容有两种成熟架构：
1. **Prometheus Adapter（Custom/External Metrics API）**：将 Prometheus 中的业务指标（如 `http_requests_per_second`、连接数、队列深度）桥接到 `custom.metrics.k8s.io`，供原生 `autoscaling/v2` 直接引用。
2. **KEDA（Kubernetes Event-driven Autoscaling）**：CNCF 毕业项目，原生内置 60+ 触发器（Kafka Lag、Redis List、SQS、Prometheus、Cron 定时预热），并且**支持将无流量时的副本数缩容至 `0`（Scale-to-Zero）**，是异步消费任务和定时预扩容的首选方案。

### VPA 与 HPA 的经典冲突及正确搭配

| 对比维度 | HPA（水平伸缩） | VPA（垂直伸缩） | 混用禁忌与最佳实践 |
| --- | --- | --- | --- |
| 调整目标 | `spec.replicas` | 容器的 `requests` / `limits` | **严禁同时基于 CPU/Memory 指标对同一 Deployment 启用 HPA + VPA（Auto 模式）** |
| 冲突原因 | — | — | 流量上涨时 HPA 扩容、VPA 调大规格，二者互相抢夺控制权引发剧烈震荡且 VPA `Auto` 模式会驱逐重建 Pod |
| 生产推荐组合 | 用于常规在线业务扩缩容 | 设为 **`updateMode: "Off"`（仅推荐模式）** | 定期导出 VPA 的推荐值（`kubectl describe vpa`）用于人工校准 `requests` 基线；或让 VPA 管 CPU/Memory，HPA 仅基于 QPS/队列长度等**自定义业务指标**伸缩 |

## PodDisruptionBudget（PDB）：守护维护窗口的可用性底线

在生产集群中，Pod 面临两类中断：
- **非自愿中断（Involuntary）**：物理机掉电、内核 Panic、硬件故障、OOM 被杀——这类中断无法用 PDB 阻止，只能靠多副本 + 跨可用区打散抵御。
- **自愿中断（Voluntary）**：节点内核升级 `kubectl drain`、集群自动缩容（Cluster Autoscaler 腾空低利用率节点）、Spot 竞价实例优雅回收、应用滚动维护。

**`PodDisruptionBudget`（PDB）** 就是为「自愿中断」设立的硬性安全红线：只要驱逐某个 Pod 会导致服务可用副本数低于底线，Kubernetes Eviction API 就会直接**拒绝驱逐请求**，直到新副本在健康节点上 Ready 后才放行下一个。

```yaml
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata:
  name: order-api-pdb
  namespace: production
spec:
  # 方式一（推荐）：保证任意时刻至少有 2 个健康副本在线（或使用百分比 "75%"）
  minAvailable: 2
  # 方式二（二选一，不可同时填写）：最多允许同时有 1 个副本不可用
  # maxUnavailable: 1
  selector:
    matchLabels:
      app.kubernetes.io/name: order-api
```

### 生产中极易踩中的 PDB 死锁陷阱

1. **单副本应用配置了 `minAvailable: 1` 或 `maxUnavailable: 0`**：这是一颗定时炸弹！此时允许中断数（`ALLOWED DISRUPTIONS`）永远为 **0**，一旦未来需要对该节点做安全升级执行 `kubectl drain`，驱逐进程会**永久卡死**，连云厂商自动节点轮转也会全部失败。单副本服务严禁设置阻断型 PDB，至少应保证 `replicas >= 2` 再配 `minAvailable: 1`（或 `maxUnavailable: 1`）。
2. **所有副本都恰好不健康时卡死驱逐**：如果业务本身出现 Bug 导致所有 Pod 均处于 `CrashLoopBackOff`，PDB 也会因为可用数低于 `minAvailable` 而阻止 `drain`。K8s 1.27+ 可在 PDB 中配置 **`unhealthyPodEvictionPolicy: AlwaysAllow`**，允许直接驱逐本身就不健康的坏 Pod，极大降低节点维护阻塞率。
3. **验证与监控命令**：

```bash
# 查看 HPA 当前目标利用率、最小/最大副本及扩缩事件原因
kubectl -n production get hpa
kubectl -n production describe hpa order-api-hpa

# 重点核查 ALLOWED DISRUPTIONS 是否 >= 1（若长期为 0，节点维护必然卡死！）
kubectl -n production get pdb
```
