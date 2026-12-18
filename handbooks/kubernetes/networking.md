## Kubernetes 网络模型与南北向/东西向流量全景

Kubernetes 的网络设计建立在三条不可妥协的底层公理之上：第一，每个 Pod 都拥有集群内唯一且扁平可路由的 IP 地址；第二，任意两个节点上的 Pod 可以不经 NAT 直接互访（东西向通信）；第三，节点上的系统守护进程（如 kubelet）能与本节点所有 Pod 直接通信。这套扁平网络模型由 CNI 插件（Calico、Cilium、Flannel、VPC-CNI 等）在底层实现。

然而，Pod 是临时且易失的——一旦发生重启、驱逐或滚动升级，Pod IP 就会彻底变更。为了让调用方与外部用户始终通过稳定的入口访问服务，Kubernetes 构建了从外部七层入口到集群内四层负载均衡的完整流量链路。

![Kubernetes 南北向与东西向流量全链路](/manual-assets/diagrams/k8s-networking-traffic.svg)

如上图所示，外部用户请求（南北向流量）通常先经过公网 DNS 与云端四层负载均衡（LB），再由集群内七层网关（Ingress Controller 或 Gateway API）根据域名和路径转发至目标后端 `Service` 关联的健康 Pod；而集群内部微服务之间的调用（东西向流量）则通过 CoreDNS 解析出 `Service` 的稳定虚拟 IP（ClusterIP），再经由内核级数据面（iptables / IPVS / Cilium eBPF）直接负载均衡并 DNAT 到具体 Pod IP。

## 五类 Service 抽象与选型对比

`Service` 通过标签选择器（`spec.selector`）动态聚合后端 Pod，屏蔽实例漂移。根据暴露范围和寻址方式，Service 分为五种典型形态：

| Service 类型 | 分配的地址与端口 | 访问范围 | 典型适用场景 | 关键注意事项 |
| --- | --- | --- | --- | --- |
| **ClusterIP**（默认） | 集群内虚拟 VIP | 仅集群内部 Pod/Node 可达 | 绝大多数内部微服务（订单、用户、风控） | ClusterIP 无法被 `ping` 通（仅拦截 TCP/UDP/SCTP 规则） |
| **NodePort** | ClusterIP + 全节点固定端口（默认 `30000-32767`） | 集群外通过 `<任意NodeIP>:<NodePort>` 访问 | 本地测试、无云 LB 的裸金属入口、作为 LoadBalancer 底层跳板 | 端口池易冲突，暴露节点 IP 存在安全面，不推荐直接面向公网 |
| **LoadBalancer** | NodePort + 云厂商自动分配外部 LB 公网/内网 IP | 集群外部直接访问四层 VIP | 非 HTTP 协议暴露（TCP/UDP、gRPC、Ingress Controller 入口） | 每个 LB Service 都会产生独立云账单，HTTP 服务应统一走共享 Ingress |
| **Headless** (`clusterIP: None`) | 不分配 VIP，DNS 直接返回所有健康 Pod 的 A 记录 | 集群内部 | StatefulSet（MySQL/Kafka/Redis Cluster）、客户端自研负载均衡（gRPC） | 依赖 DNS 轮询或按 Pod 域名定向寻址 |
| **ExternalName** | 不分配 VIP，CoreDNS 返回外部域名的 CNAME 记录 | 集群内部 | 将外部托管数据库（如云 RDS）抽象为集群内统一服务名 | 纯 DNS 级重定向，不代理流量且无法改写 TLS SNI 证书主机名 |

## EndpointSlice、数据面转发与源 IP 保留机制

### 为什么用 EndpointSlice 替代传统 Endpoints

早期 Kubernetes 用单个 `Endpoints` 对象存储一个 Service 下的所有后端 Pod IP。当大型服务拥有数千个副本时，哪怕只有一个 Pod 上下线，整个几百 KB 的 `Endpoints` 对象都要重新序列化并推送给全集群所有节点的 `kube-proxy`，极易引发控制面带宽与内存风暴。

