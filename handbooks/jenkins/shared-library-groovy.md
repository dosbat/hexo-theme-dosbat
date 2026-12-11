当公司微服务数量超过 20 个时，在每个代码仓库里复制粘贴数百行 `Jenkinsfile` 会演变成灾难——改一个 Harbor 地址、升级一次 SonarQube 参数就要提交上百个 PR。**Jenkins Shared Library（共享库）** 将 CI/CD 流程沉淀为版本化的工程代码，让业务仓库的 `Jenkinsfile` 精简到 **5~15 行声明式调用**。

---

## 一、Shared Library 标准目录规范

Shared Library 本质是一个独立的 Git 仓库，包含三个固定顶级目录：

```text
jenkins-shared-library/
├── vars/                          # 全局步骤（DSL 入口），文件名即函数名（驼峰命名）
│   ├── javaMicroservicePipeline.groovy   # 完整标准化 Java 流水线模板
│   ├── notifyWecom.groovy                # 企业微信 Markdown 通知封装
│   └── buildAndPushKaniko.groovy         # 统一镜像构建推送封装
├── src/com/example/ci/            # 标准 Groovy 类库（复杂工具逻辑、校验器、DTO）
│   ├── VersionHelper.groovy
│   └── HarborClient.groovy
└── resources/com/example/ci/      # 静态模板文件（PodTemplate YAML、Settings XML、脚本）
    ├── pod-java17.yaml
    └── maven-settings.xml
```

| 目录 | 定位与职责 | 调用方式 |
| :--- | :--- | :--- |
| **`vars/`** | 对业务方暴露的高层 DSL 函数，内部定义 `def call(Map config = [:])` | 直接在 Jenkinsfile 调用 `javaMicroservicePipeline(...)` |
| **`src/`** | 面向对象封装纯逻辑（如版本号计算、JSON 拼装），便于单元测试 | `import com.example.ci.VersionHelper` |
| **`resources/`** | 存放非 Groovy 配置文件，避免在代码里硬拼大段 YAML/XML | `libraryResource 'com/example/ci/pod-java17.yaml'` |

---

## 二、实战：封装企业级声明式流水线模板

### 1. 共享库入口：`vars/javaMicroservicePipeline.groovy`

Declarative Pipeline 支持直接写在共享库的 `call()` 方法内，由业务仓库按需传入少量差异参数：

```groovy
// vars/javaMicroservicePipeline.groovy
def call(Map cfg = [:]) {
  // 参数校验与默认值填充
  def appName     = cfg.appName ?: error('必须提供 appName 参数')
  def mavenArgs   = cfg.mavenArgs ?: '-B -T 1C clean package -DskipTests'
  def podYaml     = libraryResource('com/example/ci/pod-java17.yaml')
  def notifyGroup = cfg.notifyCredId ?: 'wecom-default-webhook'

  pipeline {
    agent {
      kubernetes {
        yaml podYaml
        defaultContainer 'maven'
      }
    }
    options {
      buildDiscarder(logRotator(numToKeepStr: '30'))
      timeout(time: 30, unit: 'MINUTES')
      timestamps()
      disableConcurrentBuilds(abortPrevious: true)
    }
    stages {
      stage('Compile & Package') {
        steps {
          sh "mvn ${mavenArgs}"
        }
      }
      stage('Build & Push Image') {
        steps {
          buildAndPushKaniko(
            appName: appName,
            registry: cfg.registry ?: 'harbor.example.com/apps',
            dockerfile: cfg.dockerfile ?: 'Dockerfile'
          )
        }
      }
    }
    post {
      failure {
        notifyWecom(credId: notifyGroup, status: 'FAILED', appName: appName)
      }
      fixed {
        notifyWecom(credId: notifyGroup, status: 'RECOVERED', appName: appName)
      }
    }
  }
}
```

### 2. 业务仓库极简 `Jenkinsfile`

在 **Manage Jenkins → System → Global Trusted Pipeline Libraries** 配置共享库名为 `corp-ci-lib` 后，业务仓库只需几行代码即可接入整套企业标准流水线：

```groovy
@Library('corp-ci-lib@v2.4.0') _     // 生产环境强制锁定 Git Tag 版本，严禁盲用 @main！

javaMicroservicePipeline(
  appName: 'order-service',
  mavenArgs: '-B -pl order-api -am clean package -DskipTests',
  notifyCredId: 'wecom-order-team'
)
```

