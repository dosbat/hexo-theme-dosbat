## 为什么用 Kustomize 管理多环境配置

在实际业务交付中，同一套微服务往往需要部署到 `dev`（开发）、`staging`（预发）和 `prod`（生产）多套环境。它们共享 90% 以上的核心结构（容器端口、探针路径、挂载结构、Service 端口），仅在副本数、资源配额、镜像标签、域名和环境变量上存在差异。

如果采用「每个环境复制一整套 YAML 文件夹」的土办法，一旦核心架构调整（例如增加一个健康检查端口或修改安全上下文），就必须在三个目录里手动同步，极易产生**配置漂移（Configuration Drift）**。

**Kustomize** 已经原生内置在 `kubectl` 中（`kubectl apply -k` / `kubectl kustomize`），无需额外安装客户端或服务端组件。它的核心理念是**无模板的声明式叠加（Template-Free Overlays）**：所有基础清单（`base`）本身都是 100% 合法、可直接阅读与校验的纯 Kubernetes YAML，不需要在 YAML 里塞满脆弱的 `{{ .Values.xxx | indent 8 }}` Go 模板语法，各环境仅通过声明式补丁（`overlays`）精准表达「差异部分」。

## 标准 Base + Overlays 目录结构设计

一个规范的企业级应用配置仓库通常采用如下目录拓扑：

```text
deploy/order-api/
├── base/
│   ├── kustomization.yaml      # 聚合基础资源清单
│   ├── deployment.yaml         # 通用部署结构（不含环境特定副本数与敏感配置）
│   ├── service.yaml            # 通用 ClusterIP Service
│   └── config/
│       └── app.properties      # 基础配置参数
└── overlays/
    ├── dev/
    │   ├── kustomization.yaml  # dev 差异配置：1 副本、低配资源、开发镜像
    │   └── patch-resources.yaml
    ├── staging/
    │   ├── kustomization.yaml  # staging 差异配置：2 副本、预发域名
    │   └── patch-resources.yaml
    └── prod/
        ├── kustomization.yaml  # prod 差异配置：HPA、PDB、高配资源、生产锁死版本
        ├── patch-deployment.yaml
        └── pdb.yaml
```

### 编写 `base/kustomization.yaml`

在 `base` 层定义公共资源，并使用 **`configMapGenerator`** 自动生成带内容哈希后缀的 ConfigMap（例如 `order-api-config-8f7k2m9h4c`）：

```yaml
# base/kustomization.yaml
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization

resources:
  - deployment.yaml
  - service.yaml

configMapGenerator:
  - name: order-api-config
    envs:
      - config/app.properties
    options:
      # 自动设为不可变，兼顾集群性能与配置安全
      immutable: true
```

**哈希后缀自动触发滚动发布的魔法**：当你在 `base` 或 `overlay` 中修改了 `app.properties` 的任何一个键值，Kustomize 不仅会生成带有全新哈希后缀的新 ConfigMap，还会**自动把 `deployment.yaml` 中所有引用该 ConfigMap 名称的地方一并重写为新哈希名**！这使得配置变更像镜像发版一样自然触发受控的 `RollingUpdate`，彻底摆脱了「改了 ConfigMap 却忘记重启 Pod」的线上低级失误。若某些特殊场景不希望加哈希，可在 `options` 中配置 `disableNameSuffixHash: true`。

## Overlays 差异覆盖：Patches、Images 与环境定制

在 `overlays/prod/kustomization.yaml` 中，可以自由组合两种补丁机制、镜像标签覆盖以及环境专属资源（如仅在生产开启的 PDB 和 HPA）：

```yaml
# overlays/prod/kustomization.yaml
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization

namespace: production
namePrefix: prod-

resources:
  - ../../base
  - pdb.yaml

# 覆盖或追加 ConfigMap 配置（merge 行为会继承 base 键值并覆盖指定项）
configMapGenerator:
  - name: order-api-config
    behavior: merge
    literals:
      - LOG_LEVEL=warn
      - DB_POOL_MAX=100

# 精准覆盖镜像仓库与版本标签（CI/CD 流水线只需更新此处 newTag/digest）
images:
  - name: registry.example.com/shop/order-api
    newTag: v1.4.2

# 推荐写法：使用新版 labels 并明确 includeSelectors: false（避开不可变选择器陷阱）
labels:
  - pairs:
      env: production
      cost-center: commerce
    includeSelectors: false

patches:
  # 方式一：Strategic Merge Patch（直观易读，适合修改嵌套字段与容器资源）
  - path: patch-deployment.yaml
  # 方式二：JSON 6902 Patch（精确到数组下标或删除某字段，适合 CRD 或精准增删）
  - target:
      kind: Deployment
      name: order-api
    patch: |-
      - op: replace
        path: /spec/replicas
        value: 5
      - op: add
        path: /spec/template/spec/containers/0/env/-
        value:
          name: OTEL_EXPORTER_OTLP_ENDPOINT
          value: "http://otel-collector.observability:4317"
```

