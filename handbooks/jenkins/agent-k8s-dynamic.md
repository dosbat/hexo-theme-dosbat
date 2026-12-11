将构建任务从 Controller 剥离后，Agent 层的稳定性与弹性直接决定研发团队的交付效率。企业生产环境通常采用 **“静态构建节点（常驻热缓存）+ Kubernetes 动态 Pod（弹性隔离）”** 混合架构。本章详解两种接入模式的生产配置与避坑指南。

---

## 一、三种 Agent 接入模式选型对比

| 接入方式 | 建连方向 | 通信端口 | 核心优势 | 适用场景 |
| :--- | :--- | :--- | :--- | :--- |
| **SSH Agent** | Controller 主动连 Agent | Agent `22/TCP` | 运维最简单，Controller 自动推送 `remoting.jar` 并保持版本同步 | 内网 Linux 构建机、物理机、ARM/GPU 专机 |
| **Inbound WebSocket** | Agent 主动反连 Controller | Controller `443/HTTPS`（复用反代） | **无需开放 50000 端口**，轻松穿透单向防火墙/NAT | 跨 VPC、办公网构建机、Windows/macOS 节点 |
| **Kubernetes Dynamic Pod** | Controller 调 K8s API 创建 Pod，Pod 反连 | K8s API + `50000` 或 WebSocket | 秒级弹性扩缩、用完即毁零环境污染、不同项目按需指定镜像版本 | **云原生主力方案**，高并发多语言微服务构建 |

> **生产踩坑**：旧版 JNLP 协议依赖独立的 `50000/TCP` 端口，在经过 Nginx/SLB 反向代理或跨网段防火墙时极易出现心跳超时断连。现代 Jenkins（2.217+）的 Inbound Agent **强烈建议勾选 `Use WebSocket`**，直接复用 80/443 HTTPS 通道，免去 50000 端口暴露与 TCP 长连接空闲断开问题。

---

## 二、Linux SSH 静态 Agent 生产配置实战

### 1. 构建机初始化（严禁使用 root）

```bash
# 1. 在构建机安装与 Controller 主版本一致的 JDK 17、Git、Docker 等工具
sudo apt-get update && sudo apt-get install -y openjdk-17-jre-headless git curl jq

# 2. 创建专用非特权构建用户与工作目录
sudo useradd -m -s /bin/bash -d /home/jenkins jenkins
sudo mkdir -p /data/jenkins-agent /data/build-cache/{m2,pnpm}
sudo chown -R jenkins:jenkins /data/jenkins-agent /data/build-cache

# 3. 写入 Controller 生成的 Ed25519 公钥（禁止密码登录）
sudo -u jenkins mkdir -p /home/jenkins/.ssh && sudo chmod 700 /home/jenkins/.ssh
echo "ssh-ed25519 AAAA... jenkins-controller" | sudo -u jenkins tee /home/jenkins/.ssh/authorized_keys
sudo chmod 600 /home/jenkins/.ssh/authorized_keys
```

### 2. Controller 端关键配置参数

在 **Manage Jenkins → Nodes → New Node** 中重点注意以下三项：

- **Remote root directory**：`/data/jenkins-agent`（务必挂载在独立大容量数据盘，勿放在 `/` 根分区）。
- **Labels**：`linux-amd64 java17 maven docker`（空格分隔，Pipeline 通过 `agent { label 'java17 && docker' }` 精准调度）。
- **Usage**：选择 **Only build jobs with label expressions matching this node**（防止未指定标签的任务误打到专用节点）。
- **Host Key Verification Strategy**：生产环境选择 **Known hosts file Verification Strategy**（先在 Controller 执行 `ssh-keyscan -H <agent_ip> >> ~/.ssh/known_hosts`），严禁使用 `Non verifying`。

---

## 三、Inbound WebSocket Agent（systemd 守护）

对于位于防火墙后或 Windows/macOS 的节点，使用 `inbound-agent` 主动反连并通过 `systemd` 保活：

```ini
# /etc/systemd/system/jenkins-agent.service
[Unit]
Description=Jenkins Inbound WebSocket Agent
After=network-online.target
Wants=network-online.target

[Service]
User=jenkins
WorkingDirectory=/data/jenkins-agent
ExecStart=/usr/bin/java -Xmx1g -jar /data/jenkins-agent/agent.jar \
  -url https://ci.example.com/ \
  -secret @/etc/jenkins-agent/secret-file \
  -name "edge-node-01" \
  -webSocket \
  -workDir "/data/jenkins-agent"
Restart=always
RestartSec=10
LimitNOFILE=65535

[Install]
WantedBy=multi-user.target
```

> **安全提示**：使用 `-secret @/etc/jenkins-agent/secret-file`（权限 `600`）从文件读取密钥，避免明文 `-secret` 出现在 `ps -ef` 进程列表中被同机其他用户窥探。

---

## 四、Kubernetes 动态弹性 Agent 生产实战

