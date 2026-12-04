## 写一个可以重复应用的部署清单

将下面的内容保存为 `web.yaml`。Deployment 的 `selector.matchLabels` 与 Pod 模板的标签需要匹配。示例选用公共镜像进行练习，稳定发布时可使用团队已验证的版本或镜像摘要。

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: dosbat-web
spec:
  replicas: 2
  selector:
    matchLabels:
      app: dosbat-web
  template:
    metadata:
      labels:
        app: dosbat-web
    spec:
      containers:
        - name: web
          image: nginx:alpine
          ports:
            - name: http
              containerPort: 80
```

```bash
kubectl apply -f web.yaml -n k8s-lab
kubectl rollout status deployment/dosbat-web -n k8s-lab --timeout=120s
kubectl get pods -n k8s-lab -l app=dosbat-web -o wide
```

## 观察更新与回滚

更新时，把 `web.yaml` 中的镜像替换为已验证的新版本，确认变更后重新应用。修改 Pod 模板会创建新的部署修订，可以用 `rollout status` 观察就绪情况。

```bash
kubectl diff -f web.yaml -n k8s-lab
kubectl apply -f web.yaml -n k8s-lab
kubectl rollout history deployment/dosbat-web -n k8s-lab
```

如果应用异常，并且历史中有可恢复的修订，再执行回滚。请同步把版本库中的配置恢复到同一版本，避免下一次发布把已回滚的变更重新应用。

```bash
kubectl rollout undo deployment/dosbat-web -n k8s-lab
kubectl rollout status deployment/dosbat-web -n k8s-lab --timeout=120s
```

## 控制发布节奏

Deployment 的默认更新方式是滚动更新。`maxSurge` 决定更新期间允许超过期望副本数的数量，`maxUnavailable` 决定允许暂时不可用的副本数。两副本服务可以用 `maxSurge: 1`、`maxUnavailable: 0`，前提是集群还有资源放下额外的副本，且应用具备可靠的 readiness 探针。

发布卡住时，用 `kubectl get rs -n k8s-lab -l app=dosbat-web` 区分新旧 ReplicaSet，再查新 Pod 的调度、镜像和探针。若 Deployment 报 `ProgressDeadlineExceeded`，先确认失败原因；需要回退时使用上一节的回滚流程。
