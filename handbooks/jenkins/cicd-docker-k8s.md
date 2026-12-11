![Jenkins 端到端 CI/CD 容器化发布流水线](/manual-assets/diagrams/jenkins-cicd-pipeline.svg)

容器化 CD 的核心目标是做到 **“不可变制品（Immutable Artifact）一次构建、全环境晋级”** 与 **“声明式、可回滚、可观测的渐进发布”**。本章涵盖安全无特权的镜像构建推送（Kaniko vs BuildKit）、Trivy 漏洞门禁，以及 Helm 与 ArgoCD GitOps 滚动/金丝雀发布实战。

---

## 一、容器镜像构建方案选型（为什么 K8s 里弃用 `docker.sock`）

| 方案 | 原理 | 安全风险 | 缓存能力 | 生产推荐场景 |
| :--- | :--- | :--- | :--- | :--- |
| **挂载宿主机 `/var/run/docker.sock`** | 容器内直接调用宿主机 Docker Daemon | **极高**（等同于给构建脚本宿主机 `root` 权限） | 复宿主机本地层缓存 | 仅限隔离的内网静态构建机 |
| **DinD（Docker-in-Docker）** | 容器内启动独立守护进程 | **高**（必须开启 `privileged: true`） | 需挂独立持久化卷 | 逐渐淘汰 |
| **Kaniko（推荐）** | 完全在用户态解析 Dockerfile 并构建推送，**无需 Docker Daemon、无需特权** | **极低**（非 root 友好） | 支持远端 Harbor Registry Layer Cache | **K8s 动态 Agent 生产首选** |
| **BuildKit (`rootless`)** | 现代并发构建引擎，支持多架构 `amd64/arm64` 与远程缓存 | 低 | 极强（`--cache-from/to type=registry`） | 需跨平台多架构镜像构建场景 |

---

## 二、Kaniko 无特权构建 + Trivy 安全扫描 + Harbor 推送

在 K8s 动态 Agent Pod 中使用 `kaniko-executor` 构建镜像并利用 Harbor 远端层缓存提速，构建后立即用 Trivy 扫描高危漏洞再放行：

```groovy
stage('Build & Push Image (Kaniko)') {
  steps {
    container('kaniko') {
      // --cache=true 将中间层推送到 Harbor 的 cache 子仓库，第二次构建可秒级命中
      sh '''
        /kaniko/executor \
          --context="$(pwd)" \
          --dockerfile="$(pwd)/Dockerfile" \
          --destination="harbor.example.com/core/${APP_NAME}:${FINAL_TAG}" \
          --cache=true \
          --cache-repo="harbor.example.com/cache/${APP_NAME}" \
          --cache-ttl=168h \
          --snapshot-mode=redo \
          --compressed-caching=false
      '''
    }
  }
}

stage('Image Vulnerability Scan') {
  steps {
    container('trivy') {
      // 阻断存在已修复方案的 CRITICAL 漏洞，避免“无补丁误杀”导致全线停摆
      sh '''
        trivy image --exit-code 1 \
          --severity CRITICAL \
          --ignore-unfixed \
          --no-progress \
          "harbor.example.com/core/${APP_NAME}:${FINAL_TAG}"
      '''
    }
  }
}
```

> **生产踩坑**：
> 1. **严禁在生产环境使用 `:latest` 标签！** 必须使用不可变语义化标签（如 `v1.4.2-a1b2c3d` 或 `${BRANCH}-${SHORT_SHA}`），并在 Harbor 项目设置中开启 **Tag 不可变规则（Immutability）**，防止同名覆盖引发回滚失效。
> 2. 若 Harbor 使用内网自签证书，需在 Kaniko 中挂载 CA 证书并附加 `--registry-certificate harbor.example.com=/kaniko/ssl/certs/harbor-ca.crt`。

---

## 三、Helm 滚动升级与自动回滚实战（Push 模式）

