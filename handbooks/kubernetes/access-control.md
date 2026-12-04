## 身份、API 权限和网络边界

ServiceAccount 为运行在 Pod 中的程序提供身份。RBAC 决定该身份能调用哪些 Kubernetes API。NetworkPolicy 处理 Pod 的网络连通范围。这三层可以各自核验。

- 命名空间内的权限，优先使用 Role 和 RoleBinding。
- ClusterRole 用于描述可复用的规则或集群级对象的权限。命名空间内的 RoleBinding 可以引用 ClusterRole，将其中可适用的权限授予该命名空间。
- 应用无需访问 Kubernetes API 时，可考虑在 Pod 或 ServiceAccount 上设置 `automountServiceAccountToken: false`。

## 给练习身份授予只读权限

将以下清单保存为 `reader.yaml`，用有授权权限的测试身份应用。规则只允许查看练习命名空间的 Pod 状态。

```yaml
apiVersion: v1
kind: ServiceAccount
metadata:
  name: lab-reader
---
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: pod-reader
rules:
  - apiGroups: [""]
    resources: ["pods"]
    verbs: ["get", "list", "watch"]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  name: lab-reader-pods
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: Role
  name: pod-reader
subjects:
  - kind: ServiceAccount
    name: lab-reader
    namespace: k8s-lab
```

```bash
kubectl apply -f reader.yaml -n k8s-lab
kubectl auth can-i list pods -n k8s-lab --as=system:serviceaccount:k8s-lab:lab-reader
kubectl auth can-i delete pods -n k8s-lab --as=system:serviceaccount:k8s-lab:lab-reader
```

`--as` 需要你当前的身份拥有相应模拟权限。以上两项预期分别为 `yes` 和 `no`。若应用报 `Forbidden`，核对请求使用的 ServiceAccount、资源所在命名空间和具体 API 动作。

## 核验网络策略是否生效

集群的网络实现需要支持 NetworkPolicy。引入隔离规则前，先列出 DNS、监控探测、上游访问与出口依赖。验证时选用一个允许访问的 Pod 和一个预期被拒绝的 Pod，分别检查同一端口。多条匹配的策略允许范围会叠加，连接两端均被隔离时，还要同时满足源 Pod 的出口与目标 Pod 的入口规则。[NetworkPolicy 官方说明](https://kubernetes.io/docs/concepts/services-networking/network-policies/)
