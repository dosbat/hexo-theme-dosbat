CI 阶段最直观的痛点是 **构建太慢**（每次重新拉取几百 MB 的 Maven/npm 依赖动辄 8~15 分钟）与 **质量失控**（带单测失败、高危 Bug 或低覆盖率的代码直接流向测试/生产环境）。本章提供 Java（Maven/Gradle）与 Node.js（pnpm）的缓存加速方案，以及 SonarQube 质量门禁自动阻断实战。

---

## 一、依赖缓存加速策略对比

| 构建栈 | 缓存核心目录 | 推荐加速参数与工程手段 | 典型提速效果 |
| :--- | :--- | :--- | :--- |
| **Java Maven** | `~/.m2/repository` | 挂载持久化 PVC/本地卷 + `-T 1C` 多线程编译 + Nexus/Harbor 内网私有镜像源 + `mvn -B` 批处理模式 | 8min → **1.5min** |
| **Java Gradle** | `~/.gradle/caches` | 挂载持久化卷 + `--build-cache` + `--no-daemon`（短命容器内禁开常驻守护进程防 OOM） | 6min → **1min** |
| **Node.js 前端** | `~/.local/share/pnpm/store` | **用 `pnpm` 替代 `npm`**（硬链接全局 Store，零重复下载）+ `pnpm install --frozen-lockfile` | 5min → **40s** |

> **生产踩坑**：在 K8s 动态 Pod 环境中，切勿把整个 `node_modules/` 挂载为跨任务共享 PVC！不同分支的依赖树版本差异会导致 `node_modules` 冲突损坏。正确做法是**只挂载全局下载缓存目录**（如 `.m2/repository`、`~/.gradle/caches`、`pnpm-store`），而工作区内的 `target/` 与 `node_modules/` 每次随 Pod 干净重建。

---

## 二、Java Maven + JUnit/JaCoCo + SonarQube 质量门禁实战

### 1. 前置准备

1. 在 Jenkins 安装 **SonarQube Scanner**、**JUnit**、**JaCoCo**（或 **Code Coverage API**）插件。
2. 在 **Manage Jenkins → System → SonarQube servers** 中添加服务器（命名 `prod-sonar`），填入地址与 `Secret text` 类型 Token。
3. **关键步骤**：在 SonarQube 后台 **Administration → Configuration → Webhooks** 中添加回调地址 `https://ci.example.com/sonarqube-webhook/`，否则 `waitForQualityGate` 会永久卡住直到超时！

### 2. 生产级 Java CI `Jenkinsfile`

```groovy
pipeline {
  agent { label 'java17-maven' }
  options {
    buildDiscarder(logRotator(numToKeepStr: '30'))
    timeout(time: 25, unit: 'MINUTES')
    timestamps()
  }
  environment {
    MAVEN_OPTS = '-Xmx2048m -Djava.awt.headless=true'
    M2_REPO    = '/data/build-cache/m2/repository'
  }
  stages {
    stage('Compile & Unit Test') {
      steps {
        // -B 禁用进度条刷屏；-T 1C 按核数并行模块编译；file-lock 防止多任务并发写坏本地仓
        sh '''
          mvn -B -T 1C \
            -Dmaven.repo.local="$M2_REPO" \
            -Daether.syncContext.named.factory=file-lock \
            clean verify jacoco:report
        '''
      }
      post {
        always {
          junit allowEmptyResults: false, testResults: '**/target/surefire-reports/*.xml'
          archiveArtifacts artifacts: '**/target/*.jar', fingerprint: true, onlyIfSuccessful: true
        }
      }
    }

    stage('SonarQube Scan') {
      steps {
        withSonarQubeEnv('prod-sonar') {
          sh '''
            mvn -B -Dmaven.repo.local="$M2_REPO" sonar:sonar \
              -Dsonar.projectKey="${JOB_BASE_NAME}" \
              -Dsonar.branch.name="${BRANCH_NAME}" \
              -Dsonar.coverage.jacoco.xmlReportPaths=target/site/jacoco/jacoco.xml
          '''
        }
      }
    }

    stage('Quality Gate') {
      steps {
        timeout(time: 5, unit: 'MINUTES') {
          // 门禁不通过（如新代码覆盖率 < 80% 或存在阻断级漏洞）自动终止流水线
          waitForQualityGate abortPipeline: true
        }
      }
    }
  }
}
```

### 3. Gradle 缓存与并发调优要点

若项目使用 Gradle，替换编译阶段为：

```bash
./gradlew --no-daemon --build-cache --parallel \
  -Dorg.gradle.jvmargs="-Xmx2g -XX:+UseG1GC" \
  -g /data/build-cache/gradle \
  clean test jacocoTestReport bootJar
```

---

## 三、Node.js 前端（pnpm + ESLint + Vitest + 构建产物）实战

现代前端项目（Vue 3 / React / Next.js）强烈建议统一使用 **Corepack + pnpm** 并开启 `NODE_OPTIONS` 内存护栏，避免打包阶段触发 V8 默认堆上限导致 `JavaScript heap out of memory`：

```groovy
pipeline {
  agent { label 'node20-frontend' }
  options {
    buildDiscarder(logRotator(numToKeepStr: '30'))
    timeout(time: 20, unit: 'MINUTES')
    timestamps()
  }
  environment {
    PNPM_STORE_DIR = '/data/build-cache/pnpm-store'
    NODE_OPTIONS   = '--max-old-space-size=4096'
    CI             = 'true'
  }
  stages {
    stage('Install Dependencies') {
      steps {
        sh '''
          corepack enable
          pnpm config set store-dir "$PNPM_STORE_DIR"
          pnpm config set registry https://registry.npmmirror.com
          pnpm install --frozen-lockfile --prefer-offline
        '''
      }
    }

    stage('Lint & Unit Test') {
      parallel {
        stage('ESLint & TypeCheck') {
          steps { sh 'pnpm run lint && pnpm run type-check' }
        }
        stage('Vitest Coverage') {
          steps { sh 'pnpm run test:ci' }
        }
      }
    }

    stage('Build Dist') {
      steps {
        sh 'pnpm run build'
        sh 'tar -czf dist-${BUILD_NUMBER}.tar.gz -C dist .'
      }
      post {
        success {
          archiveArtifacts artifacts: 'dist-*.tar.gz', fingerprint: true
        }
      }
    }
  }
  post {
    always { cleanWs(deleteDirs: true, notFailBuild: true) }
  }
}
```

> **生产踩坑**：
> 1. 必须使用 **`pnpm install --frozen-lockfile`**（或 `npm ci`），绝不要在 CI 中跑裸 `npm install`——后者会自动漂移升级次版本依赖，导致“本地正常、线上白屏”的幽灵故障。
> 2. 定期清理构建机缓存卷，防止 `.m2` 与 `pnpm-store` 长期只增不减占满磁盘。

---

## 四、缓存定时瘦身与门禁排查命令

```bash
# 1. 每周定时清理 30 天未访问的 Maven 依赖与 pnpm 孤儿包（加入构建机 crontab）
find /data/build-cache/m2/repository -type f -atime +30 -delete
pnpm store prune --store-dir /data/build-cache/pnpm-store

# 2. 验证 SonarQube Webhook 是否能正常连通 Jenkins（在 SonarQube 节点测试）
curl -fsS -I https://ci.example.com/sonarqube-webhook/

# 3. 检查当前构建工作区与缓存卷空间占比
du -sh /data/build-cache/* /data/jenkins-agent/workspace/* 2>/dev/null | sort -hr | head -n 15
```
