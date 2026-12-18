## 工作负载抽象与选型决策矩阵

Kubernetes 将容器运行的抽象层拆分为「节点上的最小调度单元（Pod）」与「决定 Pod 数量、命名、拓扑与生命周期的控制器（Workload Controller）」。理解 Pod 与宿主机节点的关系，是正确选择控制器类型的前提。

![Kubernetes Node 与 Pod 层级关系（源自 Kubernetes 官方文档，CC BY 4.0）](/manual-assets/diagrams/k8s-official-nodes.svg)

如上图所示，每个 Worker Node 通过 kubelet 和容器运行时托管多个彼此隔离的 Pod，而上层控制器则根据业务的**状态特征、拓扑需求和运行时长**，决定这些 Pod 应该如何分布、如何命名以及退出后是否需要重建。生产中若选错工作负载类型（例如用 Deployment 运行主从数据库或用普通 Pod 跑定时批处理），往往会导致数据损坏或任务丢失。

| 工作负载类型 | 核心特征 | Pod 命名与网络标识 | 存储卷模型 | 典型适用场景 |
| --- | --- | --- | --- | --- |
| **Deployment** | 无状态、副本完全等价可互换 | 随机后缀（`web-7d9f8-abc12`），IP 与主机名随重建变化 | 无持久化或共享只读/RWX 存储 | Web 前端、REST/gRPC 微服务、API 网关、无状态消费者 |
| **StatefulSet** | 有状态、副本有唯一身份与顺序 | 固定有序序号（`mysql-0`, `mysql-1`），配 Headless Service 提供稳定 DNS | `volumeClaimTemplates` 为每个副本绑定**独立专属 PVC** | MySQL 主从、PostgreSQL、Redis Cluster、Kafka、ZooKeeper、etcd |
| **DaemonSet** | 节点级守护进程，每台匹配节点严格运行 1 个 | 随机后缀，节点新增自动补齐，节点移除自动清理 | 常挂载宿主机目录（`hostPath`）读取日志或系统指标 | Fluent Bit / Filebeat 日志采集、Prometheus Node Exporter、CNI/CSI 插件 |
| **Job** | 有限时长批处理任务，运行至成功退出为止 | 随机后缀，容器退出码为 0 后保持 `Completed` 不再重启 | 临时卷或共享结果存储 | 数据库 Schema 迁移、历史数据清洗、一次性模型推理、报表导出 |
| **CronJob** | 按 Cron 表达式周期性创建 Job | 每次调度生成带时间戳的 Job 及对应 Pod | 同 Job | 凌晨数据库快照备份、账单对账、过期缓存清理、证书巡检 |

## StatefulSet：稳定身份与专属持久化存储

对于分布式数据库或消息队列而言，节点之间需要知道「谁是 0 号主节点、谁是 1 号从节点」，且当 `db-1` 所在宿主机宕机并飘移到另一台节点重建后，它必须重新挂回原先属于 `db-1` 的那块数据盘，并且依然能通过固定的域名被集群其他成员寻址。这正是 `StatefulSet` 解决的三大核心问题：

1. **稳定的网络标识**：必须配合一个 **Headless Service**（`clusterIP: None`）。CoreDNS 会为每个 Pod 生成独立的 A/AAAA 记录，格式为 `<pod-name>.<headless-svc-name>.<namespace>.svc.cluster.local`（如 `redis-0.redis-headless.prod.svc.cluster.local`）。
2. **稳定的专属存储**：通过 `volumeClaimTemplates` 动态为每个序号自动创建独立的 PVC（如 `data-redis-0`、`data-redis-1`）。**关键安全机制**：缩容或删除 StatefulSet 时，Kubernetes **默认不会自动删除对应的 PVC 与 PV**，防止误操作直接毁掉数据库持久化数据（1.27+ 可通过 `persistentVolumeClaimRetentionPolicy` 按需配置自动清理策略）。
3. **有序的启停与滚动策略**：默认的 `podManagementPolicy: OrderedReady` 保证严格按 `0 → 1 → 2` 顺序启动（前一个 Ready 后才启动下一个），按 `2 → 1 → 0` 逆序终止。对于本身支持并行拉起的分布式系统（如某些无严格主从启动顺序的缓存分片），可设为 `Parallel` 显著加快扩缩容速度。

