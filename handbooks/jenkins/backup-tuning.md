![Jenkins JCasC 配置即代码与高可用灾备架构](/manual-assets/diagrams/jenkins-ha-backup.svg)

随着流水线从几十条增长到上千条，Jenkins 运维会迅速面临三大瓶颈：**JVM GC 停顿导致 Web UI 卡死**、**构建历史膨胀占满磁盘与 inode**、以及 **Controller 单点故障后难以快速重建**。本章系统落地 JVM 调优、JCasC 配置即代码与生产级高可用灾备方案。

---

## 一、JVM 内存规划与 G1GC 生产调优

Jenkins Controller 是典型的多对象、中等生命周期 Java 应用（解析海量 XML 与 Pipeline CPS 状态）。生产铁律：**`-Xms` 与 `-Xmx` 必须设为相等**（避免堆动态扩缩触发 Full GC），且在容器内**堆内存上限不超过容器 `limits.memory` 的 70%**（预留 30% 给 Metaspace、线程栈与 Page Cache）。

| 集群规模 | 活跃 Job 数 / 并发 Agent | 推荐宿主机/Pod 规格 | JVM 堆配比（`-Xms`/`-Xmx`） |
| :--- | :--- | :--- | :--- |
| **小型团队** | < 100 Jobs / < 10 并发 | 2C 4G | `-Xms2g -Xmx2g` |
| **中型企业** | 100~500 Jobs / 10~40 并发 | 4C 8G ~ 8C 16G | `-Xms6g -Xmx6g` ~ `-Xms10g -Xmx10g` |
| **大型平台** | 500+ Jobs / 40+ 并发 | 16C 32G（或按业务域拆多 Controller） | `-Xms16g -Xmx16g`（**单实例堆建议 ≤ 24G**） |

### 生产推荐 JDK 17/21 `JAVA_OPTS` 模板

```bash
JAVA_OPTS="\
  -server \
  -Xms8g -Xmx8g \
  -XX:+UseG1GC \
  -XX:MaxGCPauseMillis=200 \
  -XX:+ParallelRefProcEnabled \
  -XX:+ExplicitGCInvokesConcurrent \
  -XX:+AlwaysPreTouch \
  -XX:+HeapDumpOnOutOfMemoryError \
  -XX:HeapDumpPath=/var/jenkins_home/heapdumps/ \
  -Xlog:gc*,gc+age=trace:file=/var/jenkins_home/logs/gc.log:time,uptime,level,tags:filecount=5,filesize=20m \
  -Djava.awt.headless=true \
  -Duser.timezone=Asia/Shanghai"
```

---

## 二、JCasC（Configuration as Code）配置即代码实战

手动在 Web UI 点几十个页面配置 Jenkins 是灾备与审计的噩梦。通过 **Configuration as Code (`configuration-as-code`)** 插件 + **`plugins.txt` 版本锁定**，可将整个 Controller 的全局设置、安全域、RBAC、K8s Cloud 与共享库全部纳入 Git 管理：

### 1. 不可变镜像 `Dockerfile` 与 `plugins.txt`

```dockerfile
# Dockerfile
FROM jenkins/jenkins:2.479.3-lts-jdk17
COPY --chown=jenkins:jenkins plugins.txt /usr/share/jenkins/ref/plugins.txt
RUN jenkins-plugin-cli --plugin-file /usr/share/jenkins/ref/plugins.txt
ENV CASC_JENKINS_CONFIG=/var/jenkins_home/casc_configs/jenkins.yaml
```

```text
# plugins.txt（严格锁定版本，杜绝自动升级引发插件冲突）
configuration-as-code:1850.va_a_8c31d3158b_
workflow-aggregator:600.vb_57cdd26fdd7
kubernetes:4295.v7fa_01b_309c95
role-strategy:730.vea_700c360521
prometheus:765.ve0c7c0077a_88
timestamper:1.27
```

### 2. 核心 `jenkins.yaml` 片段（支持 `${ENV_VAR}` 密文注入）

