## Kubernetes 纵深安全模型：身份、鉴权、运行态与网络边界

默认安装完成的 Kubernetes 集群对内部工作负载往往偏向「宽松便利」：每个 Pod 默认自动挂载当前命名空间 `default` ServiceAccount 的访问令牌，且集群内所有命名空间的 Pod 默认全网互通。在生产多租户或面临公网暴露的环境中，一旦某个前端容器出现 RCE 漏洞，攻击者就可以直接利用默认网络与挂载凭证横向渗透整个集群。

生产级安全基线必须同时落地四道防线：<strong>最小身份（ServiceAccount）→ 最小 API 权限（RBAC）→ 最小容器特权（Pod Security Standards）→ 最小东西向流量（NetworkPolicy）</strong>。

## ServiceAccount 令牌投影与安全加固

在 Kubernetes 中，**人类用户**通常由外部身份系统（OIDC、LDAP、X.509 客户端证书）管理，集群内并不存在 `User` 对象；而<strong>集群内运行的进程（Pod）</strong>访问 `kube-apiserver` 时，必须使用 **ServiceAccount（SA）** 作为其机器身份。

Kubernetes 1.24 起彻底废弃了为每个 ServiceAccount 自动创建永不过期 Secret Token 的旧机制，全面转向 <strong>Bound Service Account Token Projection（投影卷短期令牌）</strong>：
- 令牌通过 `TokenRequest` API 动态签发，默认有效期仅 **1 小时**，由 kubelet 在过期前自动续期；
- 令牌强绑定到具体 Pod 的 UID，Pod 销毁后令牌立即失效，且限定了受众（Audience）。

### 生产强制规范：关闭非必要的 Token 自动挂载

集群中 95% 以上的普通业务应用（如电商 API、Nginx、Redis）<strong>根本不需要调用 `kube-apiserver`</strong>。如果放任默认挂载 `/var/run/secrets/kubernetes.io/serviceaccount/token`，等于白送攻击者一张探索集群 API 的入场券。务必在业务专属 ServiceAccount 或 Pod 模板中显式关闭自动挂载：

```yaml
apiVersion: v1
kind: ServiceAccount
metadata:
  name: order-api-sa
  namespace: production
# 绝大多数业务服务无需访问 K8s API，显式禁用令牌挂载
automountServiceAccountToken: false
```

仅当应用确实需要读取集群状态（如自研控制器、服务发现客户端、Cert-Manager）时，才为其创建**独立专属**的 ServiceAccount，并仅在 Pod 级别开启 `automountServiceAccountToken: true`。

## RBAC 权限模型：Role、ClusterRole 与绑定矩阵

Kubernetes 通过 **RBAC（Role-Based Access Control，基于角色的访问控制）** 决定「谁（Subject）」可以对「哪些资源（Resource）」执行「什么操作（Verb）」。RBAC 遵循<strong>默认全拒绝、白名单累加（Additive Only）</strong>原则——Kubernetes 中不存在「显式 Deny」规则。

| 对象类型 | 作用域 | 典型绑定对象 | 适用场景与边界 |
| --- | --- | --- | --- |
| **`Role`** | 单一 Namespace 内 | `RoleBinding`（同命名空间） | 仅授予某业务命名空间内的 Pod、ConfigMap、Deployment 读写权限 |
| **`ClusterRole`** | 全集群（含集群级资源与非资源 URL 如 `/healthz`） | `ClusterRoleBinding`（全集群生效） | 集群管理员、监控采集全集群节点指标、节点级运维工具 |
| **`ClusterRole` + `RoleBinding`** | **仅限 `RoleBinding` 所在单一 Namespace** | `RoleBinding` | **企业最佳实践**：全局复用一套标准角色模板（如内置 `view`/`edit`），但将实际权限严格锁死在各自业务命名空间内 |

### 最小权限 RBAC 实战清单

假设 `config-watcher` 应用仅需读取 `production` 命名空间下名为 `feature-flags` 的这一个 ConfigMap（严禁列出全命名空间所有 ConfigMap 或 Secret），可通过 `resourceNames` 将权限收窄到单个对象：

```yaml
apiVersion: v1
kind: ServiceAccount
metadata:
  name: config-watcher-sa
  namespace: production
---
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: read-feature-flags-only
  namespace: production
rules:
  - apiGroups: [""]          # 空字符串代表核心组 core/v1
    resources: ["configmaps"]
    resourceNames: ["feature-flags"]
    verbs: ["get", "watch"]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  name: bind-config-watcher
  namespace: production
subjects:
  - kind: ServiceAccount
    name: config-watcher-sa
    namespace: production
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: Role
  name: read-feature-flags-only
```

### 用 `kubectl auth can-i` 验证权限（严禁盲猜）

变更 RBAC 后，不要靠直接起业务 Pod 碰运气，应使用内置的 `--as` 身份模拟参数进行精准权限审计：

```bash
# 模拟 ServiceAccount 验证其被允许的操作（预期返回 yes）
kubectl auth can-i get configmap/feature-flags \
  -n production \
  --as=system:serviceaccount:production:config-watcher-sa

# 验证越权操作是否被严格拦截（预期返回 no）
kubectl auth can-i list secrets \
  -n production \
  --as=system:serviceaccount:production:config-watcher-sa

# 列出某身份在指定命名空间下拥有的完整权限清单
kubectl auth can-i --list \
  -n production \
  --as=system:serviceaccount:production:config-watcher-sa
```

