## 临时存储与持久化存储抽象体系

容器内部的文件系统（OverlayFS 可写层）与容器进程同生共死：一旦容器崩溃重启或被重新调度到其他节点，写入容器本地目录的数据将彻底丢失。因此 Kubernetes 将存储体系划分为两层：

- <strong>临时卷（Ephemeral Volumes）</strong>：如 `emptyDir`（生命周期与 Pod 绑定，随 Pod 销毁而清空，常用于同 Pod 内主容器与 Sidecar 共享临时缓存或日志中转；设置 `medium: Memory` 可基于 tmpfs 运行内存盘）与 `hostPath`（直接挂载宿主机路径，强耦合单台机器，存在安全逃逸风险，生产仅限日志采集器或监控 Agent 等 DaemonSet 使用）。
- <strong>持久化存储体系（PV / PVC / StorageClass / CSI）</strong>：将「底层存储设施如何供应」与「业务应用如何消费容量」彻底解耦，实现跨节点漂移的数据持久化。

![Kubernetes 持久化存储动态供给与 HPA 弹性闭环](/manual-assets/diagrams/k8s-storage-hpa-flow.svg)

如上图左侧存储链路所示，生产环境几乎不再手工预先创建静态 `PersistentVolume`（PV），而是采用基于 **CSI（Container Storage Interface）** 驱动的<strong>动态供给（Dynamic Provisioning）</strong>机制：

1. 集群管理员定义 <strong>`StorageClass`</strong>（描述存储类型、IOPS 性能等级、CSI 驱动名称、绑定模式与回收策略）。
2. 业务开发提交 <strong>`PersistentVolumeClaim`（PVC）</strong>，只需声明所需容量、访问模式与目标 `storageClassName`。
3. 对应的 **CSI Provisioner** 监听到 PVC 后，自动调用底层存储系统 API（如云厂商 EBS/云盘、Ceph RBD/CephFS、NFS CSI）创建真实数据卷、生成对应 `PV` 对象并完成一对一 `Bound` 绑定。
4. 节点上的 **kubelet + CSI Node Driver** 负责将该存储卷挂接（Attach）到 Pod 所在宿主机、格式化文件系统并挂载（Mount）进容器目标路径。

## 四种访问模式（AccessModes）与底层存储选型

PVC 中的 `accessModes` 并非简单的读写开关，它直接受限于底层存储介质的协议能力——**块存储（Block Storage，如云盘、Ceph RBD）只能单点挂载，不能强行声明为多节点读写**：

| AccessMode | 缩写 | 语义说明 | 支持的典型底层存储 | 常见场景 |
| --- | --- | --- | --- | --- |
| **`ReadWriteOnce`** | RWO | 仅允许被**单个节点**以读写方式挂载（同节点上的多个 Pod 可共享） | AWS EBS、阿里云 ESSD、Ceph RBD、Local PV | MySQL、PostgreSQL、Redis、Kafka（配合 StatefulSet） |
| **`ReadOnlyMany`** | ROX | 允许被多个节点同时以**只读**方式挂载 | NFS、CephFS、只读块快照卷 | 共享只读模型权重、静态词库、证书包 |
| **`ReadWriteMany`** | RWX | 允许被**多个节点**同时以读写方式挂载 | NFS、AWS EFS、阿里云 NAS、CephFS、GlusterFS | 多副本共享上传目录、CMS 媒体库、分布式训练共享数据集 |
| **`ReadWriteOncePod`** | RWOP | 严格限制全集群内仅允许被**单个 Pod** 读写挂载（K8s 1.29+ GA） | 新版 CSI 块存储驱动 | 对并发写入零容忍的高敏感单实例核心数据卷 |

## StorageClass 关键参数与跨可用区防死锁机制

### `volumeBindingMode: WaitForFirstConsumer`（生产必选）

默认情况下，`StorageClass` 的 `volumeBindingMode` 为 `Immediate`：只要用户提交了 PVC，CSI 就会立刻随机挑选一个可用区（AZ）创建云盘。这在多可用区集群中极易引发经典的**跨可用区调度死锁**：

> 假设 CSI 提前在 `az-a` 创建了块存储卷，而随后启动的 Pod 因为资源余量、节点亲和性或反亲和性约束，只能被调度到 `az-b` 的节点上。由于云盘无法跨可用区挂载，`kube-scheduler` 会直接拒绝调度，Pod 永远卡死在 `Pending`（报错 `volume node affinity conflict`）。

将 `volumeBindingMode` 设为 <strong>`WaitForFirstConsumer`</strong>（延迟绑定）即可根治该问题：PVC 创建后先保持 `Pending` 不急于建盘；直到真正消费它的 Pod 进入调度流程，调度器综合评估 CPU/内存/拓扑约束选定节点所在的可用区后，再通知 CSI 在**同一个可用区**精准建盘并完成绑定！

### `reclaimPolicy`：`Retain` vs `Delete`

