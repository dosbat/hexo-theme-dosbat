## 配置解耦原则与 ConfigMap / Secret 定位

遵循云原生「十二要素应用（12-Factor App）」原则，**同一份容器镜像必须能够在开发、预发和生产环境中原封不动地运行**，所有环境差异（数据库连接串、日志级别、特性开关、第三方 API 密钥、TLS 证书）都应与镜像彻底剥离，在部署阶段通过 Kubernetes 的配置对象注入。

Kubernetes 将配置划分为两类独立对象：
- <strong>`ConfigMap`</strong>：存放**非敏感**的结构化键值对或完整配置文件（如 `nginx.conf`、`application.yaml`、功能开关）。单个对象受 etcd 限制最大为 **1 MiB**（不要用来存放大型静态文件或二进制包）。
- <strong>`Secret`</strong>：存放**敏感凭据**（密码、Token、私钥、镜像拉取凭证 `dockerconfigjson`、TLS 证书）。kubelet 对 Secret 做了专门优化：将其挂载到容器的 **tmpfs（内存文件系统）** 中，不落盘到工作节点磁盘，Pod 删除后内存自动清空；且 kube-apiserver 可对其启用独立的 RBAC 审计与 etcd 静态加密。

## 三种注入方式深度对比与选型

将 ConfigMap 或 Secret 注入容器有三种主要方式，它们在**热更新能力、安全性与适用场景**上差异巨大：

| 注入方式 | 语法字段 | 配置更新后是否自动热生效 | 核心适用场景 | 典型工程风险 |
| --- | --- | --- | --- | --- |
| **单个环境变量** | `env[].valueFrom` | **否**（必须重建 Pod） | 少量离散标量参数（如 `LOG_LEVEL`、`DB_HOST`） | 进程崩溃转储、子进程继承或启动日志易泄露敏感环境变量 |
| **批量环境变量** | `envFrom` | **否**（必须重建 Pod） | 一次性导入整组简单 KV 配置，配合 `prefix` 防冲突 | 若 ConfigMap 中包含非法环境变量字符键名会被静默跳过（仅产 Event 告警） |
| **卷挂载为文件** | `volumes` + `volumeMounts` | **是**（默认约 1 分钟内由 kubelet 同步原子更新，**使用 `subPath` 除外**） | 完整配置文件（Nginx/Prometheus/YAML）、TLS 证书、高敏密钥 | 应用程序本身仍需支持监听文件变更或接收 `SIGHUP` 重新加载配置 |

### 生产级注入清单示例

```yaml
apiVersion: v1
kind: ConfigMap
metadata:
  name: app-config-v2
  namespace: production
# 生产推荐开启不可变标记（详见下文机制解析）
immutable: true
data:
  LOG_LEVEL: "info"
  FEATURE_NEW_CHECKOUT: "true"
  app.yaml: |
    server:
      readTimeout: 10s
      maxIdleConns: 200
    cache:
      ttlSeconds: 300
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: billing-api
  namespace: production
spec:
  replicas: 2
  selector:
    matchLabels:
      app: billing-api
  template:
    metadata:
      labels:
        app: billing-api
    spec:
      containers:
        - name: api
          image: registry.example.com/shop/billing-api:v2.3.0
          # 方式一：仅挑选所需环境变量（显式声明比 envFrom 更清晰且易审计）
          env:
            - name: LOG_LEVEL
              valueFrom:
                configMapKeyRef:
                  name: app-config-v2
                  key: LOG_LEVEL
          # 方式二：文件挂载（推荐用于结构化配置与高敏凭据）
          volumeMounts:
            - name: config-vol
              mountPath: /etc/billing/config
              readOnly: true
            - name: db-creds
              mountPath: /run/secrets/db
              readOnly: true
      volumes:
        - name: config-vol
          configMap:
            name: app-config-v2
            items:
              - key: app.yaml
                path: app.yaml
        - name: db-creds
          secret:
            secretName: billing-db-secret
            # 收紧文件权限为仅属主可读（0400 = 十进制 256）
            defaultMode: 0400
```

## 高频踩坑：为什么 `subPath` 会彻底破坏热更新？

在挂载配置文件时，许多工程师习惯这样写，目的是「只替换容器 `/etc/nginx/nginx.conf` 这一个文件，而不覆盖整个 `/etc/nginx/` 目录」：

```yaml
volumeMounts:
  - name: nginx-conf
    mountPath: /etc/nginx/nginx.conf
    subPath: nginx.conf  # 陷阱：挂载后将永远失去自动热更新能力！
```

**底层原理解析**：当不带 `subPath` 挂载整个目录时，kubelet 实际上是通过<strong>原子符号链接（Atomic Symlink Swap）</strong>来更新文件的：目录内包含 `..data -> ..2026_12_18_01_00_00.12345`，而具体文件名如 `nginx.conf` 指向 `..data/nginx.conf`。当 ConfigMap 更新时，kubelet 创建新时间戳目录并原子切换 `..data` 软链接指向，确保容器内看到的配置瞬间完整一致。

但当使用了 `subPath` 时，Linux 内核是在创建容器阶段直接把当时那个具体时间戳文件做成了单文件 **bind mount**（绑定了固定 inode）。后续 kubelet 切换 `..data` 软链接时，绑定到旧 inode 的容器文件**完全感知不到任何变化**，除非删除重建 Pod！

