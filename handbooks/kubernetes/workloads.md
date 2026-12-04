## 从工作方式选择控制器

| 工作负载 | 适用场景 | 选型时考虑什么 |
| --- | --- | --- |
| Deployment | 无状态 Web/API、消费者 | 副本可互换，通常按同一模板发布 |
| StatefulSet | 需要稳定身份和独立存储的服务 | 副本有稳定序号，常配合持久卷和治理 Service |
| DaemonSet | 日志采集、节点监控和网络组件 | 在满足条件的节点上各运行一个副本 |
| Job | 执行完即结束的离线任务 | 关注成功次数、重试与并发 |
| CronJob | 按计划创建 Job | 关注时区、并发策略及任务是否可重复执行 |

不能仅凭应用名称作选择。例如，数据库依赖外部托管服务时，连接它的 API 仍可用 Deployment。对 StatefulSet，还需要应用本身处理数据一致性、主从关系或故障恢复。

## 运行一个一次性任务

把下面的内容保存为 `job.yaml`，在练习命名空间中创建。

```yaml
apiVersion: batch/v1
kind: Job
metadata:
  name: print-message
spec:
  backoffLimit: 2
  template:
    spec:
      restartPolicy: Never
      containers:
        - name: print
          image: busybox:1.36
          command: ["echo", "Dosbat Kubernetes lab"]
```

```bash
kubectl apply -f job.yaml -n k8s-lab
kubectl wait --for=condition=complete job/print-message -n k8s-lab --timeout=120s
kubectl logs job/print-message -n k8s-lab
```

如需定时执行，将任务模板放进 CronJob 的 `spec.jobTemplate`。用 `timeZone` 明确时间解释，`concurrencyPolicy: Forbid` 可以避免同一个 CronJob 的前后任务重叠。业务任务仍应考虑重复触发和中断恢复。[CronJob 官方说明](https://kubernetes.io/docs/concepts/workloads/controllers/cron-jobs/)
