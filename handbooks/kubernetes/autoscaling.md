## 先确认指标，再设置伸缩

HorizontalPodAutoscaler（HPA）按观测指标调整 Deployment 等工作负载的副本数。使用 CPU 利用率时，Pod 必须配置 CPU 请求，并且集群要提供资源指标。先应用「资源配额与健康探针」中的资源请求，再检查指标是否能读到。

```bash
kubectl top pods -n k8s-lab
kubectl get deployment dosbat-web -n k8s-lab -o jsonpath='{.spec.template.spec.containers[*].resources.requests.cpu}'
```

保存为 `hpa.yaml`。例子将 CPU 平均利用率目标设为 CPU 请求的 60%，副本范围是 2 到 5。

```yaml
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: dosbat-web
spec:
  scaleTargetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: dosbat-web
  minReplicas: 2
  maxReplicas: 5
  metrics:
    - type: Resource
      resource:
        name: cpu
        target:
          type: Utilization
          averageUtilization: 60
```

```bash
kubectl apply -f hpa.yaml -n k8s-lab
kubectl get hpa dosbat-web -n k8s-lab
kubectl describe hpa dosbat-web -n k8s-lab
```

若目标显示 `<unknown>`，优先核对指标服务、容器 CPU 请求和 HPA 状态条件。启用 HPA 后，日常发布应避免反复在 Deployment 清单中写入固定副本数，交给 HPA 管理这一字段。

## 给维护操作保留可用副本

PodDisruptionBudget（PDB）可以限制节点驱逐等自愿中断。按以下例子，维护驱逐应至少留下一个可用的 `dosbat-web` 副本。PDB 无法阻止节点突然失联或容器崩溃一类的故障。

```yaml
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata:
  name: dosbat-web
spec:
  minAvailable: 1
  selector:
    matchLabels:
      app: dosbat-web
```

执行维护前，可用 `kubectl get pdb -n k8s-lab` 查看当前允许中断的数量。如果整个应用只有一个副本，`minAvailable: 1` 通常会阻止该副本被主动驱逐。详见 [Pod 中断官方说明](https://kubernetes.io/docs/concepts/workloads/pods/disruptions/)。
