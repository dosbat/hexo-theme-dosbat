## 为什么需要容器编排与声明式架构

单机运行 Docker 解决的是「构建一次、随处运行」的交付一致性问题，但当服务扩展到数十台宿主机、数百个容器实例时，运维复杂度会迅速超越人工脚本的处理极限：宿主机宕机后如何跨节点自动拉起容器、滚动发布时如何确保零停机、微服务之间如何做服务发现与负载均衡、配置与密钥如何安全下发。Kubernetes（简称 K8s）的本质是一个**以 API 为中心的分布式状态机与资源调度系统**，其最核心的设计哲学是<strong>声明式配置（Declarative）</strong>与<strong>控制循环（Reconciliation Loop）</strong>。

在命令式运维中，操作者需要编写步骤脚本（如「先停 A、再拉镜像、再起 B」），一旦脚本中途失败，系统就会处于半残状态且难以回退。在 Kubernetes 中，用户只需通过 YAML 向集群提交期望状态（`spec`），集群内各控制器会持续监听实际状态（`status`），并在两者出现偏差时自动执行收敛动作。即便控制器自身重启或网络短暂抖动，只要控制循环重新运行，系统最终依然会向目标状态收敛，这种特性称为<strong>最终一致性（Eventual Consistency）</strong>与<strong>水平触发（Level-Triggered）</strong>。

![Kubernetes 集群核心组件官方架构图（源自 Kubernetes 官方文档，CC BY 4.0）](/manual-assets/diagrams/k8s-official-components.webp)

如上图所示，一个标准的 Kubernetes 集群由<strong>控制平面（Control Plane）</strong>与<strong>工作节点（Worker Node）</strong>两大部分组成。控制平面负责全局决策、状态持久化与集群编排；工作节点负责实际运行业务容器并上报节点与 Pod 健康状态。生产环境通常至少部署 3 个控制平面节点以实现高可用。

## 控制平面核心组件与协作机制

控制平面内的所有组件均**不直接相互通信**，而是统一通过 `kube-apiserver` 进行读写与事件监听（List-Watch 机制），这种星型拓扑极大降低了组件间的耦合度，也让权限校验、审计日志与准入控制可以集中在唯一入口完成。

### kube-apiserver：集群唯一入口与状态总线

`kube-apiserver` 是无状态组件，可以水平扩展并挂载在四层负载均衡器（如 HAProxy、Keepalived 或云厂商 NLB）之后。任何一次 `kubectl` 请求或内部组件的状态上报，都要依次经过以下处理流水线：

1. <strong>认证（Authentication）</strong>：验证请求者身份（X.509 客户端证书、Bearer Token、OIDC 或 ServiceAccount JWT）。
2. <strong>鉴权（Authorization）</strong>：通常由 RBAC 模块判断该身份是否对目标资源（Group/Version/Resource）具备对应动词（get/list/watch/create/patch 等）权限。
3. <strong>准入控制（Admission Control）</strong>：先执行变更型准入（Mutating Webhook，如注入 Sidecar 或设置默认 StorageClass），再执行校验型准入（Validating Webhook，如 Pod Security Admission 拒绝特权容器）。
4. **持久化与广播**：通过 Schema 校验后将数据写入 etcd，并基于 `resourceVersion` 触发 Watch 事件推送给各订阅方。

### etcd：基于 Raft 的强一致分布式键值存储

etcd 存储了集群中所有的配置对象与运行时元数据，是整个控制平面中唯一的有状态核心。它基于 **Raft 共识算法**保证数据的强一致性，要求集群节点数为奇数（通常为 3 或 5 个）：在 3 节点集群中，最多允许 1 个节点故障（法定人数 Quorum = $\lfloor N/2 \rfloor + 1 = 2$）；5 节点集群最多允许 2 个节点故障。

工程实践中，etcd 对<strong>磁盘顺序写延迟（fsync latency）</strong>和**节点间网络 RTT**极其敏感。若底层使用普通机械硬盘或共享高负载存储，WAL 日志落盘延迟超过心跳阈值，会触发频繁的 Leader Election，进而导致整个集群 API 不可用。因此生产环境必须为 etcd 配备独立 NVMe/SSD 磁盘，并定期执行快照备份。

### kube-scheduler：两阶段调度引擎

当一个新的 Pod 被创建且 `spec.nodeName` 为空时，`kube-scheduler` 通过 Watch 捕获到该 Pod，并按照调度框架（Scheduling Framework）执行两阶段决策：

- <strong>过滤阶段（Filter / Predicates）</strong>：剔除所有不满足硬性条件的节点，例如可用 CPU/内存不足、端口冲突、节点存在未容忍的污点（Taint）、不满足 `nodeSelector` 或硬亲和性（`requiredDuringSchedulingIgnoredDuringExecution`）、挂载卷可用区不匹配等。
- <strong>打分阶段（Score / Priorities）</strong>：对通过过滤的候选节点按权重打分，例如优先选择资源碎片更少或负载更均衡的节点（`NodeResourcesBalancedAllocation`）、优先分散到不同拓扑域（`PodTopologySpread`）或已缓存目标镜像的节点（`ImageLocality`）。

