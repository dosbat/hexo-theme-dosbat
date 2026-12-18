<!-- 中文整理版 · 参考 Docker 官方文档 · Dosbat 改写，保留来源与许可 -->
## Docker Engine 的完整调用链路

早期 Docker 是一个高度耦合的单体守护进程，随着容器生态向模块化与 OCI 标准化演进，现代 Docker Engine 已经拆分为清晰的四层协同架构：`docker` CLI → `dockerd` → `containerd` → `containerd-shim-runc-v2` → `runc`。

![Docker Engine 与 containerd/runc 运行时架构](/manual-assets/diagrams/docker-engine-architecture.svg)

*图：从命令行请求到 Linux 内核隔离进程的完整调用链路，每个组件承担单一边界职责。*

各层职责与进程模型如下：

1. **Docker CLI（`docker`）**：纯客户端工具，将子命令转换为 HTTP/REST 请求（Docker Engine API），通过本地 Unix Socket 或 SSH / TLS 通道发送给服务端。
2. **Docker Daemon（`dockerd`）**：顶层引擎守护进程，负责 API 鉴权、镜像构建调度（BuildKit）、容器网络（libnetwork）、数据卷管理、日志驱动管线以及插件扩展。它不直接调用内核 `clone()` 系统调用，而是作为 gRPC 客户端调用 `containerd`。
3. **containerd**：CNCF 毕业级工业容器运行时，负责容器生命周期编排、镜像拉取与推送、快照（Snapshotter）管理以及底层 Shim 调度。
4. **containerd-shim-runc-v2**：**每个运行中的容器（或 Pod）对应一个常驻的轻量级 Shim 进程**。它是解耦容器与控制面守护进程的关键——当 `runc` 完成内核命名空间创建并 `exec` 业务进程后，`runc` 会立即退出，由 Shim 接管容器进程的父进程身份、标准输入输出（stdio）管道以及退出码回收。
5. **runc**：符合 OCI Runtime Spec 的命令行执行器，通过 `clone`、`pivot_root`、`setns`、配置 cgroups 与 seccomp BPF 规则将容器拉起后即功成身退。

正因为存在 Shim 中间层，`containerd` 或 `dockerd` 升级重启时，容器进程并不会因为父进程消失而被内核连带杀死——这正是下一节 `live-restore` 特性的底层基础。

## 守护进程配置（daemon.json）与 Live Restore

生产环境管理 `dockerd` 的首选方式是统一维护 `/etc/docker/daemon.json`，而不是把一堆命令行参数散落在 systemd 启动脚本里。一份面向生产服务器的基础配置模板如下：

```json
{
  "storage-driver": "overlay2",
  "exec-opts": ["native.cgroupdriver=systemd"],
  "log-driver": "json-file",
  "log-opts": {
    "max-size": "50m",
    "max-file": "5",
    "compress": "true"
  },
  "live-restore": true,
  "default-address-pools": [
    {
      "base": "172.26.0.0/16",
      "size": 24
    }
  ],
  "icc": false,
  "no-new-privileges": true,
  "userland-proxy": false
}
```

配置修改完成后，可以通过发送 `SIGHUP` 信号实现热加载（仅对支持热重载的字段如 `live-restore`、部分调试参数生效，存储驱动与地址池变更仍需重启）：

```bash
# 先校验 JSON 语法，避免配置写错导致 dockerd 启动崩溃
jq empty /etc/docker/daemon.json

# 尝试无中断重载配置，随后通过 journald 确认无报错
sudo systemctl reload docker
sudo journalctl -u docker.service -n 30 --no-pager
```

### `live-restore` 的工作原理与适用限制

开启 `"live-restore": true` 后，执行 `systemctl restart docker` 或对 Docker Engine 进行小版本安全补丁升级时，`dockerd` 会在退出前保留所有运行中容器的 Shim 句柄，重启后再重新接管这些容器状态，从而避免宿主机上所有业务容器集体中断。

但运维中必须清楚以下**生产边界条件**：

- **跨大版本升级风险**：若 `containerd` 或 Shim 协议发生破坏性变化，重启后可能无法重新接管旧 Shim，升级前务必查阅 Release Notes 并在预发节点演练。
- **不兼容 Swarm Mode**：Swarm 集群要求节点守护进程离线时尽快触发任务重调度，因此 Swarm 节点禁止启用 `live-restore`。
- **容器日志缓冲有限**：在 `dockerd` 重启窗口期内，如果容器高频输出 stdout/stderr 且日志驱动为阻塞模式，填满管道缓冲（Linux 默认 64 KB）后会短暂挂起容器写操作。建议停机窗口控制在数秒内。

## 远程连接机制：Unix Socket、SSH Context 与 mTLS

`dockerd` 默认仅监听本地 Unix Domain Socket（`/var/run/docker.sock`），这在单机运维时既高效又避免了网络暴露面。若需要从跳板机或 CI 节点管理多台宿主机，严禁开启明文 TCP `2375` 端口——任何能访问该端口的攻击者都能通过挂载宿主机 `/` 根目录在 3 秒内拿到物理机 root 权限。

