## kubeconfig 文件结构与多集群上下文管理

`kubectl` 本身不存储任何集群状态，它本质上是一个与 `kube-apiserver` 通信的 REST/HTTP 客户端。决定它「连向哪个集群、以谁的身份认证、默认操作哪个命名空间」的核心配置文件称为 **kubeconfig**，默认路径为 `~/.kube/config`。

一个规范的 kubeconfig 由三个顶级数组和一个当前指针组成，它们之间构成「多对多绑定」关系：

- **`clusters`**：定义集群的 `server` API 地址和用于校验服务端身份的根证书（`certificate-authority-data`）。
- **`users`**：定义客户端认证凭据，如客户端证书与私钥、静态 Token、OIDC 令牌或云厂商 exec 鉴权插件（如 `aws eks get-token`）。
- **`contexts`**：将一个 `cluster`、一个 `user` 以及一个可选的默认 `namespace` 绑定为一个可切换的逻辑上下文。
- **`current-context`**：指定当前默认生效的上下文名称。

```yaml
# ~/.kube/config 结构示例（敏感证书数据已做脱敏占位）
apiVersion: v1
kind: Config
current-context: staging-readonly
clusters:
  - name: staging-cluster
    cluster:
      server: https://10.20.0.10:6443
      certificate-authority-data: LS0tLS1CRUdJTi...
  - name: prod-cluster
    cluster:
      server: https://k8s-prod.internal.example.com:6443
      certificate-authority-data: LS0tLS1CRUdJTi...
users:
  - name: dev-viewer
    user:
      client-certificate-data: LS0tLS1CRUdJTi...
      client-key-data: LS0tLS1CRUdJTi...
contexts:
  - name: staging-readonly
    context:
      cluster: staging-cluster
      user: dev-viewer
      namespace: payments-stg
```

### 安全管理与合并多个 kubeconfig

企业运维中经常同时管理开发、预发与生产多套集群。相比把所有凭证混写进一个大文件，更安全的工程实践是**按环境拆分文件 + 利用 `KUBECONFIG` 环境变量动态合并**，并严格限制文件权限为 `0600`（防止同机其他用户读取私钥）：

```bash
# 保护 kubeconfig 文件权限（kubectl 也会对过宽权限发出安全告警）
chmod 600 ~/.kube/config*

# 按需在当前 Shell 合并多个配置文件（Linux/macOS 用冒号分隔，Windows PowerShell 用分号分隔）
export KUBECONFIG=~/.kube/config-lab:~/.kube/config-staging

# 查看合并后的上下文列表，带星号 * 的为当前生效环境
kubectl config get-contexts

# 如需固化导出为单一文件（--flatten 会将外部引用的证书文件内联为 Base64）
kubectl config view --flatten > ~/.kube/merged-config && chmod 600 ~/.kube/merged-config

# 切换上下文与修改当前上下文的默认命名空间
kubectl config use-context staging-readonly
kubectl config set-context --current --namespace=payments-stg
```

### 生产环境防误操作护栏（Safety Guardrails）

「以为在测试集群，结果在生产集群执行了 `kubectl delete`」是 Kubernetes 运维中最经典的人为事故之一。建议在日常工作流中强制落地以下四层防线：

1. **终端提示符显式高亮**：在 Zsh/Bash 中安装 `kube-ps1` 或在 Starship 提示符中展示当前 context 和 namespace，并将包含 `prod` 字样的上下文标为醒目红色。
2. **高危命令显式指定 `--context` 与 `-n`**：切勿依赖隐式默认上下文执行变更操作，CI 脚本与运维 Runbook 中必须写全 `kubectl --context=prod-cn -n billing apply -f ...`。
3. **默认使用只读凭证**：日常排障使用的 kubeconfig 仅绑定只读 `ClusterRole`（如 `view`），仅在变更窗口期临时切换到需要 MFA/短期令牌的高权限 Role。
4. **变更前必跑 `kubectl diff`**：先让 API Server 计算实际变更内容，再决定是否提交。

## 声明式与命令式操作对比及 Server-Side Apply