安装官方 **Kubernetes Plugin** 后，在 **Manage Jenkins → Clouds → New cloud** 中配置 K8s 集群连接（若 Jenkins 部署在集群内，直接复用 Pod ServiceAccount，无需手动填 Kubeconfig）。

### 1. 最小权限 RBAC（独立 `jenkins-agents` 命名空间）

```yaml
# jenkins-agent-rbac.yaml
apiVersion: v1
kind: Namespace
metadata:
  name: jenkins-agents
---
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: jenkins-agent-manager
  namespace: jenkins-agents
rules:
  - apiGroups: [""]
    resources: ["pods", "pods/exec", "pods/log", "events", "secrets", "configmaps"]
    verbs: ["create", "delete", "get", "list", "patch", "update", "watch"]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  name: jenkins-agent-manager-binding
  namespace: jenkins-agents
subjects:
  - kind: ServiceAccount
    name: jenkins-controller
    namespace: devops
roleRef:
  kind: Role
  name: jenkins-agent-manager
  apiGroup: rbac.authorization.k8s.io
```

### 2. Pipeline 内联多容器 `PodTemplate`（推荐模式）

将 Pod 模板直接定义在 `Jenkinsfile` 或 Shared Library 中，实现**构建环境版本随代码演进**。同 Pod 内所有容器共享 `/home/jenkins/agent` 工作区，无需跨容器拷贝源码：

```groovy
pipeline {
  agent {
    kubernetes {
      cloud 'prod-k8s'
      namespace 'jenkins-agents'
      idleMinutes 2                      // 保留 2 分钟热复用，避免高频构建反复冷启动
      yaml '''
apiVersion: v1
kind: Pod
metadata:
  labels:
    jenkins-agent: java-kaniko
spec:
  serviceAccountName: default
  securityContext:
    fsGroup: 1000
  containers:
    - name: jnlp
      image: jenkins/inbound-agent:3283.v92c105e0f819-1-jdk17
      resources:
        requests: { cpu: "200m", memory: "512Mi" }
        limits:   { cpu: "500m", memory: "1Gi" }
    - name: maven
      image: maven:3.9.9-eclipse-temurin-17-alpine
      command: ["sleep"]
      args: ["infinity"]
      resources:
        requests: { cpu: "1000m", memory: "2Gi" }
        limits:   { cpu: "2000m", memory: "4Gi" }
      volumeMounts:
        - name: m2-cache
          mountPath: /root/.m2/repository
    - name: kaniko
      image: gcr.io/kaniko-project/executor:v1.23.2-debug
      command: ["sleep"]
      args: ["infinity"]
      resources:
        requests: { cpu: "1000m", memory: "1Gi" }
        limits:   { cpu: "2000m", memory: "2Gi" }
      volumeMounts:
        - name: harbor-docker-config
          mountPath: /kaniko/.docker
  volumes:
    - name: m2-cache
      persistentVolumeClaim:
        claimName: jenkins-maven-cache-pvc   # RWX (NFS/CephFS) 共享依赖缓存
    - name: harbor-docker-config
      secret:
        secretName: harbor-push-secret
        items:
          - key: .dockerconfigjson
            path: config.json
'''
    }
  }
  stages {
    stage('Build') {
      steps {
        container('maven') {
          sh 'mvn -B -T 1C clean package -DskipTests'
        }
      }
    }
  }
}
```

> **生产踩坑**：
> 1. 业务工具容器（如 `maven`、`kaniko`、`node`）必须覆盖 `command: ["sleep"], args: ["infinity"]`（或 `cat` 配合 `tty: true`），否则容器启动后立即 `Completed` 退出导致 Pod 进入 `CrashLoopBackOff`。
> 2. **Kaniko 必须使用 `-debug` 后缀镜像**，因为标准精简镜像没有 `/bin/sh`，Jenkins 无法通过 `exec` 在容器内执行 `sh` 步骤。
> 3. 多 Pod 并发写同一个 RWX PVC 的 `.m2/repository` 时，Maven 3.9+ 建议加 `-Daether.syncContext.named.factory=file-lock`，防止并发下载损坏 `.jar` 文件。

---

## 五、节点健康核验与容量诊断命令

```bash
# 1. 静态节点侧检查 remoting 进程与连接状态
ps -ef | grep -E 'remoting|agent\.jar'
ss -antp | grep -E ':50000|:443'

# 2. K8s 动态 Agent 观测：查看正在运行及 Pending 的构建 Pod 与事件
kubectl -n jenkins-agents get pods -o wide
kubectl -n jenkins-agents get events --sort-by='.lastTimestamp' | tail -n 20

# 3. 排查僵尸 Agent Pod（如 Controller 重启后遗留超过 2 小时的孤儿 Pod）
kubectl -n jenkins-agents get pods -l jenkins=slave --no-headers \
  | awk '$5 ~ /[0-9]+h|[0-9]+d/ {print $1, $3, $5}'
```