现代 Kubernetes 默认使用 **`EndpointSlice`**（每个分片默认最多容纳 100 个端点），单 Pod 变更仅广播对应的小分片，极大提升了万级 Pod 规模下的网络收敛速度，并原生支持 IPv4/IPv6 双栈与拓扑感知路由（Topology Aware Routing）。

### `kube-proxy` 数据面演进：iptables vs IPVS vs Cilium eBPF

1. **iptables**：线性顺序匹配规则，适合中小规模集群（< 1,000 Services）；规则更新为全量原子替换，大规模时 CPU 开销高。
2. **IPVS**：内核哈希表 $O(1)$ 转发，支持丰富调度算法，需宿主机加载 `ip_vs` 内核模块，是中大规模集群的成熟默认方案。
3. **Cilium eBPF（kube-proxy replacement）**：直接在 Linux 内核 Socket 钩子层改写目标地址，跳过冗长的 Netfilter 链路，同时支持 DSR（Direct Server Return）与原生 XDP 抗 DDoS 加速。

### `externalTrafficPolicy: Local` 与客户端真实源 IP 保留

当外部流量通过 `NodePort` 或 `LoadBalancer` 进入集群时，`spec.externalTrafficPolicy` 决定了流量落到宿主机后的二次转发行为：

- **`Cluster`（默认）**：流量进入任意节点后，都会按全局权重均衡转发到集群任意节点上的 Pod。跨节点转发前必须做一次 **SNAT**（源地址伪装成入口节点 IP）以保证回程包路径对称，这会导致**应用层丢失客户端真实 IP**，且多了一跳网络开销。
- **`Local`**：只将流量转发给**本节点上运行的后端 Pod**，不做 SNAT，**完整保留客户端真实源 IP**，且减少一跳延迟。但前提是云端 LB 的健康检查必须探测 `healthCheckNodePort`，自动剔除没有运行目标 Pod 的节点；同时如果 Pod 在节点间分布极不均匀，可能会造成轻微的流量倾斜。

## CoreDNS 内部域名解析与 `ndots:5` 性能优化

Kubernetes 集群内由 `kube-system` 下的 **CoreDNS** 提供全集群 DNS 服务。任何 Service 的完整 FQDN 格式为：

`<service-name>.<namespace>.svc.cluster.local`

如果客户端与服务端位于同一命名空间，可直接简写 `<service-name>`；跨命名空间可简写 `<service-name>.<namespace>`。这背后依赖 kubelet 注入每个容器 `/etc/resolv.conf` 的默认配置：

```ini
# Pod 容器内默认的 /etc/resolv.conf
nameserver 10.96.0.10
search production.svc.cluster.local svc.cluster.local cluster.local
options ndots:5
```

### 生产高频性能坑：`ndots:5` 引发的 DNS 查询放大

`options ndots:5` 意味着：**凡是域名中点号（`.`）少于 5 个的请求，glibc/musl 解析器都会先把它当作内部短域名，依次拼接 `search` 中的全部后缀查询，直到全部返回 NXDOMAIN 后，才最终发起真实的外网域名解析！**

例如，当业务容器请求 `api.stripe.com`（只有 2 个点）时，单次查询会被放大为 4 次（IPv4/IPv6 双栈下更是高达 **8 次**）DNS 请求：
1. `api.stripe.com.production.svc.cluster.local` → NXDOMAIN
2. `api.stripe.com.svc.cluster.local` → NXDOMAIN
3. `api.stripe.com.cluster.local` → NXDOMAIN
4. `api.stripe.com.` → 终于命中真实 IP

高并发外调服务（如支付回调、第三方 LLM API）极易因此打爆 CoreDNS 的 CPU 或触发 Linux 内核 `conntrack` 竞态丢包（表现为偶发 5 秒 DNS 超时）。优化手段非常明确：
- **代码/配置层面**：访问外部域名时在末尾加上根域名点号（如 `api.stripe.com.`），强制跳过 search 拼接。
- **Pod 规格层面**：在 Pod `spec.dnsConfig` 中将 `ndots` 下调为 `2`（此时 `svc.ns` 只有 1 个点仍走 search，而 `api.stripe.com` 有 2 个点直接直连外网解析），并结合节点级 **NodeLocal DNSCache** 消除跨节点 UDP conntrack 争用。