| 连接方式 | 监听端点 | 认证与加密机制 | 生产推荐度与适用场景 |
| --- | --- | --- | --- |
| 本地 Unix Socket | `unix:///var/run/docker.sock` | 依赖文件系统 UID/GID 权限 | **推荐**（单机本地运维；注意 `docker` 组等价 root） |
| **SSH Context** | `ssh://ops@10.0.10.20:22` | 复用现有 SSH 公钥、堡垒机与 MFA | **强烈推荐**（跨机运维零额外证书管理成本） |
| TLS 双向认证（mTLS） | `tcp://0.0.0.0:2376` | 自建 CA 签发服务端与客户端证书 | 仅限自动化平台通过 API 直连且无法走 SSH 时使用 |
| 明文 TCP | `tcp://0.0.0.0:2375` | **无认证、无加密** | **绝对禁止**（内网同样禁止，存在横向渗透高危风险） |

使用 `docker context` 通过 SSH 安全切换远端主机是最优雅的日常方案：

```bash
# 1. 创建指向生产宿主机的 SSH 上下文（前提：已配置好 ~/.ssh/config 与免密公钥）
docker context create prod-node-01 \
  --description "Production Docker Host 01" \
  --docker "host=ssh://ops@10.0.10.20"

# 2. 临时针对远端节点执行单条命令（不改变全局默认上下文，防误操作）
docker --context prod-node-01 ps

# 3. 如需连续操作再切换，并在结束后切回 default
docker context use prod-node-01
docker context use default
```

## 经典陷阱：systemd Drop-in 与 daemon.json 的启动冲突

在 Ubuntu/Debian/RHEL 上安装 Docker 后，系统自带的 `/lib/systemd/system/docker.service` 默认包含：

```ini
ExecStart=/usr/bin/dockerd -H fd:// --containerd=/run/containerd/containerd.sock
```

如果运维人员既没有改动 systemd unit，又在 `/etc/docker/daemon.json` 里添加了 `"hosts": ["unix:///var/run/docker.sock", "tcp://127.0.0.1:2376"]`，重启 `docker.service` 时会直接启动失败，并在日志中抛出经典错误：

```text
unable to configure the Docker daemon with file /etc/docker/daemon.json:
the following directives are specified both as a flag and in the configuration file:
hosts: (from flag: [fd://], from file: [unix:///var/run/docker.sock tcp://127.0.0.1:2376])
```

**正确修复方式**：不要直接编辑 `/lib/systemd/system/docker.service`（软件包升级时会被覆盖），而应使用 `systemctl edit docker.service` 创建 Drop-in 覆盖文件（位于 `/etc/systemd/system/docker.service.d/override.conf`），且**必须先用空 `ExecStart=` 清空原有参数**：

```ini
[Service]
ExecStart=
ExecStart=/usr/bin/dockerd --containerd=/run/containerd/containerd.sock
```

保存后执行 `sudo systemctl daemon-reload && sudo systemctl restart docker` 即可让 `daemon.json` 完全接管 `hosts` 配置。

## 内核隔离基石：Namespaces 与 Cgroups v2 剖析

容器并非魔法，它完全建立在 Linux 内核的两组基础子系统之上：

- **Namespaces（决定进程“能看到什么”）**：
  - `mnt`：挂载点隔离，容器看到独立的根文件系统。
  - `pid`：进程号隔离，容器内主进程看到自己为 PID 1。
  - `net`：网络栈隔离，拥有独立的网卡（veth pair）、IP、路由表与 iptables 规则。
  - `ipc`：共享内存、信号量与消息队列隔离。
  - `uts`：主机名（Hostname）与域名隔离。
  - `user`：UID/GID 映射隔离，支持容器内 root 映射为宿主机普通非特权用户。
  - `cgroup`：隐藏宿主机其他控制组视图，防止容器读取到宿主机全局内存/CPU 误导运行时。
- **Cgroups v2（决定进程“能用多少”）**：统一层级树（Unified Hierarchy），通过 `/sys/fs/cgroup/system.slice/docker-<id>.scope/` 下的 `cpu.max`、`memory.max`、`pids.max`、`io.max` 文件对容器资源进行精确硬限额与记账。

在生产排障时，当容器镜像精简到连 `sh`、`ss`、`tcpdump` 都没有（例如 `distroless` 或 `scratch`），可以直接在宿主机上借助 PID 与 `nsenter` 透视容器命名空间：

```bash
# 1. 获取目标容器在宿主机上的真实主进程 PID
PID=$(docker inspect --format '{{.State.Pid}}' my-api)

# 2. 查看该进程关联的所有 Linux 命名空间
sudo lsns -p "$PID"

# 3. 仅进入容器的网络命名空间，借用宿主机的 ss / ip / tcpdump 工具排障！
sudo nsenter -t "$PID" -n ss -tulpn
sudo nsenter -t "$PID" -n ip route

# 4. 查看容器在 Cgroups v2 中的实际路径与内存峰值
cat "/proc/$PID/cgroup"
CGROUP_PATH=$(awk -F: '{print $3}' "/proc/$PID/cgroup")
cat "/sys/fs/cgroup${CGROUP_PATH}/memory.current"
cat "/sys/fs/cgroup${CGROUP_PATH}/memory.max"
```

此外，如果怀疑 `dockerd` 假死但容器本身仍在运行，可以通过 `containerd` 原生工具 `ctr` 绕过 `dockerd` 直接巡检底层任务状态：

```bash
# Docker 创建的容器统一存放在 containerd 的 moby 命名空间中
sudo ctr -n moby containers ls
sudo ctr -n moby tasks ls
```

理解了客户端、守护进程、Shim 与 Linux 内核的协作方式后，下一步可以前往[Ubuntu 安装 Docker Engine](../install/)完成一套符合生产规范的宿主机部署。
