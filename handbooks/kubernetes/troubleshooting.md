## 先保留状态和事件

```bash
kubectl get deploy,rs,pod,svc -n k8s-lab -o wide
kubectl get events -n k8s-lab --sort-by=.metadata.creationTimestamp
kubectl describe deployment dosbat-web -n k8s-lab
```

按实际名称将下方的 `POD_NAME` 替换成第一条命令列出的 Pod。多容器 Pod 要用 `-c` 指定出现问题的容器名，示例中为 `web`。

```bash
kubectl describe pod POD_NAME -n k8s-lab
kubectl logs POD_NAME -n k8s-lab -c web --tail=100
kubectl logs POD_NAME -n k8s-lab -c web --previous --tail=100
```

只有容器存在上一次运行实例时才能用 `--previous`。排查多副本服务时，记录异常 Pod 所在节点，并对比同一时段的其他副本。

## 根据现象选择下一步

| 表现 | 先查什么 |
| --- | --- |
| Pending | `FailedScheduling` 事件、节点资源、调度限制、PVC 是否已绑定 |
| ImagePullBackOff | 镜像名和版本、节点访问镜像仓库的能力、镜像拉取凭据 |
| CrashLoopBackOff | 上一次日志、退出原因、挂载配置和存活探针 |
| OOMKilled | 内存限制、使用量趋势和突发负载 |
| Pod 运行但服务不可达 | 就绪状态、Service 标签选择器、EndpointSlice、目标端口和网络策略 |

## 验证修复

按故障路径重复原始请求，观察响应、错误日志、Pod 就绪数和重启计数。记录修复前后的命令输出、变更的配置及回退方式。对服务访问异常，先验证 Pod 或本地端口转发，再验证 Service 与域名，能更快区分应用、服务和入口层问题。

## 示例：发布后出现 503

1. 查看 Deployment 的可用副本数和 Service 的 EndpointSlice。若后端消失，核对 Service 选择器是否还匹配新版本的 Pod 标签。
2. 若标签正确但后端未就绪，查 Pod 事件中是否有 readiness 失败，再核对容器内监听端口和探针路径。
3. 若 Pod 与 Service 正常，检查入口控制器的后端状态和路由规则，同时从集群内部复测 Service。这样可以把应用问题与入口层问题分开。