- <strong>`Delete`</strong>（常见默认值）：删除 PVC 时，自动连带删除 PV 以及底层云端磁盘数据。适合开发测试环境或临时工作负载。
- <strong>`Retain`</strong>（生产核心数据强推）：删除 PVC 后，PV 变为 `Released` 状态，**底层真实数据完整保留在存储系统中**，避免手滑 `kubectl delete namespace` 或误删 PVC 导致数据库永久销毁。后续需管理员人工确认备份无误后再手动清理或重新绑定恢复。

```yaml
# production-storageclass.yaml：支持延迟绑定、数据保留与在线扩容的生产级 StorageClass
apiVersion: storage.k8s.io/v1
kind: StorageClass
metadata:
  name: prod-ssd-retain
provisioner: ebs.csi.aws.com     # 替换为实际集群的 CSI 驱动名称，如 diskplugin.csi.alibabacloud.com / rbd.csi.ceph.com
parameters:
  type: gp3
  fsType: ext4
  encrypted: "true"
reclaimPolicy: Retain
volumeBindingMode: WaitForFirstConsumer
# 必须显式开启，后续 PVC 才能直接在线扩容
allowVolumeExpansion: true
```

## 在线卷扩容、快照与集群级灾备

### 零停机在线 PVC 扩容流程

当监控告警某数据库 PVC 使用率超过 80% 时，只要对应的 `StorageClass` 已开启 `allowVolumeExpansion: true` 且 CSI 驱动支持在线扩展，直接调大 PVC 的 `spec.resources.requests.storage` 即可（**注意：Kubernetes 不支持缩容 PVC**）：

```bash
# 1. 将 PVC 容量从 20Gi 在线扩容至 50Gi
kubectl -n data patch pvc data-postgres-0 \
  -p '{"spec":{"resources":{"requests":{"storage":"50Gi"}}}}'

# 2. 持续观察 PVC 的 Conditions（从 Resizing -> FileSystemResizePending -> 完成扩容）
kubectl -n data describe pvc data-postgres-0

# 3. 进入容器核对文件系统 df 容量是否已自动扩展生效
kubectl -n data exec -it postgres-0 -- df -h /var/lib/postgresql/data
```

部分旧版 CSI 驱动在完成底层块设备扩容后，可能出现 `FileSystemResizePending` 状态，此时只需重启一次消费该 PVC 的 Pod，kubelet 便会在重新挂载阶段自动执行 `resize2fs` 或 `xfs_growfs` 完成文件系统扩容。

### VolumeSnapshot 与 Velero 灾备策略

生产级数据保护绝不能只靠「多副本」或 `reclaimPolicy: Retain`——误删表（`DROP TABLE`）或勒索软件加密会瞬间同步到所有副本。必须结合两层灾备机制：
1. **CSI VolumeSnapshot**：通过声明式 `VolumeSnapshot` 对象调用底层存储拍下秒级写时复制（CoW）快照，用于变更前秒级回档或快速克隆出带真实数据的预发环境测试库。
2. **Velero 跨区域备份**：定期将命名空间的全部 Kubernetes YAML 元数据连同 CSI 快照（或文件级 Kopia/Restic 增量备份）推送至异地对象存储（S3/OSS），实现整集群毁灭级的灾备重建（DR）能力。

## 常见存储故障排查手册

### 故障一：PVC 长时间卡在 `Pending`

依次检查三个环节：
1. `kubectl describe pvc <name> -n <ns>`：若提示 `waiting for a volume to be created` 且无后续事件，检查 CSI Controller Pod 是否正常运行；若提示 `waiting for first consumer to be created before binding`，属于 `WaitForFirstConsumer` 的**正常等待状态**，创建引用它的 Pod 后会自动绑定。
2. 核对 `storageClassName` 是否拼写正确，或集群内是否存在标注了 `storageclass.kubernetes.io/is-default-class: "true"` 的默认 StorageClass。
3. 检查底层云账号配额是否耗尽（如云盘数量或容量达到上限）。

### 故障二：`Multi-Attach error for volume`（RWO 卷多节点挂载冲突）

这是生产中最棘手的存储告警之一：当使用 `RWO` 卷的 Deployment 执行默认 `RollingUpdate`（`maxSurge: 1`），或者旧节点突然断网失联（Node `NotReady`）时，新 Pod 被调度到了另一台节点，试图挂载仍被旧节点占用的块存储，触发 `Multi-Attach error`。

**根治与应急处理**：
- **架构层面**：挂载 `RWO` 卷的单副本 Deployment 必须将发布策略改为 `strategy.type: Recreate`（先销毁旧 Pod 卸载卷，再起新 Pod）；多副本有状态应用必须改用 `StatefulSet`。
- **故障应急**：若旧节点彻底宕机卡死导致 `VolumeAttachment` 无法自动解绑，在确认旧节点已断电隔离（防止脑裂写坏文件系统）后，可通过以下命令核查并清理残留挂载对象：

```bash
# 查看卷当前的挂载归属关系与节点挂载状态
kubectl get volumeattachments -o wide
kubectl describe volumeattachment <va-name>

# 排查节点上 CSI 挂载报错日志
kubectl -n kube-system logs -l app=ebs-csi-controller -c csi-attacher --tail=100
```
