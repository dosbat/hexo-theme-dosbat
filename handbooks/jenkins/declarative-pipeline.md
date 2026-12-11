Jenkins Pipeline 分为 **Declarative（声明式）** 与 **Scripted（脚本式）** 两种语法。在现代企业级工程实践中，**95% 以上的流水线都应使用 Declarative Pipeline**——它具备严格的语法预校验、清晰的阶段可视化、原生的 `post`/`options`/`when` 语义，且仍允许在局部使用 `script {}` 块处理复杂逻辑。

---

## 一、Declarative Pipeline 完整生产级骨架

一个规范的 `Jenkinsfile` 应包含全局保护项（超时、历史清理、并发控制）、参数化输入、清晰的分阶段执行与统一的 `post` 清理通知机制：

```groovy
pipeline {
  agent none                              // 顶层不占执行器，按需在各 stage 分配精准节点

  options {
    buildDiscarder(logRotator(numToKeepStr: '30', artifactNumToKeepStr: '10'))
    timeout(time: 30, unit: 'MINUTES')    // 强制全局超时，杜绝僵尸任务永久占坑
    timestamps()                          // 日志自动附加时间戳（需 timestamper 插件）
    ansiColor('xterm')                    // 保留 Maven/npm/pytest 彩色日志
    disableConcurrentBuilds(abortPrevious: true) // 同分支新提交自动中止旧构建，防止发布踩踏
    skipDefaultCheckout(true)             // 手动精准控制 checkout 时机（支持浅克隆）
  }

  parameters {
    choice(name: 'DEPLOY_ENV', choices: ['dev', 'staging', 'prod'], description: '目标发布环境')
    booleanParam(name: 'SKIP_TESTS', defaultValue: false, description: '紧急热修时跳过单元测试')
    string(name: 'IMAGE_TAG', defaultValue: '', description: '指定镜像 Tag（留空则自动生成）')
  }

  environment {
    APP_NAME   = 'order-service'
    REGISTRY   = 'harbor.example.com/core'
    HARBOR_CREDS = credentials('harbor-robot-prod') // 自动注入 _USR 与 _PSW，日志自动脱敏
  }

  stages {
    stage('Checkout & Prep') {
      agent { label 'linux-amd64' }
      steps {
        checkout([
          $class: 'GitSCM',
          branches: scm.branches,
          extensions: [[$class: 'CloneOption', depth: 1, noTags: false, shallow: true]],
          userRemoteConfigs: scm.userRemoteConfigs
        ])
        script {
          env.GIT_SHORT_SHA = sh(script: 'git rev-parse --short=8 HEAD', returnStdout: true).trim()
          env.FINAL_TAG = params.IMAGE_TAG?.trim() ?: "${env.BRANCH_NAME.replaceAll('[^a-zA-Z0-9._-]', '-')}-${env.GIT_SHORT_SHA}"
        }
        stash name: 'src', includes: '**', excludes: '.git/**'
      }
    }

    stage('Parallel Quality Checks') {
      failFast true                       // 任一并行分支失败立即中止其余分支，节省算力
      parallel {
        stage('Unit Test') {
          when { expression { !params.SKIP_TESTS } }
          agent { label 'java17' }
          steps {
            unstash 'src'
            sh 'mvn -B test'
          }
          post {
            always { junit allowEmptyResults: true, testResults: '**/target/surefire-reports/*.xml' }
          }
        }
        stage('Lint & Security') {
          agent { label 'linux-amd64' }
          steps {
            unstash 'src'
            sh 'trivy fs --exit-code 1 --severity CRITICAL,HIGH .'
          }
        }
      }
    }

    stage('Approve Prod Deploy') {
      when {
        beforeAgent true                  // 先判断条件，不满足时绝不申请 Agent！
        branch 'main'
        expression { params.DEPLOY_ENV == 'prod' }
      }
      steps {
        timeout(time: 15, unit: 'MINUTES') {
          input message: "确认发布 ${APP_NAME}:${FINAL_TAG} 到生产环境？",
                ok: '批准发布',
                submitter: 'sre-admins,release-managers'
        }
      }
    }

    stage('Deploy') {
      agent { label 'k8s-deployer' }
      steps {
        echo "Deploying ${REGISTRY}/${APP_NAME}:${FINAL_TAG} to ${params.DEPLOY_ENV}"
      }
    }
  }

  post {
    always  { echo "Build #${env.BUILD_NUMBER} finished with status: ${currentBuild.currentResult}" }
    success { echo '通知研发群：构建发布成功' }
    failure { echo '告警通知：流水线失败，请立即排查' }
    aborted { echo '流水线已被手动或新提交中止' }
  }
}
```

