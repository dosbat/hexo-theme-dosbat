## 先看当前上下文

`kubectl` 按 kubeconfig 的当前上下文选择集群、用户和默认命名空间。本手册的写入命令用于你有权限的练习集群。执行前看一眼上下文名称和 API 地址。

```bash
kubectl config current-context
kubectl config get-contexts
kubectl cluster-info
kubectl version
```

如果第一条返回的上下文与你预期不同，先用 `kubectl --context <练习上下文> ...` 进行显式指定，或切换到对应上下文。后续示例用 `-n k8s-lab` 显式选择命名空间。

## 准备练习空间

首次运行时创建命名空间，并确认当前身份能部署应用。若命名空间已经存在，可直接运行检查命令。

```bash
kubectl create namespace k8s-lab
kubectl auth can-i create deployments -n k8s-lab
kubectl auth can-i create services -n k8s-lab
kubectl get deploy,pod,svc -n k8s-lab
```

## 查状态与核对清单

```bash
kubectl get pods -n k8s-lab -o wide
kubectl explain deployment.spec.template.spec.containers
kubectl apply --dry-run=server -f web.yaml -n k8s-lab
```

`get` 适合快速看列表，`describe` 适合看单个对象的条件和事件，`-o yaml` 适合核对实际字段。最后一条命令中的 `web.yaml` 是下一章给出的部署清单，服务端演练会验证 API 请求而无需实际创建对象。

## 缩小查询范围

```bash
kubectl get pods -n k8s-lab -l app=dosbat-web --show-labels
kubectl get pods -n k8s-lab --field-selector=status.phase=Pending
kubectl events -n k8s-lab --for=deployment/dosbat-web
```

`-l` 筛选标签，`--field-selector` 筛选资源支持的字段，`--for` 聚焦与指定对象相关的事件。发布失败时，先看 Deployment 和 ReplicaSet 是否成功创建 Pod，再检查实际 Pod 的事件；部署事件不一定会列出节点上的镜像或探针错误。
