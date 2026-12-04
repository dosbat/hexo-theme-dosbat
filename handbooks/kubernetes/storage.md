## 理清三类对象

| 对象 | 要解决的问题 |
| --- | --- |
| PV | 集群中可供绑定的持久化存储卷 |
| PVC | 应用提出的存储请求，通常指定容量和访问模式 |
| StorageClass | 约定如何供应存储，包含驱动、回收策略和绑定时机等设置 |

Pod 引用同一命名空间的 PVC，PVC 再绑定到 PV。有默认 StorageClass 时，集群通常可以通过对应驱动动态分配卷。

## 创建练习用声明

保存为 `web-storage.yaml`。示例使用集群默认 StorageClass，要求已有可用的存储供应器。

```yaml
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: web-data
spec:
  accessModes:
    - ReadWriteOnce
  resources:
    requests:
      storage: 1Gi
```

```bash
kubectl apply -f web-storage.yaml -n k8s-lab
kubectl get storageclass
kubectl get pvc web-data -n k8s-lab
kubectl describe pvc web-data -n k8s-lab
```

采用 `WaitForFirstConsumer` 的 StorageClass 会等待有 Pod 使用该声明，再结合调度位置绑定卷。此时单独创建 PVC 后看到 `Pending` 可能符合预期。若已有消费 Pod 仍无法绑定，检查 PVC 事件、访问模式、容量和存储驱动。清理已有数据前先确认 PV 的回收策略及备份位置。

## 选择访问模式和回收策略

`ReadWriteOnce` 表示卷可由单个节点以读写方式挂载，同节点的多个 Pod 在有些情况下仍可访问同一卷。`ReadWriteMany` 面向需要跨节点读写的工作负载，具体支持取决于存储后端。需要每个副本独立存储的 StatefulSet 可用 `volumeClaimTemplates` 为副本生成各自的声明。

回收策略为 `Delete` 时，解除声明后的清理流程可删除底层卷；`Retain` 会保留卷，后续由管理员处置。已有数据的生产卷在回收或迁移前，应按业务要求确认可用备份与恢复方式。