**正确替代方案**：
1. 将配置挂载到一个独立的专属子目录（如 `/etc/nginx/conf.d/`），避免覆盖原有系统目录。
2. 或者在生产中干脆放弃「原地悄悄热更新」，采用下文的 **不可变 ConfigMap + 哈希后缀触发标准滚动发布** 模式，让配置变更和代码发版享有同等的可灰度、可观测、可一键回滚保障。

## Immutable ConfigMap / Secret 的性能与安全价值

在拥有数千个 Pod 的大型集群中，如果每个 Pod 都挂载了可变 ConfigMap/Secret，所有节点的 kubelet 都必须对每一个关联对象维持长期的 Watch 连接，给 `kube-apiserver` 造成沉重负载。同时，误修改一个正在被生产使用的 ConfigMap 会瞬间影响所有副本，且无法通过 `kubectl rollout undo` 回退。

在对象中设置 `immutable: true` 可同时解决这两大痛点：
1. **防止线上误改与配置漂移**：一旦设为不可变，任何尝试修改 `data` 字段的请求都会被 `kube-apiserver` 直接拒绝，只能通过创建新版本对象（如 Kustomize 自动生成带哈希后缀的 `app-config-8f9k2m`）来更新。
2. **大幅降低控制平面压力**：kubelet 识别到 `immutable: true` 后会直接关闭对该对象的 Watch，显著减轻 API Server 的内存与吞吐开销。
3. **完美融入 Deployment 滚动更新**：由于新版本对象的名称发生变化，Deployment 模板随之变动，自动触发受控的 `RollingUpdate`（受探针与 `maxUnavailable: 0` 保护），出问题时 `kubectl rollout undo` 可以将代码与配置同步回滚到上一版本。

## Secret 安全真相：Base64 绝不是加密！

Kubernetes 初学者最危险的误区，就是以为把密码放进 `Secret` 就安全了。实际上，Secret YAML 中的 `data` 字段仅仅做了 **Base64 编码**——任何能读取该 YAML 或读取 etcd 数据文件的人，只需一条 `echo "..." | base64 -d` 即可瞬间还原明文！

要真正保护生产级 Secret，必须落实四道纵深防御：

### 1. 开启 etcd 静态加密（Encryption at Rest）

默认情况下，etcd 落盘文件 `/var/lib/etcd/member/snap/db` 中存的是未加密的明文 Secret。生产集群必须在 `kube-apiserver` 启动参数中配置 `--encryption-provider-config=/etc/kubernetes/enc/encryption-config.yaml`，推荐优先使用云厂商 KMS v2 插件（由外部硬件安全模块托管主密钥），自建集群至少启用 `aescbc` 或 `secretbox`：

```yaml
# /etc/kubernetes/enc/encryption-config.yaml（控制平面节点严格 0600 权限）
apiVersion: apiserver.config.k8s.io/v1
kind: EncryptionConfiguration
resources:
  - resources:
      - secrets
    providers:
      # 排在第一位的 provider 用于写入加密；读取时按顺序尝试解密，方便密钥平滑轮换
      - aescbc:
          keys:
            - name: key-2026-q4
              secret: <32-byte-random-base64-key>
      - identity: {}
```

配置完成后，需执行 `kubectl get secrets --all-namespaces -o json | kubectl replace -f -` 将历史存量明文 Secret 重新落盘加密。

### 2. 严禁将明文 Secret YAML 提交到 Git 仓库

在 GitOps 工作流中，解决「配置全部入库 Git，但敏感凭据绝不能明文入库」的主流工业方案有两种：
- <strong>External Secrets Operator (ESO)</strong>（企业首选）：将真实密钥集中托管在 HashiCorp Vault、AWS Secrets Manager 或阿里云 KMS 中；Git 里只存放不含密码的 `ExternalSecret` 引用声明，由集群内 ESO 控制器定时拉取并自动同步生成 K8s `Secret`，支持密钥定期自动轮换。
- **Bitnami Sealed Secrets**：使用集群内非对称公钥在本地通过 `kubeseal` 将 Secret 加密成 `SealedSecret` 后安全提交到 Git，仅集群内持有私钥的控制器能够解密还原。

### 3. 环境变量注入时的凭据轮换策略

当使用环境变量注入 Secret 且后端数据库密码轮换时，因为进程启动后不会重新读取环境变量，需要借助工具实现平滑滚动：
- 在 CI/CD 或 Kustomize 中使用 `secretGenerator` 自动生成哈希后缀；
- 或在集群中部署开源工具 **Stakater Reloader**，在 Deployment 上加一行注解 `reloader.stakater.com/auto: "true"`，一旦关联的 ConfigMap 或 Secret 内容哈希发生变化，自动触发该 Deployment 执行零停机滚动重启。

### 常用 Secret 操作与审计命令

```bash
# 安全创建 TLS 证书 Secret 与私有镜像仓库拉取凭据（避免把明文写进本地临时 YAML）
kubectl -n production create secret tls api-example-tls \
  --cert=./fullchain.pem --key=./privkey.pem

kubectl -n production create secret docker-registry harbor-pull-cred \
  --docker-server=registry.example.com \
  --docker-username=ci-reader \
  --docker-password="$HARBOR_TOKEN"

# 调试时快速解码查看某一个具体 key 的值（生产审计应严格收敛 Secret 的 get 权限）
kubectl -n production get secret billing-db-secret \
  -o jsonpath='{.data.password}' | base64 -d; echo ""
```
