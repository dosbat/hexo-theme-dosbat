## Deployment、ReplicaSet 与 Pod 的所有权模型

在 Kubernetes 中，`Deployment` 并不是直接创建和管理 Pod 的控制器，而是**面向无状态应用的声明式发布编排器**。它通过管理不同版本的 `ReplicaSet` 来实现灰度切换、历史追溯与快速回滚。三者之间通过 `metadata.ownerReferences` 建立严格的级联所有权链，并通过 `spec.selector`（创建后不可变）关联目标 Pod。

当修改 `Deployment` 中 `spec.template`（即 Pod 模板，例如更新镜像版本、环境变量、资源限制或挂载卷）时，Deployment Controller 会计算新模板的哈希值（`pod-template-hash`），创建一个全新的 `ReplicaSet`；而如果只修改 `spec.replicas`（纯扩缩容），则只调整当前活跃 ReplicaSet 的副本数，**不会**触发新版本（Revision）的产生。

## 一份生产级 Deployment 完整清单

许多初学者直接照搬只有 15 行的入门 YAML 上线，结果一遇到滚动发布就出现 502 报错，或因单点集中在同一台宿主机而整体宕机。下面是一份包含发布策略、拓扑打散、健康检查与优雅停机的生产基线模板：

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: order-api
  namespace: production
  labels:
    app.kubernetes.io/name: order-api
    app.kubernetes.io/version: "1.4.2"
  annotations:
    # 显式记录本次发布原因，供 rollout history 审计（替代已废弃的 --record 参数）
    kubernetes.io/change-cause: "feat: upgrade order-api to v1.4.2 with connection pool tuning"
spec:
  replicas: 4
  # 保留最近 5 个历史 ReplicaSet，避免长期迭代堆积大量无用对象拖慢集群
  revisionHistoryLimit: 5
  # 发布卡住超过 300 秒则将 Deployment 状态标为 ProgressDeadlineExceeded，方便 CI/CD 及时告警回滚
  progressDeadlineSeconds: 300
  # 新 Pod 就绪后至少稳定观察 10 秒才视为真正可用，拦截“启动即崩”的劣质版本
  minReadySeconds: 10
  strategy:
    type: RollingUpdate
    rollingUpdate:
      # 滚动期间最多允许额外多起 25%（4*25%=1）个新副本
      maxSurge: 25%
      # 滚动期间允许不可用副本数为 0，确保服务容量全程不低于 4 个健康实例
      maxUnavailable: 0
  selector:
    matchLabels:
      app.kubernetes.io/name: order-api
  template:
    metadata:
      labels:
        app.kubernetes.io/name: order-api
    spec:
      terminationGracePeriodSeconds: 45
      # 强制将副本尽量分散到不同可用区与不同物理节点，消除单点风险
      topologySpreadConstraints:
        - maxSkew: 1
          topologyKey: kubernetes.io/hostname
          whenUnsatisfiable: ScheduleAnyway
          labelSelector:
            matchLabels:
              app.kubernetes.io/name: order-api
      containers:
        - name: app
          # 生产严禁使用 :latest，必须锁定语义化版本或镜像 Digest
          image: registry.example.com/shop/order-api:v1.4.2
          imagePullPolicy: IfNotPresent
          ports:
            - name: http
              containerPort: 8080
          resources:
            requests:
              cpu: 250m
              memory: 256Mi
            limits:
              cpu: "1"
              memory: 512Mi
          readinessProbe:
            httpGet:
              path: /healthz/ready
              port: http
            initialDelaySeconds: 5
            periodSeconds: 5
            failureThreshold: 2
          livenessProbe:
            httpGet:
              path: /healthz/live
              port: http
            initialDelaySeconds: 20
            periodSeconds: 10
            failureThreshold: 3
          lifecycle:
            preStop:
              exec:
                # 缓冲时间：等待 kube-proxy/Ingress 完成端点摘除后再触发进程退出
                command: ["/bin/sh", "-c", "sleep 10"]
```

## RollingUpdate 滚动算法与容量数学模型

Deployment 支持两种发布策略：`Recreate`（先全量杀掉旧 Pod，再创建新 Pod，会造成业务中断，仅用于不支持多版本并存的独占锁应用）与默认的 `RollingUpdate`。

`RollingUpdate` 的发布节奏完全由两个参数精确控制，且**百分比取整方向不同**，这是生产容量规划中极易算错的细节：

- **`maxSurge`**（最大超发数，默认 `25%`）：滚动期间允许总 Pod 数超过 `replicas` 的上限。**百分比向上取整**。
- **`maxUnavailable`**（最大不可用数，默认 `25%`）：滚动期间允许处于非 Ready 状态的 Pod 数量上限。**百分比向下取整**。

| 配置组合（假设 `replicas: 4`） | 发布中最多总 Pod 数 | 发布中最少健康 Pod 数 | 发布速度 | 适用场景与资源代价 |
| --- | --- | --- | --- | --- |
| `maxSurge: 25%`, `maxUnavailable: 25%`（默认） | $4 + \lceil 1 \rceil = 5$ | $4 - \lfloor 1 \rfloor = 3$ | 较快 | 普通内部服务，容忍发布期间 25% 容量瞬降 |
| `maxSurge: 1`, `maxUnavailable: 0` | $4 + 1 = 5$ | $4 - 0 = 4$（100% 满载） | 中等（逐个替换） | **核心在线业务推荐**：零容量折损，额外资源开销仅 1 个副本 |
| `maxSurge: 50%`, `maxUnavailable: 0` | $4 + 2 = 6$ | $4 - 0 = 4$ | 极快 | 集群计算余量充足、要求秒级大批量发布的大副本服务 |
| `maxSurge: 0`, `maxUnavailable: 1` | $4 + 0 = 4$ | $4 - 1 = 3$ | 较慢 | 资源极度紧张（如独占 GPU 节点），无法多起任何超发副本 |

> **关键约束**：`maxSurge` 与 `maxUnavailable` 不能同时设为 `0`，否则发布状态机将无法迈出第一步。此外，如果未给容器配置合理的 `readinessProbe`，kubelet 会在容器进程刚启动的瞬间就将其标记为 Ready，导致旧 Pod 被立刻销毁、流量打入尚未初始化完成的 JVM/Go 应用，引发大规模 502。`readinessProbe` + `minReadySeconds` + `maxUnavailable: 0` 三者缺一不可。

## 发布观测、暂停灰度与回滚实操

Kubernetes 提供了完整的 `kubectl rollout` 命令族来控制发布生命周期。配合 `pause` 和 `resume`，甚至可以在不引入服务网格的情况下，一次性批量修改多个字段而不触发多次无效滚动。

```bash
# 1. 触发镜像更新并写入审计注解（推荐直接修改 Git 中的 YAML 再 apply，以下演示紧急热更新）
kubectl -n production set image deployment/order-api app=registry.example.com/shop/order-api:v1.4.3
kubectl -n production annotate deployment/order-api \
  kubernetes.io/change-cause="hotfix: fix nil pointer in order pricing (v1.4.3)" --overwrite