```yaml
# statefulset-redis.yaml：Headless Service + StatefulSet 完整示例
apiVersion: v1
kind: Service
metadata:
  name: redis-headless
  namespace: data
spec:
  clusterIP: None
  # 允许尚未 Ready 的 Pod 也能被 DNS 解析，方便主从初始化握手
  publishNotReadyAddresses: true
  selector:
    app: redis
  ports:
    - name: redis
      port: 6379
---
apiVersion: apps/v1
kind: StatefulSet
metadata:
  name: redis
  namespace: data
spec:
  serviceName: redis-headless
  replicas: 3
  podManagementPolicy: OrderedReady
  updateStrategy:
    type: RollingUpdate
    rollingUpdate:
      # 分区灰度：仅更新序号 >= partition 的副本（设为 2 则先只更新 redis-2，验证无误再逐步降为 0）
      partition: 0
  selector:
    matchLabels:
      app: redis
  template:
    metadata:
      labels:
        app: redis
    spec:
      containers:
        - name: redis
          image: redis:7.2-alpine
          ports:
            - containerPort: 6379
              name: redis
          volumeMounts:
            - name: data
              mountPath: /data
          resources:
            requests:
              cpu: 200m
              memory: 512Mi
            limits:
              cpu: "1"
              memory: 1Gi
  volumeClaimTemplates:
    - metadata:
        name: data
      spec:
        accessModes: ["ReadWriteOnce"]
        storageClassName: fast-ssd
        resources:
          requests:
            storage: 20Gi
```

> **进阶技巧**：StatefulSet 的 `updateStrategy.rollingUpdate.partition` 提供了极具实用价值的「金丝雀分段升级」能力。将 `partition` 设为 `2` 并更新镜像时，只有序号 `>= 2` 的 Pod（即 `redis-2`）会升级，`redis-0` 与 `redis-1` 保持旧版不动，确认新版本数据复制正常后再将 `partition` 调回 `0`。

## DaemonSet：节点级守护与控制平面容忍配置

`DaemonSet` 适用于与宿主机强绑定的基础设施 Agent（监控、日志、安全审计、GPU 驱动插件）。当集群扩容新节点时，DaemonSet 控制器会自动为新节点调度一个 Pod；缩容节点时自动回收。

在生产中部署日志采集器或监控 Exporter 时，常遇到一个典型问题：**控制平面节点（Control Plane）上没有跑起 DaemonSet Pod**，导致核心控制面的指标和日志成了监控盲区。原因是控制平面默认带有 `NoSchedule` 污点，必须在 DaemonSet 的 Pod 模板中显式配置 `tolerations`：

```yaml
apiVersion: apps/v1
kind: DaemonSet
metadata:
  name: node-log-agent
  namespace: observability
spec:
  selector:
    matchLabels:
      app: node-log-agent
  updateStrategy:
    type: RollingUpdate
    rollingUpdate:
      maxUnavailable: 1
  template:
    metadata:
      labels:
        app: node-log-agent
    spec:
      # 容忍控制平面节点污点，使全集群所有节点都被覆盖
      tolerations:
        - key: node-role.kubernetes.io/control-plane
          operator: Exists
          effect: NoSchedule
      # 若仅需部署在特定类型节点（如 GPU 节点），可配合 nodeSelector 精准框定范围
      priorityClassName: system-node-critical
      containers:
        - name: fluent-bit
          image: fluent/fluent-bit:3.1
          resources:
            requests:
              cpu: 50m
              memory: 64Mi
            limits:
              cpu: 200m
              memory: 256Mi
          volumeMounts:
            - name: varlog
              mountPath: /var/log
              readOnly: true
      volumes:
        - name: varlog
          hostPath:
            path: /var/log
```

## Job 与 CronJob：可靠的批处理与定时任务治理

