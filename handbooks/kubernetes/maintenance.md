## 节点维护的核心目标与标准操作顺序

在 Kubernetes 生产集群的长期运行中，底层宿主机难免需要执行硬件更换、Linux 内核安全补丁升级、容器运行时（`containerd`）或 `kubelet` 版本升级、磁盘扩容等维护动作。直接粗暴重启宿主机（`reboot`）虽然最终也会触发控制器重建 Pod，但会造成**长达 5 分钟的节点失联检测窗口**（`pod-eviction-timeout`），期间落在故障节点上的所有在线请求持续黑洞超时，有状态服务还可能触发存储挂载死锁或数据损坏。

规范的零停机节点维护必须严格遵循「**五步闭环顺序**」：

1. **维护前全面盘点（Audit）**：排查集群余量、单副本负载、本地临时存储、PDB 阻断风险及有状态主从状态。
2. **标记不可调度（Cordon）**：阻止新 Pod 继续落入待维护节点。
3. **安全驱逐现有负载（Drain）**：遵守优雅停机与 PDB 规则，有序将业务 Pod 迁移至其他健康节点。
4. **执行底层维护与升级**：完成系统补丁、内核重启或 `kubelet`/`containerd` 升级（若涉及控制平面，操作前必做 etcd 快照）。
5. **恢复调度与业务复核（Uncordon & Verify）**：确认节点 `Ready` 后开放调度，核验系统组件与业务指标正常。

## 第一步：维护前高风险对象盘点清单

在敲下 `kubectl drain` 之前，务必先摸清待维护节点（假设为 `worker-03`）上跑着哪些「刺头」工作负载：

| 检查项 | 潜在风险 | 排查命令 / 应对预案 |
| --- | --- | --- |
| **集群剩余资源容量** | 剩余节点 CPU/内存不足，被驱逐的 Pod 陷入 `Pending` 导致业务降级 | `kubectl top nodes` + 检查所有节点 `Allocatable` 余量，必要时先扩容 1 台新节点 |
| **裸 Pod（无控制器托管）** | 驱逐后永久消失，**不会自动重建** | `drain` 默认会拒绝驱逐裸 Pod，需提前确认其用途或迁移为 Deployment |
| **单副本或严格 PDB 服务** | `ALLOWED DISRUPTIONS == 0` 导致 `drain` 无限期卡死，或单副本迁移瞬间中断服务 | 提前临时扩容至 2 副本并确认分布到其他节点；核查 `kubectl get pdb -A` |
| **使用 `emptyDir` / Local PV 的 Pod** | `emptyDir` 数据随驱逐清空；Local PV 强绑定本机磁盘，重建后无法跨节点挂载 | 确认 `emptyDir` 仅为可丢弃缓存；有状态数据库先做主从切主（Failover）再下线旧主节点 |
| **DaemonSet Pod** | 属于节点级守护进程，删掉也会立刻被 DaemonSet 控制器原地重建 | 驱逐时必须附加 `--ignore-daemonsets` |

```bash
# 盘点目标节点上运行的所有非系统业务 Pod，清晰展示其控制器归属与所在命名空间
kubectl get pods --all-namespaces --field-selector spec.nodeName=worker-03 \
  -o custom-columns=NS:.metadata.namespace,NAME:.metadata.name,STATUS:.status.phase,OWNER:.metadata.ownerReferences[0].kind

# 检查全集群 PDB 是否存在 ALLOWED DISRUPTIONS = 0 的阻断项
kubectl get pdb -A
```

## 第二步与第三步：执行 `cordon` 与安全 `drain`

`kubectl cordon` 会在目标节点上写入 `spec.unschedulable: true`（同时自动添加 `node.kubernetes.io/unschedulable:NoSchedule` 污点），仅拦截新 Pod 调度，不影响当前存量 Pod。随后执行 `kubectl drain`（其内部也会自动先执行 cordon），通过 **Eviction API**（而非直接暴力的 `delete`）优雅驱逐 Pod，从而严格尊重每个应用的 `preStop`、`terminationGracePeriodSeconds` 和 `PodDisruptionBudget`：

```bash
# 1. 显式封锁节点，禁止新负载落入
kubectl cordon worker-03
kubectl get node worker-03   # 状态变为 Ready,SchedulingDisabled

# 2. 安全驱逐节点上的业务 Pod（建议设置合理超时时间，避免长时间无人值守挂起）
kubectl drain worker-03 \
  --ignore-daemonsets \
  --delete-emptydir-data \
  --grace-period=60 \
  --timeout=10m
```

### 当 `kubectl drain` 卡死时的标准排查与处置 SOP

生产中最常遇到 `drain` 反复刷屏报错 `error when evicting pods/"xxx": Cannot evict pod as it would violate the pod's disruption budget.`，切忌不加思考直接加 `--force` 或 `--disable-eviction`（后者会绕过 PDB 强杀 Pod，直接造成线上事故！）。应按以下顺序冷静排查：

