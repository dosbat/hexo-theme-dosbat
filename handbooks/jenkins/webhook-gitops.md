手动点按钮触发构建不仅效率低下，而且无法在代码合入前卡住质量缺陷。本章详解 **GitLab/GitHub Webhook 安全自动触发**、**Multibranch Pipeline 多分支生命周期管理**，以及 **企业微信/钉钉 Markdown 富文本通知** 的标准化落地。

---

## 一、Multibranch Pipeline 多分支流水线实战

相比传统单分支 Pipeline Job，**Multibranch Pipeline** 会自动监听 Git 仓库中的分支与 MR/PR：
- 新建 `feature/login` 分支 → 自动发现含 `Jenkinsfile` 的分支并创建子流水线；
- 分支合并删除后 → 按孤儿策略自动清理（建议设置 **Days to keep old items: 7**，避免僵尸分支堆积）。

### 关键配置避坑清单

1. **Discover branches**：选择 `Exclude branches that are also filed as PRs/MRs`，避免同一个 Merge Request 同时触发两次构建（一次分支构建 + 一次 MR 构建）。
2. **Filter by name (with regular expression)**：仅扫描规范分支（如 `^(main|develop|release/.*|hotfix/.*|feature/.*)$`），防止研发随手推临时实验分支打爆集群。
3. **Suppress automatic SCM triggering**（可选）：若某分支不希望 Push 自动构建，可通过分支属性单独抑制。

---

## 二、GitLab / GitHub Webhook 安全触发与精准过滤

### 1. GitLab Webhook 联动（推荐 `gitlab-plugin` 或 `multibranch-scan-webhook-trigger`）

在 Multibranch Pipeline 勾选 **Scan by webhook** 并设置强随机 **Trigger token**（如 `wh-order-9f8a7c...`），在 GitLab 项目 **Settings → Webhooks** 中配置：

- **URL**：`https://ci.example.com/multibranch-webhook-trigger/invoke?token=wh-order-9f8a7c...`
- **Secret token**：配置校验密钥，防止公网或内网恶意伪造 Webhook 请求触发 DoS 构建风暴。
- **Trigger events**：仅勾选 **Push events**、**Tag push events**、**Merge request events**。

### 2. 使用 `Generic Webhook Trigger` 实现精细化条件过滤

若需根据 Commit Message（如包含 `[skip ci]` 跳过构建）或 JSON Payload 字段精准触发单 Job，可使用 **Generic Webhook Trigger Plugin**：

```groovy
triggers {
  GenericTrigger(
    genericVariables: [
      [key: 'GIT_REF',        value: '$.ref'],
      [key: 'COMMIT_MSG',     value: '$.commits[0].message'],
      [key: 'PUSHER_NAME',    value: '$.user_name']
    ],
    tokenCredentialId: 'gitlab-webhook-secret-token',   // 密文托管 Token，严禁硬编码！
    regexpFilterText: '$GIT_REF|$COMMIT_MSG',
    regexpFilterExpression: '^refs/heads/(main|develop|release/.*)\\|(?!.*\\[skip ci\\]).*$'
  )
}
```

> **生产踩坑**：
> 1. 千万不要再用 `pollSCM('H/2 * * * *')` 轮询拉取 Git！当 Jenkins 上有 500 个 Job 每 2 分钟轮询一次 GitLab，会直接打垮 GitLab SSH/HTTP 负载并导致 Jenkins 队列阻塞。
> 2. 若 Jenkins 部署在内网且需接收公网 GitHub Webhook，不要把整个 Jenkins 暴露到公网，而应在 Nginx 仅放行 `/github-webhook/` 与 `/multibranch-webhook-trigger/` 路径并校验 HMAC 签名/Token。

---

## 三、企业微信 / 钉钉 Markdown 富文本通知封装

将通知逻辑统一封装进 Shared Library（如 `vars/notifyWecom.groovy`），自动提取 **Git 提交人、Commit 短哈希、构建耗时、失败阶段与控制台直达链接**：

### 1. 企业微信群机器人（`vars/notifyWecom.groovy`）

```groovy
// vars/notifyWecom.groovy
def call(Map cfg = [:]) {
  def credId  = cfg.credId ?: 'wecom-default-webhook'
  def status  = cfg.status ?: currentBuild.currentResult
  def color   = (status == 'SUCCESS' || status == 'RECOVERED') ? 'info' : 'warning'
  def icon    = (status == 'SUCCESS' || status == 'RECOVERED') ? '✅' : '❌'
  def author  = sh(script: "git log -1 --pretty=format:'%an' 2>/dev/null || echo 'unknown'", returnStdout: true).trim()
  def msg     = sh(script: "git log -1 --pretty=format:'%s' 2>/dev/null | head -c 80", returnStdout: true).trim()
  def dur     = currentBuild.durationString.replace(' and counting', '')

  def payload = groovy.json.JsonOutput.toJson([
    msgtype: 'markdown',
    markdown: [
      content: """### ${icon} Jenkins 构建通知：<font color="${color}">${status}</font>
> **项目分支**：`${env.JOB_NAME}`
> **构建编号**：`#${env.BUILD_NUMBER}`（耗时 ${dur}）
> **提交信息**：${author} - ${msg}
> **快捷入口**：[查看控制台日志](${env.BUILD_URL}console)"""
    ]
  ])

  withCredentials([string(credentialsId: credId, variable: 'WECOM_WEBHOOK_URL')]) {
    writeFile file: '.notify_payload.json', text: payload
    sh '''
      set +x
      curl -fsS -m 10 -X POST "$WECOM_WEBHOOK_URL" \
        -H 'Content-Type: application/json' \
        -d @.notify_payload.json >/dev/null || true
      rm -f .notify_payload.json
    '''
  }
}
```

### 2. 钉钉机器人（加签安全模式）要点

钉钉群机器人生产环境务必开启 **“加签（HMAC-SHA256）”** 而非仅靠关键词，且通知失败时务必加 `|| true` 兜底——**绝不能因为外部聊天工具接口超时而把原本成功的构建标红**！

```bash
# 钉钉加签参数生成片段（timestamp + HMAC-SHA256 Base64 URL Encode）
TS=$(date +%s%3N)
SIGN=$(printf "%s\n%s" "$TS" "$DING_SECRET" \
  | openssl dgst -sha256 -hmac "$DING_SECRET" -binary \
  | base64 | jq -sRr @uri)
curl -fsS -m 10 -X POST "${DING_WEBHOOK_URL}&timestamp=${TS}&sign=${SIGN}" \
  -H 'Content-Type: application/json' -d @.ding_payload.json >/dev/null || true
```

---

## 四、Webhook 连通性与触发排障命令

```bash
# 1. 手工模拟 GitLab Webhook 触发，验证 Nginx 路由与 Token 是否返回 HTTP 200
curl -i -X POST \
  "https://ci.example.com/multibranch-webhook-trigger/invoke?token=wh-order-9f8a7c" \
  -H "Content-Type: application/json" \
  -d '{"ref":"refs/heads/develop"}'

# 2. 查看 Jenkins Webhook 接收日志（排查 403 Crumb / 404 路径错误）
docker logs --tail 100 jenkins-controller | grep -iE 'webhook|crumb|multibranch'
```