最终调度器仅将最高分节点的名称通过 Binding 请求写回 `kube-apiserver`，**调度器本身并不启动容器**。

### kube-controller-manager 与 cloud-controller-manager

`kube-controller-manager` 是一个包含数十个内置控制器的单一二进制进程，包括 Deployment Controller、ReplicaSet Controller、Node Controller、EndpointSlice Controller、Job Controller、ServiceAccount Token Controller 等。每个控制器都维护着自己的 Informer 缓存与工作队列（WorkQueue），通过多实例 + Lease 锁选举（Leader Election）实现主备高可用。

`cloud-controller-manager`（CCM）则负责解耦 Kubernetes 核心代码与具体云厂商 API（AWS、阿里云、GCP 等）。它内置 Node Controller（查询云主机是否被删除以清理 NotReady 节点）、Route Controller（配置 VPC 路由表）与 Service Controller（为 `type: LoadBalancer` 自动创建云端负载均衡器）。自建裸金属集群通常不运行 CCM，而是用 MetalLB 等方案替代 LoadBalancer 能力。

## 工作节点组件与容器运行时

工作节点是业务容器的宿主，核心由三个守护进程协作构成：

| 组件 | 运行位置 | 核心职责 | 故障时的典型表现 |
| --- | --- | --- | --- |
| `kubelet` | 每个节点（systemd 托管） | 监听分配到本节点的 Pod，调用 CRI/CNI/CSI 创建沙箱与容器，执行健康探针并上报状态 | 节点变为 `NotReady`，已有容器继续运行但新 Pod 无法启动或状态冻结 |
| `containerd`（CRI） | 每个节点（systemd 托管） | 负责镜像拉取解压、容器生命周期管理与底层 OCI 运行时（runc）调用 | Pod 卡在 `ContainerCreating`，`crictl ps` 超时或报错 |
| `kube-proxy` | 每个节点（DaemonSet 运行） | 监听 Service 与 EndpointSlice 变化，维护宿主机网络转发规则 | ClusterIP/NodePort 无法连通，但直接访问 Pod IP 正常 |

### kubelet 与 CRI/CNI/CSI 扩展接口

Kubernetes 1.24 正式移除了内置的 `dockershim`，现代集群统一通过 **CRI（Container Runtime Interface）** 协议（基于 gRPC）与符合标准的容器运行时（主流为 `containerd` 或 `CRI-O`）交互。启动一个 Pod 时，`kubelet` 会依次完成以下编排：

1. 调用 CRI 创建 **Pod Sandbox**（即常见的 `pause` 容器），由它率先建立独立的 Linux Network Namespace、IPC Namespace 与 UTS Namespace，并占据该 Pod 的 IP 地址。
2. 调用 **CNI（Container Network Interface）** 插件（如 Calico、Cilium、Flannel），为该 Network Namespace 创建虚拟网卡对（veth pair）、分配集群内唯一 IP 并配置宿主机路由或 eBPF 规则。
3. 若 Pod 声明了持久化卷，调用 **CSI（Container Storage Interface）** 驱动将块存储或文件存储挂载至宿主机目录，再绑定挂载（bind mount）进容器。
4. 按顺序启动所有 Init Container，全部退出码为 0 后再并行拉起业务容器，且所有业务容器共享 `pause` 容器的网络栈（因此同 Pod 内不同容器可直接通过 `localhost` 通信）。

### kube-proxy 的三种数据面模式

`kube-proxy` 并不作为用户态代理转发每一个数据包（早期的 userspace 模式早已废弃），而是作为规则同步器将 Service 抽象映射为内核级转发规则：

- **iptables 模式**：为每个 Service 生成 `KUBE-SVC-*` 链，并用统计概率模块（`--mode random --probability`）随机分摊到后端 `KUBE-SEP-*` 链。当集群 Service 超过 5,000 个时，线性链遍历与全量规则刷新（`iptables-restore`）会显著抬高延迟与 CPU 消耗。
- **IPVS 模式**：基于 Linux 内核哈希表实现 $O(1)$ 查找复杂度，支持轮询（rr）、最少连接（lc）、源地址哈希（sh）等算法，适合大规模生产集群。
- **eBPF 无 kube-proxy 模式**：以 Cilium 为代表的新一代 CNI 直接在 Socket 层（`connect`/`sendmsg` 钩子）和 XDP/TC 层拦截并改写目标地址，彻底绕过 Netfilter/iptables 协议栈，在大规模高并发场景下延迟最低、吞吐最高。

## 核心对象模型与级联控制链路

理解 Kubernetes 的对象层级，最好的方式是从一次标准的 Web 服务发布追踪其对象关联链：`Deployment → ReplicaSet → Pod ← Service`。

