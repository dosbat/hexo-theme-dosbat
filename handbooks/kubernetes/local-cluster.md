## 本地练习集群方案选型对比

在真正接触生产级多节点集群之前，搭建一套可随时重建、隔离干净且贴近真实多节点拓扑的本地 Kubernetes 环境，是学习编排机制、验证 Helm/Kustomize 清单和编写 CI 集成测试的最高效方式。目前主流的本地集群工具各有侧重，选型应结合宿主机资源、是否需要模拟多节点调度以及是否依赖 Docker Desktop。

| 工具 | 底层架构 | 启动耗时 | 内存占用（单节点） | 多节点支持 | 适用场景与核心优势 |
| --- | --- | --- | --- | --- | --- |
| **Minikube** | Docker 容器 / VM（HyperKit、QEMU、WSL2） | 40–90 秒 | 1.5–2.5 GB | 支持（`--nodes`） | 插件生态最全（`addons enable` 一键开 ingress、metrics-server、dashboard），最适合系统化学习 |
| **kind** (Kubernetes IN Docker) | 将完整 K8s 节点运行在 Docker 容器中 | 25–45 秒 | 0.8–1.5 GB | 原生极佳（YAML 定义拓扑） | Kubernetes 官方自测工具，轻量、启动极快，最适合模拟多节点调度、污点亲和性与 CI 流水线 |
| **k3d** | 将轻量发行版 k3s 打包进 Docker 容器 | 15–30 秒 | 0.4–0.8 GB | 原生极佳 | 资源占用最低，自带 Traefik Ingress 与 ServiceLB，适合低配笔记本或边缘计算验证 |
| **Docker Desktop K8s** | 内置单节点集群（绑定桌面客户端） | 60+ 秒 | 2–4 GB | 不支持 | 开箱即用无需额外 CLI，但不可控版本、不支持多节点、难以多集群隔离，仅适合基础体验 |

如果目标是**完整覆盖本手册的绝大多数实验（包含节点驱逐、污点调度、Ingress 与 HPA）**，建议优先选择 **kind** 或 **Minikube（Docker 驱动 + 多节点模式）**。二者均支持将本地构建的镜像直接注入集群节点，无需推送到远程仓库。

## 方案一：使用 kind 搭建声明式多节点集群

`kind` 的最大工程价值在于**集群本身也可以声明式配置**。通过一份 YAML 即可精确复现「1 个控制平面 + 2 个工作节点」、配置宿主机端口映射（用于 Ingress 访问）以及给工作节点预置标签。

### 编写多节点集群配置文件

新建 `kind-multi-node.yaml`，重点包含端口映射与国内网络环境下常见的镜像加速配置挂载说明：

```yaml
# kind-multi-node.yaml
kind: Cluster
apiVersion: kind.x-k8s.io/v1alpha4
name: lab-k8s
networking:
  # 指定独立的 Pod 与 Service 网段，避免与公司 VPN 或局域网冲突
  podSubnet: "10.244.0.0/16"
  serviceSubnet: "10.96.0.0/16"
nodes:
  - role: control-plane
    kubeadmConfigPatches:
      - |
        kind: InitConfiguration
        nodeRegistration:
          kubeletExtraArgs:
            node-labels: "ingress-ready=true"
    # 将控制平面节点上的 80/443 映射到宿主机 8080/8443，供 Ingress 流量进入
    extraPortMappings:
      - containerPort: 80
        hostPort: 8080
        protocol: TCP
      - containerPort: 443
        hostPort: 8443
        protocol: TCP
  - role: worker
    labels:
      topology.kubernetes.io/zone: az-a
      workload: general
  - role: worker
    labels:
      topology.kubernetes.io/zone: az-b
      workload: general
```

### 启动集群并隔离 kubeconfig

为避免本地实验环境污染工作用的生产 `~/.kube/config`，强烈建议显式指定独立的 `--kubeconfig` 文件路径：

```bash
# 创建集群并将凭证写入独立文件，不触碰默认生产配置
kind create cluster \
  --config kind-multi-node.yaml \
  --kubeconfig ~/.kube/config-lab

# 仅在当前终端会话启用该集群配置
export KUBECONFIG=~/.kube/config-lab

# 验证 3 个节点是否全部 Ready，且拓扑标签已生效
kubectl get nodes --show-labels
```

## 方案二：使用 Minikube 启动带插件的多节点环境

若更偏好开箱即用的插件管理（如一行命令启用 `metrics-server` 和 `ingress`），可以使用 Minikube 的 `--profile`（缩写 `-p`）参数隔离多套本地集群：

```bash
# 启动独立 profile，指定 Docker 驱动、2 节点、国内镜像仓库源
minikube start \
  -p lab-k8s \
  --driver=docker \
  --nodes=2 \
  --cpus=2 \
  --memory=3072 \
  --kubernetes-version=v1.31.2 \
  --image-mirror-country=cn

# 启用后续 HPA（弹性伸缩）与 Ingress（七层入口）必需的核心插件
minikube -p lab-k8s addons enable metrics-server
minikube -p lab-k8s addons enable ingress

# 核对节点与系统插件是否全部进入 Running 状态
kubectl --context=lab-k8s get nodes
kubectl --context=lab-k8s get pods -A
```

> **注意**：在 Windows WSL2 或 macOS（Docker Desktop / OrbStack / Colima）上运行 Minikube Docker 驱动时，宿主机无法直接路由到 Docker 内部桥接网段，访问 `NodePort` 或 `LoadBalancer` 服务需要通过 `minikube -p lab-k8s service <svc> --url` 或另开终端执行 `minikube -p lab-k8s tunnel` 建立本地隧道。

