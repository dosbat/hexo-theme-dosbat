![Jenkins Controller-Agent 分布式构建架构](/manual-assets/diagrams/jenkins-architecture.svg)

Jenkins 是企业级 CI/CD 领域的事实标准之一。在生产环境中，Jenkins 绝不能以“单机跑所有编译任务”的玩具模式运行，而必须严格贯彻 **Controller（调度控制面）与 Agent（构建执行面）分离** 的分布式架构。理解其架构边界、版本选型与持久化目录结构，是构建稳定交付平台的第一步。

---

## 一、Controller 与 Agent 核心分工与零构建原则

Jenkins 2.263+ 已全面将旧称 Master/Slave 更名为 **Controller/Agent**，二者在安全边界与资源画像上截然不同：

| 节点角色 | 核心职责 | 资源画像 | 生产铁律 |
| :--- | :--- | :--- | :--- |
| **Controller** | 承载 Web UI/REST API、解析 Jenkinsfile、调度构建队列、加密托管 Credentials、接收 Webhook、管理插件 | **内存与高 IOPS 敏感**（大量小 XML 读写 + JVM 堆内存） | **设置 `numExecutors = 0`**，严禁在 Controller 本机执行任何业务编译或容器构建 |
| **Static Agent** | 常驻虚拟机/物理机，通过 SSH 或 Inbound WebSocket 接入，适合保留本地 `.m2`/pnpm/Docker BuildKit 热缓存 | CPU 与磁盘吞吐敏感 | 按工具链打标签（如 `java-maven`、`node-20`），开启磁盘水位自动下线监控 |
| **Dynamic Agent** | 基于 Kubernetes Plugin 按需秒级拉起多容器 Pod，构建结束即刻销毁，天然环境隔离 | 弹性算力池，峰值自动扩容 | 严格配置 `requests/limits` 与 PVC 依赖缓存，彻底消灭“构建机环境污染” |

> **生产踩坑**：为何必须严禁在 Controller 上直接跑构建？一方面，`mvn`/`npm`/`docker build` 极易触发内存飙升或磁盘打满，直接拖垮 Controller 导致全公司 CI/CD 瘫痪；另一方面，Controller 拥有 `JENKINS_HOME/secrets/master.key`，任何在 Controller 上运行的恶意或误操作构建脚本都可能读取整个平台的明文凭据。

---

## 二、版本选型与 `JENKINS_HOME` 核心目录解剖

生产环境**必须选择 LTS（Long-Term Support）版本**（如 `jenkins/jenkins:2.479.3-lts-jdk17` 或 `2.492.x-lts-jdk21`），每 12 周发布一次稳定基线，绝不追每周迭代的 Weekly 版。从 Jenkins 2.463 起，官方已全面要求 **JDK 17 或 JDK 21**（彻底废弃 JDK 11）。

`JENKINS_HOME`（容器默认 `/var/jenkins_home`，Linux 包安装默认 `/var/lib/jenkins`）是 Jenkins 唯一状态目录：

| 路径 | 作用说明 | 备份优先级 |
| :--- | :--- | :--- |
| `config.xml` | 全局系统配置、安全域、节点定义、视图配置 | **P0 必备** |
| `secrets/` | 含 `master.key` 与 `hudson.util.Secret`，所有凭据的加密根密钥 | **P0 最高机密（独立加密归档）** |
| `credentials.xml` | 经 `secrets/` 加密后的全局凭据密文库 | **P0 必备** |
| `jobs/` | 所有流水线配置（`config.xml`）及历史构建记录（`builds/`） | P1（仅备份配置与近期历史） |
| `plugins/` | 已安装插件的 `.jpi` 文件与解压目录 | P2（建议用 `plugins.txt` 重建） |
| `workspace/` / `caches/` | 临时代码工作区与缓存 | **排除备份**（可随时重建） |

---

## 三、生产级 Docker Compose 部署实战（推荐）

容器化部署推荐基于官方 LTS 镜像预装常用工具，并通过独立的数据卷持久化 `JENKINS_HOME`、锁定 JVM 堆内存与时区。