| 核心对象 | 抽象层次 | 生命周期特性 | 生产中的核心职责 |
| --- | --- | --- | --- |
| `Pod` | 最小调度与运行单元 | 临时且易失（Ephemeral），重建后 IP 必变 | 封装紧密耦合的主容器与辅助 Sidecar 容器，共享网络与存储卷 |
| `ReplicaSet` | 副本数量维持器 | 通常由 Deployment 自动创建与管理 | 通过标签选择器确保集群中始终运行指定数量的 Pod 副本 |
| `Deployment` | 无状态应用发布控制器 | 长期稳定存在 | 管理多版本 ReplicaSet，实现声明式滚动更新、暂停与一键回滚 |
| `Service` | 稳定虚拟网络入口 | 独立于 Pod 生命周期，拥有固定 ClusterIP 与 DNS | 通过标签动态追踪健康 Pod 列表（EndpointSlice），屏蔽后端 IP 漂移 |

生产环境中**永远不要直接裸建（Naked）Pod**：裸 Pod 所在节点宕机后，没有任何控制器会将其重新调度到健康节点。即便只需要运行 1 个实例，也应该封装在 `Deployment`（`replicas: 1`）或 `StatefulSet` 中。

## 一次 Pod 创建的端到端控制循环

为了把上述组件串联成完整的工程心智模型，可以追踪执行 `kubectl apply -f web-deploy.yaml` 之后集群内部在毫秒级发生的事件链：

```text
kubectl apply
  │ (HTTPS POST Deployment)
  ▼
kube-apiserver ──▶ 认证/RBAC/准入校验 ──▶ 写入 etcd (Deployment)
  │ (Watch Event)
  ▼
Deployment Controller ──▶ 创建对应版本的 ReplicaSet ──▶ 写回 apiserver/etcd
  │ (Watch Event)
  ▼
ReplicaSet Controller ──▶ 发现实际副本 0 < 期望副本 3 ──▶ 创建 3 个待调度 Pod (nodeName="")
  │ (Watch Event)
  ▼
kube-scheduler ──▶ Filter(过滤) + Score(打分) ──▶ 绑定 Pod.spec.nodeName = worker-01
  │ (Watch Event: nodeName == 本节点)
  ▼
worker-01 kubelet ──▶ CRI(containerd) + CNI(分配IP) + CSI(挂卷) ──▶ 启动容器并上报 Status=Running
  │ (Watch Event: Pod Ready=True)
  ▼
EndpointSlice Controller ──▶ 将 Pod IP 加入 Service 后端列表 ──▶ kube-proxy 更新内核转发规则
```

## 集群状态与组件健康巡检命令

接手任何一个新的 Kubernetes 集群时，应首先通过以下命令核验控制平面、节点运行时与核心对象状态：

```bash
# 1. 查看集群接入点与控制平面健康端点（新版推荐用 /readyz 替代已废弃的 componentstatuses）
kubectl cluster-info
kubectl get --raw='/readyz?verbose'

# 2. 查看节点列表、角色、版本、内部 IP、内核版本与容器运行时版本
kubectl get nodes -o wide

# 3. 查看 kube-system 命名空间下所有控制平面静态 Pod 与核心网络插件状态
kubectl get pods -n kube-system -o wide

# 4. 检查 API 服务器支持的资源类型、缩写及所属 API Group（排错与写 YAML 必备）
kubectl api-resources --sort-by=name | head -n 30
```

如果执行 `kubectl get pods -n kube-system` 时发现控制平面组件名称带有节点名后缀（如 `kube-apiserver-master-01`），说明它是通过 `kubeadm` 以 **Static Pod** 方式托管的：这类 Pod 的 YAML 清单存放在控制平面节点的 `/etc/kubernetes/manifests/` 目录下，由本地 `kubelet` 直接监听目录变动并拉起，即便 `kube-apiserver` 本身挂掉，本地 `kubelet` 也能将它自动恢复。

## 生产常见认知误区与架构建议

1. **误把控制平面当工作节点混跑业务**：默认情况下控制平面节点带有 `node-role.kubernetes.io/control-plane:NoSchedule` 污点。切勿在生产环境移除该污点来省机器成本——一旦业务容器发生内存泄漏或磁盘 I/O 暴涨，会直接拖垮同节点的 etcd 和 `kube-apiserver`，引发雪崩。
2. **忽略对象元数据中的 `resourceVersion` 乐观锁**：Kubernetes 不采用分布式悲观锁，当两个控制器同时修改同一个对象时，后者会收到 `409 Conflict` 错误。编写自定义 Operator 或自动化脚本时，应优先使用 `kubectl patch` 或 Server-Side Apply，而不是读取全量 JSON 后暴力 `PUT` 覆盖。
3. **跨机房部署单一控制平面**：etcd 的 Raft 心跳对跨地域高延迟链路极不友好。多地域容灾应采用「每个区域独立集群 + 全局流量调度（GSLB）或 Multi-Cluster 联邦」架构，而非把 3 个 etcd 节点横跨三个高延迟数据中心部署。