## 为本地集群补齐核心插件（metrics-server 与 Ingress）

使用 `kind` 启动的集群默认非常精简，不包含资源监控（导致 `kubectl top` 和 HPA 报错）与七层网关。生产与实验环境都需要安装这两个基础组件。

### 安装并适配 metrics-server

在本地自签证书集群中，原生 `metrics-server` 会因为校验 kubelet 证书失败而无法就绪，需要添加 `--kubelet-insecure-tls` 启动参数（仅限本地测试环境，生产环境应开启 kubelet TLS Bootstrap 签名）：

```bash
# 1. 部署官方 metrics-server 清单
kubectl apply -f https://github.com/kubernetes-sigs/metrics-server/releases/latest/download/components.yaml

# 2. 为本地实验节点补丁跳过 kubelet 自签证书校验
kubectl patch deployment metrics-server -n kube-system \
  --type='json' \
  -p='[{"op":"add","path":"/spec/template/spec/containers/0/args/-","value":"--kubelet-insecure-tls"}]'

# 3. 等待就绪后验证节点和 Pod 实时资源指标
kubectl rollout status deployment/metrics-server -n kube-system
kubectl top nodes
kubectl top pods -A
```

### 安装 kind 适配版 ingress-nginx

```bash
# 安装针对 kind 端口映射与 nodeSelector 优化过的 ingress-nginx 清单
kubectl apply -f https://raw.githubusercontent.com/kubernetes/ingress-nginx/main/deploy/static/provider/kind/deploy.yaml

# 等待控制器与准入 Webhook 彻底就绪（否则立即创建 Ingress 会报连接拒绝）
kubectl wait --namespace ingress-nginx \
  --for=condition=ready pod \
  --selector=app.kubernetes.io/component=controller \
  --timeout=180s
```

## 免推送直接加载本地构建镜像

在本地迭代开发 Dockerfile 时，把测试镜像反复推送到 Docker Hub 或私有仓库既慢又浪费带宽。`kind` 和 `Minikube` 都支持将本地 Docker 引擎中的镜像直接导入集群节点的 containerd 存储中：

```bash
# 1. 在宿主机构建本地镜像，切忌使用 :latest 标签！
docker build -t myapp:dev-01 .

# 2a. 若使用 kind：将镜像直接灌入所有节点
kind load docker-image myapp:dev-01 --name lab-k8s

# 2b. 若使用 Minikube：加载镜像到指定 profile
minikube -p lab-k8s image load myapp:dev-01

# 3. 验证节点 containerd 内是否已存在该镜像（以 kind 为例）
docker exec -it lab-k8s-worker crictl images | grep myapp
```

**最常见的踩坑点**：加载本地镜像后，Deployment 中依然出现 `ErrImagePull` 或 `ImagePullBackOff`。原因在于 Kubernetes 的默认拉取策略机制：当镜像标签为 `:latest`（或省略标签）时，`imagePullPolicy` 默认为 `Always`，kubelet 会强制尝试联网拉取；只有显式指定非 `latest` 标签（如 `myapp:dev-01`）并将 `imagePullPolicy` 设为 `IfNotPresent`（或 `Never`），kubelet 才会直接使用已导入节点的本地镜像。

## 国内网络环境的镜像加速与代理配置

在国内网络下搭建本地集群，最常卡住的环节是拉取 `registry.k8s.io` 或 `ghcr.io` 的系统镜像。除了 Minikube 的 `--image-mirror-country=cn` 参数外，还可以结合以下两种方式稳定排障：

1. **配置容器运行时镜像仓库代理（containerd mirror）**：在宿主机 Docker 守护进程配置可用加速器，或在 `kind` 节点的 `/etc/containerd/certs.d/` 下通过 `extraMounts` 挂载私有 Harbor / Pull-Through Cache 镜像源配置。
2. **使用代理环境变量并配置 `NO_PROXY` 排除集群网段**：如果宿主机依赖 HTTP 代理访问外部仓库，**必须**将集群内部网段与本地回环加入 `NO_PROXY`，否则 `kubectl` 访问本地 API Server 以及容器内部通信会被错误发往代理服务器而超时：

```bash
# 正确设置代理白名单，避免拦截本地 kube-apiserver 与 Pod/Service 网段
export HTTP_PROXY="http://127.0.0.1:7890"
export HTTPS_PROXY="http://127.0.0.1:7890"
export NO_PROXY="127.0.0.1,localhost,10.96.0.0/12,10.244.0.0/16,172.16.0.0/12,192.168.0.0/16,.cluster.local,.svc"
```

## 日常启停、重置与彻底清理

实验集群属于「可随时销毁重来」的一次性基础设施。遇到状态混乱或配置改坏时，不要耗费数小时手工清理残留对象，直接重建往往只需 30 秒：

```bash
# === kind 清理命令 ===
kind get clusters
kind delete cluster --name lab-k8s
rm -f ~/.kube/config-lab

# === Minikube 暂停（保留状态释放 CPU）与彻底销毁 ===
minikube -p lab-k8s stop
minikube -p lab-k8s delete
# 若需连同本地缓存镜像和所有 profile 一并清空
minikube delete --all --purge
```

### 本地集群就绪核对清单

在进入下一章学习 `kubectl` 与应用部署前，建议用下面的一组命令确认本地环境无隐患：

```bash
# 确认所有节点均为 Ready
kubectl get nodes
# 确认 CoreDNS、etcd、kube-apiserver、metrics-server 等核心 Pod 全部 Running 且 RESTARTS 较低
kubectl get pods -A
# 确认当前 kubectl 指向的确实是本地练习上下文而非其他环境
kubectl config current-context
```