对于中小规模集群或开发测试环境，Jenkins 直接通过最小权限 `Kubeconfig` 调用 `helm upgrade --install` 即可完成声明式发布：

```groovy
stage('Helm Rolling Deploy') {
  steps {
    withCredentials([file(credentialsId: "k8s-${params.DEPLOY_ENV}-kubeconfig", variable: 'KUBECONFIG')]) {
      sh '''
        helm upgrade --install "${APP_NAME}" ./deploy/helm-chart \
          --namespace "${DEPLOY_ENV}" \
          --create-namespace \
          --values "./deploy/helm-chart/values-${DEPLOY_ENV}.yaml" \
          --set image.repository="harbor.example.com/core/${APP_NAME}" \
          --set image.tag="${FINAL_TAG}" \
          --atomic \
          --cleanup-on-fail \
          --timeout 5m0s
      '''
    }
  }
}
```

- **`--atomic`（生产必加）**：部署后自动等待所有 Pod 通过 `readinessProbe` 探针校验；若在 `5m0s` 内新版本 CrashLoopBackOff 或探针失败，**Helm 会自动回滚到上一个健康 Revision** 并让流水线返回非 0 退出码。

---

## 四、ArgoCD GitOps 联动与金丝雀（Canary）发布（Pull 模式）

在金融、高并发生产集群中，**推荐彻底剥离 Jenkins 对生产 K8s API 的写权限**：Jenkins 只负责 CI（构建、扫描、推送镜像），然后自动更新独立的 `gitops-manifests` 配置仓库中的镜像 Tag，由集群内的 **ArgoCD + Argo Rollouts** 拉取并执行金丝雀渐进发布。

### 1. Jenkins 触发 GitOps 配置更新

```groovy
stage('Update GitOps Manifest') {
  steps {
    withCredentials([usernamePassword(credentialsId: 'gitops-bot-token', usernameVariable: 'GIT_USER', passwordVariable: 'GIT_TOKEN')]) {
      sh '''
        git clone --depth 1 "https://${GIT_USER}:${GIT_TOKEN}@gitlab.example.com/ops/gitops-manifests.git" gitops
        cd gitops
        yq -i ".image.tag = strenv(FINAL_TAG)" "apps/${APP_NAME}/${DEPLOY_ENV}/values.yaml"
        git config user.name "jenkins-ci-bot"
        git config user.email "ci-bot@example.com"
        git add "apps/${APP_NAME}/${DEPLOY_ENV}/values.yaml"
        git commit -m "chore(${APP_NAME}): bump ${DEPLOY_ENV} image to ${FINAL_TAG}"
        git push origin main
      '''
    }
  }
}
```

### 2. Argo Rollouts 金丝雀阶梯策略片段（`rollout.yaml`）

```yaml
apiVersion: argoproj.io/v1alpha1
kind: Rollout
metadata:
  name: order-service
  namespace: prod
spec:
  replicas: 10
  strategy:
    canary:
      steps:
        - setWeight: 10                   # 第一批切入 10% 生产流量
        - pause: { duration: 3m }         # 观察 3 分钟（结合 Prometheus AnalysisTemplate 校验 5xx/P99）
        - setWeight: 50
        - pause: {}                       # 人工确认无异常后全量放开（Promote）
        - setWeight: 100
```

---

## 五、发布状态核验与应急回滚命令

```bash
# 1. 查看 Helm 发布历史与当前 Revision
helm -n prod history order-service --max 5

# 2. 线上异常一键秒级回滚到上一个稳定版本
helm -n prod rollback order-service 0 --wait --timeout 3m

# 3. 核验 Deployment/Rollout 镜像版本与 Pod 滚动状态
kubectl -n prod get pods -l app=order-service -o custom-columns=NAME:.metadata.name,READY:.status.containerStatuses[0].ready,IMAGE:.spec.containers[0].image
kubectl -n prod rollout status deploy/order-service --timeout=120s
```