# 2. 阻塞式跟踪发布进度（非常适合放入 CI/CD 流水线，超时会返回非 0 退出码）
kubectl -n production rollout status deployment/order-api --timeout=300s

# 3. 查看历史版本列表，以及某一个具体 Revision 的模板详情
kubectl -n production rollout history deployment/order-api
kubectl -n production rollout history deployment/order-api --revision=3

# 4. 紧急回滚到上一个版本，或精准回滚到指定 Revision
kubectl -n production rollout undo deployment/order-api
kubectl -n production rollout undo deployment/order-api --to-revision=2

# 5. 触发原地滚动重启（例如更新了外部依赖或 ConfigMap 后需要刷新所有 Pod）
kubectl -n production rollout restart deployment/order-api
```

### 巧用 `rollout pause` 实现简易金丝雀验证

当需要对新版本先放行一小部分流量观察业务指标时，可以利用 `pause` 冻结滚动过程：

```bash
# 更新镜像后立刻暂停，此时仅会有极少量新版本 Pod 接入 Service
kubectl -n production set image deployment/order-api app=registry.example.com/shop/order-api:v1.5.0-rc1
kubectl -n production rollout pause deployment/order-api

# 观察新旧 ReplicaSet 的副本分布与日志错误率
kubectl -n production get rs -l app.kubernetes.io/name=order-api
# 验证通过后恢复全量滚动；若发现异常直接 rollout undo（需先 resume 或回滚操作会自动处理）
kubectl -n production rollout resume deployment/order-api
```

## 蓝绿发布与金丝雀发布进阶模式

原生 `Deployment` 的滚动更新在大部分业务中已足够可靠，但它存在两个局限：一是**无法按请求头/用户比例精细切流**（Service 仅按副本数量均摊流量）；二是**新旧版本会短暂共存**。针对高敏金融或核心交易系统，生产中常结合以下两种进阶发布架构：

1. **蓝绿发布（Blue-Green）**：同时维护 `order-api-blue`（v1）与 `order-api-green`（v2）两个独立 Deployment。Green 部署完毕并通过内部测试端口验收后，仅需通过 `kubectl patch service order-api -p '{"spec":{"selector":{"version":"green"}}}'` 瞬间将全部流量切至新版本。若发生故障，一秒切回 `blue` 即可，代价是需要短暂的双倍计算资源。
2. **渐进式金丝雀（Canary）**：结合 **Argo Rollouts** 或 **Flagger**，配合 Nginx Ingress / Gateway API / Istio 权重路由，自动按 `5% → 20% → 50% → 100%` 梯度切流，并在每个阶段自动查询 Prometheus 的 P99 延迟与 5xx 错误率，一旦指标劣化自动秒级回滚。

## 生产发布常见踩坑与排错 SOP

- **踩坑 1：Deployment 卡死在 `ProgressDeadlineExceeded`**：Deployment 不会自动回滚！当新版本出现 `ImagePullBackOff` 或探针持续失败时，旧版本健康副本会继续承载业务（前提是设置了 `maxUnavailable: 0`），但发布状态会一直停滞在超时的半途。运维或 CI 流水线检测到 `rollout status` 非零退出后，应立即排查新 ReplicaSet 下的异常 Pod（`kubectl describe pod`），必要时执行 `kubectl rollout undo`。
- **踩坑 2：与 HPA 混用时在 YAML 中硬编码 `spec.replicas`**：如果集群中为该 Deployment 配置了 HPA（水平弹性伸缩），每次 GitOps 工具执行 `kubectl apply` 时，YAML 里写死的 `replicas: 4` 会把当前被 HPA 扩容到 12 个的线上服务瞬间压回 4 个，引发流量雪崩！启用 HPA 后，**必须从 Deployment YAML 中移除 `spec.replicas` 字段**（或在 ArgoCD 中配置 `ignoreDifferences`）。
- **踩坑 3：滥用 `kubectl apply --record`**：`--record` 参数已被官方正式废弃且存在信息覆盖不准确的问题，应改用 CI/CD 模板显式注入 `metadata.annotations["kubernetes.io/change-cause"]`（包含 Git Commit SHA 与发布人信息），方便事后审计回溯。
