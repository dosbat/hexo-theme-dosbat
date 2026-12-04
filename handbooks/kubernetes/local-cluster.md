## 选一个适合练习的集群

| 场景 | 选择 |
| --- | --- |
| 想在个人电脑体验完整 API 和部署流程 | Minikube，可根据本机环境使用容器或虚拟机驱动 |
| 想在 CI 里快速启动测试集群 | kind，用容器模拟 Kubernetes 节点 |
| 想练习多节点安装、升级和恢复 | 在独立虚拟机中按官方 kubeadm 指南搭建 |

本章用 Minikube 的 `dosbat-lab` 配置演示。先按 [Minikube 官方安装说明](https://minikube.sigs.k8s.io/docs/start/) 安装工具，再确认本机的容器或虚拟化驱动可用。已有测试集群的读者可以从 kubectl 章节开始。

## 启动并检查

```bash
minikube start -p dosbat-lab
minikube status -p dosbat-lab
kubectl --context dosbat-lab get nodes
kubectl --context dosbat-lab get pods -n kube-system
```

节点应达到 `Ready`，系统 Pod 通常会看到 DNS 等组件。刚启动时给镜像拉取和初始化留出时间。后面的例子显式使用 `k8s-lab` 命名空间，先通过 kubectl 章节确认当前上下文是这个练习集群。

## 暂停练习

`minikube stop -p dosbat-lab` 停止配置对应的集群。下次使用相同配置名重新启动时，通常可以接着使用原有练习资源。运行维护类命令前，确认实际驱动和节点数符合练习条件，尤其是需要把 Pod 调度到其他节点的场景。
