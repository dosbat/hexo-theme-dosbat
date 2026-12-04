## 为 Pod 提供稳定的服务名

把下面的清单保存为 `service.yaml`。标签选择器需要匹配上一章的 Pod。访问 Service 的 `port` 会转发到后端监听的 `targetPort`。

```yaml
apiVersion: v1
kind: Service
metadata:
  name: dosbat-web
spec:
  type: ClusterIP
  selector:
    app: dosbat-web
  ports:
    - name: http
      port: 80
      targetPort: http
```

```bash
kubectl apply -f service.yaml -n k8s-lab
kubectl get service dosbat-web -n k8s-lab
kubectl get endpointslices -n k8s-lab -l kubernetes.io/service-name=dosbat-web
kubectl port-forward -n k8s-lab service/dosbat-web 8080:80
```

保留端口转发进程，在本机另开终端运行 `curl http://127.0.0.1:8080/`。集群内同一命名空间的应用通常可以用 `dosbat-web` 访问，跨命名空间时可用 `dosbat-web.k8s-lab`。集群完整域名后缀由 DNS 配置决定。

## 根据访问范围选择入口

| 需求 | 可以考虑 |
| --- | --- |
| 集群内访问 | ClusterIP |
| 通过节点端口访问 | NodePort，结合节点网络和防火墙规则 |
| 由平台分配负载均衡入口 | LoadBalancer，集群须有对应实现 |
| 按域名和路径转发 HTTP 流量 | Ingress 或 Gateway API，均须安装相应控制器 |

故障时先核对目标 Pod 标签、就绪状态和 EndpointSlice，再检查应用监听端口、DNS、网络策略和外部控制器。

## 按访问路径分段验证

```bash
kubectl get pods -n k8s-lab -l app=dosbat-web --show-labels
kubectl describe service dosbat-web -n k8s-lab
kubectl get endpointslices -n k8s-lab -l kubernetes.io/service-name=dosbat-web -o yaml
```

EndpointSlice 没有地址时，先查标签；有地址但 `conditions.ready` 为 `false` 时，查 Pod 就绪探针。端口转发成功只能证明存在可接通的后端，集群内访问仍要从实际调用方验证 Service DNS 和网络策略。入口路由再检查 Ingress 或 Gateway 的域名、TLS、路径规则与后端端口。