配套的 Strategic Merge Patch 文件 `overlays/prod/patch-deployment.yaml` 只需写出骨架与差异字段即可（数组元素按 `name` 键自动智能合并）：

```yaml
# overlays/prod/patch-deployment.yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: order-api
spec:
  template:
    spec:
      containers:
        - name: app
          resources:
            requests:
              cpu: 500m
              memory: 512Mi
            limits:
              cpu: "2"
              memory: 1Gi
```

## 两大高频踩坑与避雷指南

### 踩坑一：旧版 `commonLabels` 引发 `spec.selector` 不可变报错

很多老教程喜欢在 `kustomization.yaml` 里使用 `commonLabels: { env: prod }`。但 `commonLabels` 有一个极具破坏性的副作用：**它会同时把标签注入到 `Deployment.spec.selector.matchLabels` 和 `Service.spec.selector` 中**！

一旦某天你在 `commonLabels` 里新增了一个标签（比如 `version: v2`），由于 Kubernetes 严格禁止修改已存在 Deployment 的 `spec.selector`（Immutable Field），执行 `kubectl apply -k` 会立刻报错失败：`Deployment.apps "order-api" is invalid: spec.selector: Invalid value: ... field is immutable`！

**根治办法**：彻底弃用 `commonLabels`，改用新版 `labels` 字段并显式设置 **`includeSelectors: false`**（如上面生产示例所示），让它只给 `metadata.labels` 和 Pod 模板打业务分类标签，绝不碰不可变的 `selector`。

### 踩坑二：滥用 `secretGenerator` 把明文密码提交进 Git

虽然 Kustomize 提供了 `secretGenerator`（用法与 `configMapGenerator` 类似），但在 GitOps 模式下，**绝不要在 Git 仓库里的 `kustomization.yaml` 直接写明文密码**！正确做法是在 `overlays` 中引用 External Secrets Operator 的 `ExternalSecret` 清单，或仅在 CI 流水线临时生成的加密/受控环境变量阶段注入 Secret。

## 渲染预检、差异比对与 CI/CD 集成工作流

使用 Kustomize 发布时，永远不要直接盲目 `apply -k`，应严格遵循「**本地渲染审查 → 集群实时 Diff → 提交生效**」的三步安全链路：

```bash
# 1. 本地纯文本渲染最终清单，肉眼或借助 kubeconform/kyverno 做静态策略校验
kubectl kustomize overlays/prod | less

# 2. 与目标集群线上现状进行精确行级差异对比（确认只改了预期字段，无意外变更）
kubectl --context=prod-cn diff -k overlays/prod

# 3. CI 流水线中通过 kustomize CLI 安全更新镜像标签（无需手写脆弱的 sed 正则）
(cd overlays/prod && kustomize edit set image registry.example.com/shop/order-api=registry.example.com/shop/order-api:v1.4.3)

# 4. 使用 Server-Side Apply 提交生产变更并观察发布状态
kubectl --context=prod-cn apply --server-side -k overlays/prod
kubectl --context=prod-cn -n production rollout status deployment/prod-order-api --timeout=300s
```

## Kustomize vs Helm：工程选型对比矩阵

Kustomize 与 Helm 并非你死我活的替代关系，在实际企业落地中往往是**互补共存**：

| 对比维度 | Kustomize | Helm |
| --- | --- | --- |
| 设计哲学 | 原生 YAML 声明式补丁叠加（Patch / Overlay） | 参数化 Go 模板渲染 + 包管理（Chart / Release） |
| 可读性与排错 | 极佳，每个基础文件都是标准 K8s YAML | 模板嵌套复杂后调试困难，易受缩进/空值影响 |
| 版本包分发能力 | 弱（依赖 Git 仓库引用） | **极强**（OCI Chart Registry、语义化版本、依赖管理） |
| 生命周期与钩子 | 无内置 Release 记录，依赖 GitOps/K8s 原生回滚 | 内置 `helm history`/`helm rollback` 及 Pre/Post-Install Hook |
| **最佳适用场景** | **自研微服务多环境配置管理**、GitOps（ArgoCD/Flux）二次微调 | **安装第三方开源中间件与基础设施**（Prometheus、Ingress-NGINX、Cert-Manager、Redis） |

甚至可以将二者强强联合：用 Helm 渲染第三方开源软件的基础 Chart（`helmCharts` 生成器），再套一层 Kustomize Overlay 给外部 Chart 打上公司专属的标签、资源限制或自定义安全补丁，而无需 Fork 维护第三方 Chart 源码！
