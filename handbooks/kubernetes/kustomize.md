## 共享原始清单

当测试环境和正式环境只在镜像、资源或副本数上不同，可以保留一份基础清单，再用覆盖目录表达差异。以下示例沿用 Deployment 和 Service 章节中的 YAML。

```text
app/
├── base/
│   ├── kustomization.yaml
│   ├── web.yaml
│   └── service.yaml
└── overlays/
    └── lab/
        ├── kustomization.yaml
        └── replicas.yaml
```

`base/kustomization.yaml`：

```yaml
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
resources:
  - web.yaml
  - service.yaml
```

`overlays/lab/kustomization.yaml`：

```yaml
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
namespace: k8s-lab
resources:
  - ../../base
patches:
  - path: replicas.yaml
```

`overlays/lab/replicas.yaml`：

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: dosbat-web
spec:
  replicas: 2
```

## 构建、对比、应用

在 `app/` 目录执行如下命令。先看渲染结果，再与集群中的对象对比。看到预期差异后再应用。

```bash
kubectl kustomize overlays/lab
kubectl diff -k overlays/lab
kubectl apply -k overlays/lab
kubectl rollout status deployment/dosbat-web -n k8s-lab
```

`kubectl diff` 以退出码 1 表示有差异，CI 可以区分它和运行错误。若已经启用 HPA，覆盖清单也应避免固定副本数。敏感值通过集群的密钥流程注入，提交前检查渲染输出和版本库差异。