`kubectl` 提供了多种对象变更方式，理解它们在底层如何处理字段合并，是避免团队协作覆盖他人配置的关键。

| 命令模式 | 底层机制 | 适用场景 | 典型风险与局限 |
| --- | --- | --- | --- |
| `kubectl create` | HTTP `POST` 创建新对象，已存在则报错 | 一次性脚本、脚手架生成初始 YAML（配合 `--dry-run=client -o yaml`） | 非幂等，无法用于持续更新 |
| `kubectl replace` | HTTP `PUT` 用完整清单整对象替换 | 强制重建不可变字段（配合 `--force` 删除再建） | 容易覆盖控制器动态注入的字段（如 HPA 修改后的 `replicas`） |
| `kubectl apply`（默认客户端模式） | 在对象注解 `last-applied-configuration` 中缓存上次配置，做客户端三方合并（Three-Way Merge） | 常规单方 GitOps 或个人声明式部署 | 多控制器（如 HPA + ArgoCD + 人工）同时改同一对象时易发生字段覆盖冲突，注解上限 256KB |
| `kubectl apply --server-side` | **Server-Side Apply（SSA）**，由 `kube-apiserver` 在 `metadata.managedFields` 追踪每个字段的归属者（Field Manager） | 生产环境多团队/多控制器协作、Operator 开发 | 若两个不同 Manager 修改同一字段会明确报错拦截，需显式 `--force-conflicts` 确认 |

### 生产推荐工作流：脚手架生成 + Dry-Run 校验 + Diff 预演

不要手写冗长的 Kubernetes YAML 模板，也不要直接对生产盲目 `apply`。标准的高效安全链路如下：

```bash
# 1. 利用 --dry-run=client 快速生成标准 YAML 脚手架（不向集群发起任何请求）
kubectl create deployment demo-api \
  --image=nginx:1.27-alpine \
  --replicas=2 \
  --port=80 \
  --dry-run=client -o yaml > deploy.yaml

# 2. 使用 --dry-run=server 发送给 kube-apiserver 执行完整 Schema 校验与准入 Webhook 检查（但不落盘 etcd）
kubectl apply -f deploy.yaml --dry-run=server

# 3. 对比本地清单与集群当前线上状态的精确行级差异（退出码：0 无变化，1 有变化，>1 出错）
kubectl diff -f deploy.yaml

# 4. 确认差异符合预期后，使用 Server-Side Apply 提交变更
kubectl apply --server-side --field-manager=ops-release -f deploy.yaml
```

## 高效查询、格式化与过滤技巧

在拥有数百个 Pod 的生产集群中，纯 `kubectl get pods` 输出往往信息过载或缺失关键排障字段（如所在节点、重启原因、镜像版本、内存请求）。熟练掌握标签过滤、`custom-columns` 与 `jsonpath` 可以将排障速度提升一个数量级。

```bash
# 按标签选择器过滤，并按重启次数降序排查异常 Pod
kubectl get pods -A -l app.kubernetes.io/part-of=checkout \
  --sort-by='.status.containerStatuses[0].restartCount'

# 使用 --field-selector 在服务端过滤非 Running 状态的 Pod（减轻客户端传输压力）
kubectl get pods -A --field-selector=status.phase!=Running,status.phase!=Succeeded

# 使用 custom-columns 定制排障视图：一眼看清 Pod、节点、QoS 等级、CPU/内存 Request 与镜像
kubectl get pods -n demo -o custom-columns=\
NAME:.metadata.name,\
NODE:.spec.nodeName,\
QOS:.status.qosClass,\
CPU_REQ:.spec.containers[0].resources.requests.cpu,\
MEM_REQ:.spec.containers[0].resources.requests.memory,\
IMAGE:.spec.containers[0].image

# 使用 jsonpath 精准提取机器可解析字段（例如批量导出异常节点名称）
kubectl get nodes -o jsonpath='{range .items[*]}{.metadata.name}{"\t"}{.status.conditions[?(@.type=="Ready")].status}{"\n"}{end}'

# 在线查询任何对象字段的官方文档说明与数据类型（无需切出去查网页）
kubectl explain deployment.spec.strategy.rollingUpdate --recursive
```