批处理任务的 Pod 绝不能配置 `restartPolicy: Always`（Kubernetes 会直接拒绝），必须设为 `OnFailure`（容器内原地重试）或 `Never`（失败后新建 Pod 重试，保留失败现场便于排查日志）。

### 生产级 Job 必备的四个防护参数

1. **`completions` 与 `parallelism`**：分别控制「总共需要成功完成多少次」与「最多同时并行运行几个 Pod」。例如处理 10 个分片任务、每次最多并行 3 个，只需设置 `completions: 10`、`parallelism: 3` 和 `completionMode: Indexed`（系统会自动注入环境变量 `JOB_COMPLETION_INDEX=0..9`）。
2. **`backoffLimit`**：失败最大重试次数（默认 6 次，退避间隔 10s → 20s → 40s 指数增长）。避免因外部依赖永久故障而无限拉起失败 Pod。
3. **`activeDeadlineSeconds`**：整个 Job 的最长运行超时时间，防止死锁或僵尸任务永久占住计算资源。
4. **`ttlSecondsAfterFinished`**：Job 结束（成功或失败）后自动清理的秒数！**如果不设置该字段，历史 Job 和已完成的 Pod 会永久堆积在 etcd 中**，日积月累直接拖慢 API Server 列表查询性能。

### 生产级 CronJob 配置与防重入设计

```yaml
apiVersion: batch/v1
kind: CronJob
metadata:
  name: nightly-db-backup
  namespace: data
spec:
  schedule: "0 2 * * *"
  # 明确指定时区（Kubernetes 1.27+ GA），避免默认 UTC 导致业务定时偏差 8 小时
  timeZone: "Asia/Shanghai"
  # 防止上一次备份耗时过长未结束时，下一次任务并发启动抢占数据库连接
  # 可选值：Allow（允许并发）| Forbid（跳过本次）| Replace（杀掉旧任务起新任务）
  concurrencyPolicy: Forbid
  # 若因控制器短暂故障错过调度点，超过 300 秒则直接放弃本次补跑，避免业务高峰期突袭执行
  startingDeadlineSeconds: 300
  successfulJobsHistoryLimit: 3
  failedJobsHistoryLimit: 5
  jobTemplate:
    spec:
      backoffLimit: 2
      activeDeadlineSeconds: 3600
      ttlSecondsAfterFinished: 86400
      template:
        spec:
          restartPolicy: Never
          containers:
            - name: backup
              image: registry.example.com/ops/pg-backup:v2.1
              command: ["/bin/sh", "-c", "/scripts/backup.sh"]
              resources:
                requests:
                  cpu: 200m
                  memory: 256Mi
                limits:
                  cpu: "1"
                  memory: 1Gi
```

### 定时任务排障与手动触发技巧

生产运维中经常需要在非整点时间立刻验证 CronJob 是否能正常工作，或者补跑一次失败的定时任务，无需手动改 `schedule` 字段，可以直接基于现有 CronJob 模板派生一个一次性 Job：

```bash
# 基于 CronJob 模板立刻手工触发一次 Job 执行
kubectl -n data create job --from=cronjob/nightly-db-backup manual-backup-$(date +%H%M)

# 查看 Job 完成进度与关联 Pod 日志
kubectl -n data get jobs,pods -l job-name=manual-backup-1430
kubectl -n data logs -l job-name=manual-backup-1430

# 排查 StatefulSet 卡在某个序号无法继续滚动时的排错命令
kubectl -n data describe statefulset redis
kubectl -n data get pvc -l app=redis
```

**生产避坑提醒**：如果 CronJob 中 `startingDeadlineSeconds` 设得过小且集群 API Server 曾短暂抖动，当错过次数累计超过 100 次时，CronJob Controller 会直接停止调度并在事件中报错 `Cannot determine if job needs to be started: Too many missed start time`。此外，业务定时脚本必须保证**幂等性（Idempotency）**——在分布式调度器发生主备切换的极端窗口下，CronJob 仅承诺「大致一次（At-least-once / Approximate）」，绝不能假设同一周期绝不会被触发两次。