**生产高危 RBAC 雷区**：千万不要随意授予 `pods/exec`、`secrets` 的 `get/list`、或 `bind`/`escalate`/`impersonate` 权限；更要警惕 `verbs: ["*"]` 或 `resources: ["*"]` 的通配符写法。拿到某命名空间的 `pods: create` 权限，如果同时缺乏 Pod Security 限制，攻击者可以通过挂载宿主机根目录（`hostPath: /`）实现容器逃逸直接接管整台宿主机！

## Pod Security Standards（PSS）容器运行时基线

Kubernetes 1.25 正式移除了旧版 PodSecurityPolicy（PSP），由内置的 **Pod Security Admission（PSA）** 控制器全面接管，无需安装第三方组件即可在 Namespace 标签级别强制推行三大安全标准：

- <strong>`privileged`</strong>：完全放行，仅限系统基础设施命名空间（如 `kube-system`、CNI/CSI）。
- <strong>`baseline`</strong>：阻止已知的容器提权逃逸路径（禁止 `hostNetwork`、`hostPID`、`hostPath`、特权容器 `privileged: true` 和高危 Linux Capabilities）。
- <strong>`restricted`</strong>：生产业务强推标准！在 `baseline` 基础上强制要求非 root 运行（`runAsNonRoot: true`）、禁止提权（`allowPrivilegeEscalation: false`）、丢弃全部 Linux Capabilities（`drop: ["ALL"]`）并启用 `RuntimeDefault` seccomp 配置。

通过给命名空间打标签，可以平滑开启「先审计告警，再强制拦截」的渐进式上线策略：

```bash
# 对业务命名空间强制执行 baseline，同时对 restricted 违规进行告警与审计日志记录
kubectl label namespace production \
  pod-security.kubernetes.io/enforce=baseline \
  pod-security.kubernetes.io/warn=restricted \
  pod-security.kubernetes.io/audit=restricted \
  --overwrite
```

## NetworkPolicy：零信任东西向微隔离

**重要前提检查**：`NetworkPolicy` 仅仅是声明式的防火墙规则对象，**必须由支持网络策略的 CNI 插件执行**（如 **Calico**、**Cilium**、**Antrea**、AWS VPC CNI NetworkPolicy）。如果集群使用的是原生 **Flannel**，创建的 NetworkPolicy 会被静默接受进 etcd，但**完全不会生效**！上线前务必确认底层 CNI 能力并通过真实连通性测试验证。

NetworkPolicy 采用「**未被任何策略选中则默认全放行；一旦被策略选中对应方向（Ingress/Egress），则该方向转为默认全拒绝，仅白名单规则放行**」的语义。

### 生产黄金起点：默认全拒绝 + 放行 CoreDNS + 按需白名单

最经典的线上事故之一是配置了 Egress 默认拒绝后，忘记放行 CoreDNS 的 UDP/TCP 53 端口，导致业务 Pod 瞬间全员域名解析超时！下面是一套完整的零信任策略组合：

```yaml
# 1. 对 production 命名空间全部 Pod 启用 Ingress 与 Egress 默认拒绝，但显式放行 DNS 查询
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: default-deny-all-with-dns
  namespace: production
spec:
  podSelector: {}
  policyTypes:
    - Ingress
    - Egress
  egress:
    # 必须放行前往 kube-system 下 CoreDNS（UDP & TCP 53）的解析流量
    - to:
        - namespaceSelector:
            matchLabels:
              kubernetes.io/metadata.name: kube-system
          podSelector:
            matchLabels:
              k8s-app: kube-dns
      ports:
        - protocol: UDP
          port: 53
        - protocol: TCP
          port: 53
---
# 2. 精确放行：仅允许来自 ingress-nginx 的流量访问 order-api 的 8080 端口，且仅允许 order-api 访问同命名空间的 postgres 5432 端口
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: allow-order-api-flows
  namespace: production
spec:
  podSelector:
    matchLabels:
      app.kubernetes.io/name: order-api
  policyTypes:
    - Ingress
    - Egress
  ingress:
    - from:
        - namespaceSelector:
            matchLabels:
              kubernetes.io/metadata.name: ingress-nginx
          podSelector:
            matchLabels:
              app.kubernetes.io/component: controller
      ports:
        - protocol: TCP
          port: 8080
  egress:
    - to:
        - podSelector:
            matchLabels:
              app.kubernetes.io/name: postgres
      ports:
        - protocol: TCP
          port: 5432
```

> <strong>极其容易写错的 YAML 语法陷阱（AND vs OR）</strong>：
> 在 `ingress.from` 或 `egress.to` 数组中，如果 `namespaceSelector` 和 `podSelector` 前面<strong>只有一个短横线 `-`</strong>（同一个列表项内），它们是 **逻辑与（AND）** 关系（即「来自指定命名空间 **且** 匹配指定标签的 Pod」）；如果写成了<strong>两个短横线 `-`</strong>（拆成了两个列表项），它们会变成 **逻辑或（OR）** 关系，瞬间放行了目标命名空间的全部 Pod **以及** 本命名空间匹配标签的 Pod，造成严重的防火墙漏放！编写完 NetworkPolicy 后务必仔细核对缩进与短横线。