## Namespace 隔离边界与配额治理

**Namespace（命名空间）** 是 Kubernetes 在同一物理集群内实现逻辑多租户隔离的核心单元。集群初始化时会默认创建四个系统命名空间：

- `default`：未显式指定 `-n` 时的默认落地空间（**生产规范禁止向 `default` 部署任何业务**）。
- `kube-system`：控制平面、CoreDNS、CNI、CSI 等系统核心组件专用。
- `kube-public`：所有用户（含未认证用户）均可读取的公开信息（如 `cluster-info` ConfigMap）。
- `kube-node-lease`：存放每个节点的 `Lease` 心跳对象，大幅降低节点心跳对 `Node` 大对象的频繁写入压力。

需要特别注意：**Namespace 并不是全部资源的边界**。诸如 `Node`、`PersistentVolume`、`StorageClass`、`ClusterRole` 等属于集群级资源（Cluster-Scoped），可通过 `kubectl api-resources --namespaced=false` 完整查看；而且默认情况下，**不同 Namespace 之间的 Pod 网络完全互通**，真正的网络隔离需要额外配置 `NetworkPolicy`。

### 为命名空间配置 ResourceQuota 与 LimitRange

在多团队共享集群中，若某个业务命名空间失控扩容或忘记设置容器内存上限，可能耗尽整台宿主机资源并连带引发其他业务被 OOM 驱逐。因此，每创建一个业务 Namespace，都应同步下发 `ResourceQuota`（总额度天花板）与 `LimitRange`（单容器默认值与上下限）：

```yaml
# namespace-guardrails.yaml
apiVersion: v1
kind: Namespace
metadata:
  name: team-checkout
  labels:
    env: staging
    pod-security.kubernetes.io/enforce: baseline
---
apiVersion: v1
kind: ResourceQuota
metadata:
  name: checkout-quota
  namespace: team-checkout
spec:
  hard:
    requests.cpu: "4"
    requests.memory: 8Gi
    limits.cpu: "8"
    limits.memory: 16Gi
    pods: "30"
    persistentvolumeclaims: "10"
    services.loadbalancers: "2"
---
apiVersion: v1
kind: LimitRange
metadata:
  name: checkout-default-limits
  namespace: team-checkout
spec:
  limits:
    - type: Container
      # 当 Pod 清单未填写 resources 时，由准入控制器自动注入默认值
      defaultRequest:
        cpu: 100m
        memory: 128Mi
      default:
        cpu: 500m
        memory: 512Mi
      # 限制单容器可申请的最小值与最大值，防止畸形规格
      min:
        cpu: 50m
        memory: 64Mi
      max:
        cpu: "2"
        memory: 4Gi
```

### 生产常见坑与排查技巧

1. **配额生效后新 Pod 突然创建失败**：一旦命名空间配置了针对 `requests.cpu` 或 `limits.memory` 的 `ResourceQuota`，**所有后续创建的 Pod 都必须显式声明对应的 requests/limits**，否则会被准入控制器直接拒绝（ReplicaSet 事件报错 `failed quota: must specify limits.cpu`）。同时配置 `LimitRange` 的 `default`/`defaultRequest` 是解决这一问题的标准搭档。
2. **核对命名空间配额使用率**：使用 `kubectl describe resourcequota -n team-checkout` 可以清晰看到每项资源的 `Used` 与 `Hard` 对比；排查「ReplicaSet 期望 5 个副本却只起了 3 个」时，除查看 Pod 状态外，务必执行 `kubectl describe rs <rs-name> -n <ns>` 检查是否触发了配额拒绝。
3. **慎删 Namespace**：执行 `kubectl delete namespace team-checkout` 会级联销毁该命名空间下的全部 Deployment、Service、Secret 与 PVC（若 StorageClass 回收策略为 `Delete`，底层云盘数据也会随之销毁）。删除前务必通过 `kubectl get all,pvc,secret,cm -n team-checkout` 二次盘点。