```yaml
# /opt/jenkins/docker-compose.yml
services:
  jenkins:
    image: jenkins/jenkins:2.479.3-lts-jdk17
    container_name: jenkins-controller
    restart: unless-stopped
    user: "1000:1000"                     # 固定 UID/GID，避免宿主机挂载目录权限错乱
    ports:
      - "127.0.0.1:8080:8080"             # 仅监听本机回环，强制走 Nginx HTTPS 反向代理
      - "0.0.0.0:50000:50000"             # Inbound Agent (JNLP) 通信端口，按需开放内网安全组
    environment:
      TZ: Asia/Shanghai
      JAVA_OPTS: >-
        -server
        -Xms4g -Xmx4g
        -XX:+UseG1GC
        -XX:+ExplicitGCInvokesConcurrent
        -XX:+HeapDumpOnOutOfMemoryError
        -XX:HeapDumpPath=/var/jenkins_home/oom-heapdump.hprof
        -Duser.timezone=Asia/Shanghai
        -Dhudson.model.DownloadService.noSignatureCheck=false
        -Djenkins.install.runSetupWizard=true
      JENKINS_OPTS: >-
        --httpPort=8080
        --sessionTimeout=480
        --sessionEviction=3600
    volumes:
      - /data/jenkins_home:/var/jenkins_home
    ulimits:
      nofile:
        soft: 65535
        hard: 65535
    healthcheck:
      test: ["CMD-SHELL", "curl -fsS http://127.0.0.1:8080/login >/dev/null || exit 1"]
      interval: 30s
      timeout: 5s
      retries: 5
      start_period: 90s
```

初始化宿主机目录并启动服务：

```bash
# 1. 创建数据目录并赋权给容器内 jenkins 用户（UID/GID 1000）
mkdir -p /data/jenkins_home && chown -R 1000:1000 /data/jenkins_home

# 2. 启动 Jenkins Controller
cd /opt/jenkins && docker compose up -d

# 3. 获取首次初始化管理员密码（完成初始化后可改为 JCasC 托管）
docker exec jenkins-controller cat /var/jenkins_home/secrets/initialAdminPassword
```

---

## 四、Linux 物理机 / 虚拟机 systemd 生产部署

在非容器化环境（如 Rocky Linux 9 / Ubuntu 22.04），推荐使用官方 APT/RPM 仓库安装并借助 `systemd drop-in` 覆盖 JVM 与文件描述符参数（**切勿直接修改 `/usr/lib/systemd/system/jenkins.service`**，否则升级包时会被覆盖）。

```bash
# Ubuntu / Debian 安装 OpenJDK 17 与 Jenkins LTS
sudo apt-get update && sudo apt-get install -y fontconfig openjdk-17-jre-headless
sudo wget -O /usr/share/keyrings/jenkins-keyring.asc \
  https://pkg.jenkins.io/debian-stable/jenkins.io-2023.key
echo "deb [signed-by=/usr/share/keyrings/jenkins-keyring.asc] https://pkg.jenkins.io/debian-stable binary/" \
  | sudo tee /etc/apt/sources.list.d/jenkins.list >/dev/null
sudo apt-get update && sudo apt-get install -y jenkins

# 使用 systemd override 持久化调优参数
sudo systemctl edit jenkins
```

在弹出的编辑器中写入以下 Drop-in 配置：

```ini
# /etc/systemd/system/jenkins.service.d/override.conf
[Service]
Environment="JENKINS_HOME=/data/jenkins_home"
Environment="JAVA_OPTS=-Djava.awt.headless=true -Xms4g -Xmx4g -XX:+UseG1GC -Duser.timezone=Asia/Shanghai"
Environment="JENKINS_LISTEN_ADDRESS=127.0.0.1"
Environment="JENKINS_PORT=8080"
LimitNOFILE=65535
LimitNPROC=16384
TimeoutStartSec=180
```

应用并启动：

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now jenkins
sudo systemctl status jenkins --no-pager
```

---

## 五、上线前生产基线核验命令

完成初始化并安装基础插件后，务必执行以下核验，确保无安全与性能隐患：

```bash
# 1. 验证 HTTP 响应头（确认 Jenkins 版本与无异常 500）
curl -sI http://127.0.0.1:8080/login | grep -E 'HTTP/|X-Jenkins'

# 2. 核验 JVM 实际生效参数与堆内存上限（确认 -Xms/-Xmx/G1GC 生效）
docker exec jenkins-controller jcmd 1 VM.flags 2>/dev/null || ps -ef | grep '[j]enkins.war'

# 3. 检查容器或宿主机文件描述符上限与当前已打开 FD
PID=$(pgrep -f 'jenkins.war' | head -n 1)
grep -E 'Max open files|Max processes' /proc/$PID/limits
echo "Current open FDs: $(ls /proc/$PID/fd | wc -l)"

# 4. 确认磁盘 I/O 与可用空间（JENKINS_HOME 建议预留 ≥ 30% 余量）
df -h /data/jenkins_home
```

> **上线必做清单**：进入 **Manage Jenkins → Nodes → Built-In Node → Configure**，立即将 **Number of executors** 设为 `0`；进入 **Manage Jenkins → System**，将 **Jenkins URL** 准确配置为外部 HTTPS 域名（如 `https://ci.example.com/`），否则 Webhook 回调与邮件/企微通知链接会全部错指 `localhost:8080`。