```yaml
# 在高并发外调服务的 Deployment template 中优化 DNS 解析
spec:
  dnsPolicy: ClusterFirst
  dnsConfig:
    options:
      - name: ndots
        value: "2"
      - name: single-request-reopen
```

## 七层外部入口：Ingress、TLS 自动化与 Gateway API 演进

四层 LoadBalancer 无法识别 HTTP Hostname、URL 路径或 TLS 证书。`Ingress` 作为七层路由规范，允许用一个共享的负载均衡入口，按域名和路径把流量分发到集群内几十上百个不同 Service。

![Kubernetes 官方 Ingress 流量路由示意图（源自 Kubernetes 官方文档，CC BY 4.0）](/manual-assets/diagrams/k8s-official-ingress.webp)

如图所示，Ingress 资源本身只是存放在 etcd 中的路由规则清单，必须配合集群内安装的 **Ingress Controller**（如 `ingress-nginx`、Traefik、Envoy Gateway、AWS ALB Controller）才能生效。配合 **cert-manager** 注解，还能自动向 Let's Encrypt 申请并无感续期 HTTPS 证书：

```yaml
# production-ingress.yaml：带 TLS 自动签发、限流与标准路由的 Ingress 配置
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: shop-gateway
  namespace: production
  annotations:
    cert-manager.io/cluster-issuer: letsencrypt-prod
    nginx.ingress.kubernetes.io/ssl-redirect: "true"
    nginx.ingress.kubernetes.io/proxy-body-size: "10m"
    nginx.ingress.kubernetes.io/proxy-read-timeout: "60"
spec:
  ingressClassName: nginx
  tls:
    - hosts:
        - api.example.com
      secretName: api-example-tls
  rules:
    - host: api.example.com
      http:
        paths:
          - path: /v1/orders
            pathType: Prefix
            backend:
              service:
                name: order-api
                port:
                  number: 80
          - path: /v1/users
            pathType: Prefix
            backend:
              service:
                name: user-api
                port:
                  number: 80
```

### 面向未来的标准：Gateway API

传统 `Ingress` 规范过于简陋，导致流量切分、Header 改写、gRPC 路由、超时重试等高级能力全部被迫塞进各家厂商不兼容的 `annotations` 中，且基础设施团队与业务开发团队的权限耦合在同一份 YAML 里。Kubernetes 官方已将 **Gateway API**（GA）确立为下一代流量管理标准，它将职责清晰拆分为三层角色对象：

- **`GatewayClass`**（集群运维管理）：定义底层实现（Envoy / Cilium / Istio / NGINX Gateway Fabric）。
- **`Gateway`**（平台团队管理）：定义监听端口、TLS 证书与允许接入的命名空间边界。
- **`HTTPRoute` / `GRPCRoute`**（业务开发管理）：原生声明按 Header、Query、权重（如 90% v1 / 10% v2 金丝雀）和路径前缀的路由规则，彻底告别繁杂的私有 Annotation。

## 网络连通性排障验证命令

当业务反馈「Service 连不上」或「网关报 502/503」时，按「Service 后端是否为空 → DNS 是否解析正确 → 直连 Pod 是否通畅」三步定位：

```bash
# 1. 第一时间核对 Service 关联的 EndpointSlice（若为空，90% 是标签选择器写错或 Pod 未通过 Readiness 探针）
kubectl -n production get svc,endpointslices -l kubernetes.io/service-name=order-api

# 2. 启动一个临时网络排障容器验证 CoreDNS 解析与 HTTP 响应
kubectl -n production run netdebug --rm -it --restart=Never --image=nicolaka/netshoot -- /bin/sh
# 容器内执行：
#   dig order-api.production.svc.cluster.local +short
#   curl -v --max-time 3 http://order-api:80/healthz/ready

# 3. 核对 Ingress 分配的外部 ADDRESS 以及 Controller 日志中的上游报错
kubectl -n production describe ingress shop-gateway
kubectl -n ingress-nginx logs -l app.kubernetes.io/component=controller --tail=100
```