1. **查看目标应用的新副本为何没 Ready**：往往是因为集群资源不足（新 Pod `Pending`）、镜像仓库故障（`ImagePullBackOff`）或反亲和性约束过严，导致新副本无法拉起，从而触发 PDB 保护机制阻止旧副本被驱逐。
   ```bash
   kubectl -n <ns> get pods -l app=<app-name> -o wide
   kubectl -n <ns> describe pod <pending-or-unready-pod>
   ```
2. **确认是否是单副本误配了 PDB**：如果该应用本身只有 1 个副本且配了 `minAvailable: 1`，先将其临时扩容到 2 副本（新副本会在其他健康节点启动 Ready），此时 PDB 的允许中断数变为 1，`drain` 会自动顺利继续；维护完成后再缩回原副本数。
3. **确认是否有僵尸 Pod 或不可恢复的异常 Pod**：若某 Pod 本身早已处于 `CrashLoopBackOff` 且无法提供服务，可在通知对应业务负责人后，手动单独删除该异常 Pod 解除阻塞。

## 第四步：节点升级顺序与控制平面 etcd 快照保护

### 控制平面维护前的黄金铁律：先做 etcd 快照！

如果待维护的是 **Control Plane 节点**（例如升级集群大版本或修复系统内核），操作前必须对 etcd 做一次完整的一致性快照并验证快照完整性，且每次只维护 **1 个**控制平面节点（3 节点集群中始终保持至少 2 个控制面节点在线满足 Raft 法定人数）：

```bash
# 在控制平面节点上执行 etcd 热快照（不中断集群服务）
ETCDCTL_API=3 etcdctl snapshot save /var/backups/etcd-pre-maint-$(date +%Y%m%d-%H%M).db \
  --endpoints=https://127.0.0.1:2379 \
  --cacert=/etc/kubernetes/pki/etcd/ca.crt \
  --cert=/etc/kubernetes/pki/etcd/server.crt \
  --key=/etc/kubernetes/pki/etcd/server.key

# 务必校验快照文件的哈希与元数据是否完好（并将快照同步拷贝至异地对象存储）
ETCDCTL_API=3 etcdctl snapshot status /var/backups/etcd-pre-maint-*.db --write-out=table
```

### 节点与组件标准升级顺序（基于 `kubeadm`）

Kubernetes 严格遵循版本偏差策略（Version Skew Policy）：**绝不允许跳过次版本号跨级升级**（例如必须 `1.29 → 1.30 → 1.31`，禁止 `1.29 → 1.31`），且 **控制平面版本必须始终大于等于工作节点 `kubelet` 版本**（最多允许领先 3 个次版本）。单台工作节点的标准维护升级步骤如下：

```bash
# 1. 确认节点已 drain 完成，在 worker-03 宿主机上执行系统补丁或组件升级
sudo apt-get update
sudo apt-mark unhold kubeadm kubelet kubectl
sudo apt-get install -y kubeadm=1.31.2-1.1 kubelet=1.31.2-1.1 kubectl=1.31.2-1.1
sudo apt-mark hold kubeadm kubelet kubectl

# 2. 更新本节点 kubelet 配置（升级集群版本时执行）
sudo kubeadm upgrade node

# 3. 重启 kubelet 守护进程（若升级了 Linux 内核则执行 sudo reboot）
sudo systemctl daemon-reload
sudo systemctl restart kubelet
sudo systemctl status kubelet --no-pager
```

## 第五步：恢复调度（`uncordon`）与维护后复核

维护或重启完毕后，不要急着立刻 `uncordon`，先确认该节点已经重新与 `kube-apiserver` 建立心跳，且 DaemonSet 组件（CNI 网络插件、kube-proxy、日志与监控 Agent）全部恢复 `Running`：

```bash
# 1. 核对节点版本与 Ready 状态（此时应仍显示 SchedulingDisabled）
kubectl get node worker-03 -o wide

# 2. 核对运行在 worker-03 上的核心 DaemonSet Pod（CNI、kube-proxy 等）均已 Ready
kubectl get pods -A --field-selector spec.nodeName=worker-03

# 3. 解除封锁，恢复该节点接收新 Pod 调度
kubectl uncordon worker-03

# 4. 最终核验全集群无异常 Pod 或未绑定 PVC
kubectl get nodes
kubectl get pods -A --field-selector=status.phase!=Running,status.phase!=Succeeded
```

> **运维经验提示**：`kubectl uncordon` 恢复调度后，之前已经迁移到其他健康节点上正常运行的业务 Pod **不会**自动搬回 `worker-03`（Kubernetes 调度器仅在 Pod 创建时运行，不会主动重新平衡存量 Pod）。如果维护完多台节点后发现各节点负载严重倾斜，可以在业务低峰期借助开源工具 **Descheduler** 或对大副本无状态服务执行一次平滑的 `kubectl rollout restart` 促使负载重新均匀打散。