---

## 二、高频核心指令与生产避坑对照表

| 指令块 | 常见误用 | 正确生产写法与原理 |
| :--- | :--- | :--- |
| **`input` 人工审批** | 写在带 `agent any` 的 Stage 内，导致审批期间白白占用一台构建机数小时 | 顶层设 `agent none`，审批 Stage **不分配 `agent`**，并包裹 `timeout(time: 15, unit: 'MINUTES')` |
| **`when` 条件判断** | 未加 `beforeAgent true`，即使条件不成立也会先拉起一个 K8s Pod 再跳过 | 务必加上 `beforeAgent true`（含 `beforeInput true`） |
| **`environment` 字符串** | 在 `sh "..."` 双引号中直接拼接 `${HARBOR_CREDS_PSW}` | **Groovy 双引号插值存在凭据泄露与命令注入风险！** 应使用单引号 `sh 'echo "$HARBOR_CREDS_PSW" | docker login ...'` 由 Shell 读取环境变量 |
| **`disableConcurrentBuilds`** | 多分支或参数化发布同时写同一 K8s Deployment 导致版本覆盖 | 同 Job 用 `disableConcurrentBuilds()`；跨 Job 抢占同一环境用 **Lockable Resources Plugin** 的 `lock(resource: 'prod-order-deploy')` |
| **`post` 回调顺序** | 混淆 `unsuccessful`、`changed`、`fixed`、`regression` | 生产推荐用 `always` 做 `cleanWs()` 清理，用 `failure` + `fixed` 控制告警与恢复通知，避免“每次成功都刷屏” |

---

## 三、`when` 条件组合与变更集精准触发

在 Monorepo（多微服务单仓库）中，结合 `changeset` 可实现**只构建有代码变动的子服务**，大幅降低集群负载：

```groovy
stage('Build Payment Service') {
  when {
    beforeAgent true
    anyOf {
      changeset 'services/payment/**'
      changeset 'libs/common/**'
      buildingTag()                       // 打 Tag 发版时强制构建所有服务
    }
  }
  agent { label 'java17' }
  steps {
    sh 'mvn -B -pl services/payment -am package'
  }
}
```

> **生产踩坑**：首次创建分支或手动点击 **Build Now**（无前序提交对比）时，`changeset` 可能返回 `false` 导致跳过构建。建议在 `anyOf` 中追加 `expression { currentBuild.previousBuild == null }` 或提供 `FORCE_BUILD` 布尔参数兜底。

---

## 四、并发控制与 `Lockable Resources` 分布式锁

当多个不同流水线（例如 A 服务发布流水线与数据库迁移流水线）需要互斥操作同一环境时，`disableConcurrentBuilds` 无法跨 Job 生效，必须使用 **Lockable Resources** 插件：

```groovy
stage('Rolling Deploy Prod') {
  options {
    lock(resource: "deploy-lock-${params.DEPLOY_ENV}-${APP_NAME}", quantity: 1, inversePrecedence: true)
  }
  steps {
    sh './scripts/helm-deploy.sh'
  }
}
```

- `inversePrecedence: true`：当队列中有多个等待发布的构建时，优先执行**最新提交**的构建，避免老版本把新版本覆盖回滚。
- 配合 `milestone` 步骤（如 `milestone(1)` 放在审批后、`milestone(2)` 放在部署前），一旦更新的构建越过里程碑，旧构建会自动被安全中止。

---

## 五、本地与 CI 语法预校验命令

提交 `Jenkinsfile` 之前，直接调用 Jenkins Controller 的声明式语法校验接口，1 秒发现拼写或缩进错误，告别“改一行 commit 一次”：

```bash
# 通过 Jenkins REST API 校验本地 Jenkinsfile 语法（需配置 API Token）
curl -fsS -X POST \
  -u "admin:${JENKINS_API_TOKEN}" \
  -F "jenkinsfile=<Jenkinsfile" \
  https://ci.example.com/pipeline-model-converter/validate

# 正常输出：Jenkinsfile successfully validated.
```