```yaml
# /var/jenkins_home/casc_configs/jenkins.yaml
jenkins:
  systemMessage: "Production Jenkins Controller (Managed by JCasC - Do NOT edit via UI)"
  numExecutors: 0
  mode: EXCLUSIVE
  remotingSecurity:
    enabled: true
  authorizationStrategy:
    roleBased:
      roles:
        global:
          - name: "admin"
            permissions: ["Overall/Administer"]
            assignments: ["sre-team"]
          - name: "authenticated"
            permissions: ["Overall/Read"]
            assignments: ["authenticated"]
unclassified:
  location:
    url: "https://ci.example.com/"
    adminAddress: "sre@example.com"
  globalLibraries:
    libraries:
      - name: "corp-ci-lib"
        defaultVersion: "v2.4.0"
        retriever:
          modernSCM:
            scm:
              git:
                remote: "https://gitlab.example.com/devops/jenkins-shared-library.git"
                credentialsId: "gitlab-readonly-token"
```

---

## 三、单活高可用（Active-Passive）与严禁双活原理

> **生产踩坑**：开源版 Jenkins Controller **架构上不支持多活（Active-Active）**！它把配置和构建状态直接以 XML 文件形式缓存在内存并异步刷盘。如果把两个 Controller 同时挂载到同一个 NFS 共享目录，几分钟内就会因为双写并发覆盖导致 `config.xml` 与构建队列彻底损坏！

生产正确的高可用模式是 **Active-Passive 单活 + 自动故障转移**：
- 在 Kubernetes 中使用 `Deployment`（`replicas: 1`，**更新策略必须为 `strategy.type: Recreate`**，绝不能用 `RollingUpdate`！）挂载 `ReadWriteOnce` 高性能云盘 PVC（EBS / Ceph RBD）；
- 配置合理的 `startupProbe`（如 `failureThreshold: 30, periodSeconds: 10` 给足启动加载时间）与 `livenessProbe`（`httpGet /login`）；
- 当宿主机宕机时，K8s 自动在健康节点重建 Controller 并重新挂载 PVC，配合 JCasC 实现 **RTO < 3 分钟**。

---

## 四、分级备份、构建历史清理与迁移演练 SOP

### 1. 定时脚本备份核心状态并异地上传（排除膨胀垃圾目录）

```bash
#!/usr/bin/env bash
# /opt/scripts/backup-jenkins.sh（每日凌晨 02:00 cron 执行）
set -euo pipefail
DATE=$(date +%F_%H%M)
SRC="/data/jenkins_home"
DST="/data/backups/jenkins-${DATE}.tar.gz"

# 1. 打包核心配置、任务定义与凭据，严格排除 workspace/war/caches/大体积构建日志
tar --warning=no-file-changed -czf "$DST" \
  --exclude='workspace*' \
  --exclude='caches' \
  --exclude='war' \
  --exclude='logs' \
  --exclude='heapdumps' \
  --exclude='jobs/*/builds/*/archive' \
  -C "$SRC" config.xml credentials.xml secrets users jobs plugins

# 2. 加密上传至异地对象存储（如 S3 / 阿里云 OSS / MinIO）并本地保留 7 天
aws s3 cp "$DST" "s3://corp-dr-backups/jenkins/" --sse AES256
find /data/backups -name 'jenkins-*.tar.gz' -mtime +7 -delete
```

### 2. 全局历史清理与迁移核验命令

```bash
# 1. 排查占用磁盘 Top 15 的 Job 目录（常因未配 buildDiscarder 导致单 Job 吃掉 50GB）
du -sh /data/jenkins_home/jobs/* 2>/dev/null | sort -hr | head -n 15

# 2. 跨机迁移前务必核验 secrets/ 完整性（缺失 master.key 将导致全部 credentials.xml 无法解密！）
ls -lh /data/jenkins_home/secrets/{master.key,hudson.util.Secret}

# 3. 检查 GC 日志中是否存在频繁 Full GC 或停顿 > 1s 的异常毛刺
grep -E 'Pause Full|Pause Young.*[0-9]{4}\.[0-9]+ms' /var/jenkins_home/logs/gc.log | tail -n 20
```