> **生产踩坑**：切忌所有业务仓库都引用 `@main` 或 `@master`！一旦平台团队合入一个带 Bug 的共享库提交，全公司几百条流水线会瞬间集体挂掉。**最佳实践**：共享库遵循语义化版本（`v2.4.0`），稳定业务锁死 Tag，新功能先在 Canary 测试仓库用 `@feature/xxx` 验证后再发版。

---

## 三、CPS 序列化陷阱与 `@NonCPS` 正确用法

Jenkins Pipeline 底层使用 **CPS（Continuation-Passing Style）** 转换 Groovy 代码，以便在 Controller 重启后仍能从断点恢复执行。因此**所有跨越 Pipeline 步骤（如 `sh`、`echo`、`sleep`）的局部变量都必须实现 `java.io.Serializable`**，否则会直接抛出高频报错 `java.io.NotSerializableException`。

### 常见触发 `NotSerializableException` 的元凶与解法

| 报错对象 | 典型错误代码 | 正确修复方式 |
| :--- | :--- | :--- |
| **`java.util.regex.Matcher`** | `def m = (str =~ /v(\d+)/); sh "echo ${m[0][1]}"` | 提取字符串后立即置空 `m = null`，或放入 `@NonCPS` 方法 |
| **`groovy.json.internal.LazyMap`** | `def json = readJSON(...); json.each { ... }` | `readJSON` 返回可序列化对象，若用 `JsonSlurper` 必须换 **`JsonSlurperClassic`** |
| **Groovy 闭包 `.each` / `.collect`** | 在 `.each {}` 内调用 `sh` 或 `echo` | **改用传统 `for (int i = 0; i < list.size(); i++)`**，CPS 与 Groovy 高阶闭包长期存在兼容缺陷 |

```groovy
// src/com/example/ci/VersionHelper.groovy
package com.example.ci

import groovy.json.JsonSlurperClassic

class VersionHelper implements Serializable {
  private static final long serialVersionUID = 1L

  // 纯内存计算、绝不调用任何 Pipeline step（sh/echo 等）的方法标记 @NonCPS
  @NonCPS
  static String extractSemver(String rawTag) {
    def matcher = (rawTag =~ /^v?(\d+\.\d+\.\d+)/)
    return matcher ? matcher[0][1] : '0.0.0'
  }

  @NonCPS
  static Map parseJsonSafe(String text) {
    return new HashMap(new JsonSlurperClassic().parseText(text) as Map)
  }
}
```

> **红线警告**：在 `@NonCPS` 方法内部**绝对不能调用任何 Jenkins Pipeline Step**（如 `sh`、`echo`、`httpRequest`、`withCredentials`），否则会导致 Pipeline 状态机静默截断，后续所有步骤不执行且直接绿灯通过！

---

## 四、Script Security 沙箱治理策略

Jenkins 默认开启 Groovy Sandbox 沙箱，限制业务方在 `Jenkinsfile` 中随意调用 `java.io.File`、`Runtime.exec()` 或 `Jenkins.instance` 等高危 API（防止普通研发接管 Controller）。

- **Global Trusted Pipeline Libraries（推荐）**：将平台运维团队维护、受 Git 分支保护（Protected Branch + Code Review）的共享库配置在全局 **Trusted** 库中，**运行在沙箱之外**，可自由使用必要 API，避免管理员每天在 **In-process Script Approval** 页面点“Approve”。
- **Folder-level / Untrusted Libraries**：业务团队自建的文件夹级共享库**强制开启 Sandbox**，彻底隔离安全风险。
- **严禁**：在 Script Approval 中批准 `method jenkins.model.Jenkins getInstance` 或 `staticMethod java.lang.Runtime getRuntime` 给普通脚本。

---

## 五、共享库本地核验与安全审计命令

```bash
# 1. 使用 Groovy 语法检查器快速扫描共享库所有 .groovy 文件（可集成进共享库自身 CI）
find vars src -name '*.groovy' -print0 | xargs -0 -n1 groovyc -d /tmp/lib-check

# 2. 检查共享库中是否误用非序列化 JsonSlurper 或在 @NonCPS 内混入 sh 步骤
grep -rnE 'new JsonSlurper\(' vars/ src/
grep -rn -A 8 '@NonCPS' vars/ src/ | grep -E '\b(sh|bat|echo|withCredentials)\b'
```
