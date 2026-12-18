<!-- 中文整理版 · 参考 Docker 官方文档 · Dosbat 改写，保留来源与许可 -->
## Docker Engine 的工程定位与核心价值

Docker Engine 是一套面向 Linux 内核隔离能力的容器运行时与构建管理平台。从操作系统视角看，容器并不是“轻量级虚拟机”，而是**受命名空间（Namespaces）隔离、受控制组（Cgroups）限额、拥有独立联合文件系统视图的一组宿主机进程**。所有容器与宿主机共享同一个 Linux 内核，因此启动容器几乎没有内核引导开销，通常在数十至数百毫秒内即可完成就绪，内存额外损耗也远低于传统 Hypervisor 虚拟化。

在现代后端与基础设施工程中，Docker Engine 解决了三个长期痛点：

1. **交付物不可变性（Immutable Artifact）**：将二进制文件、语言运行时、系统库与默认配置打包为按内容寻址的分层镜像，消除“开发机正常、测试/生产环境缺依赖”的环境漂移。
2. **资源与进程边界可控**：通过内核原生隔离机制限定单个服务的 CPU、内存、PID 数与网络拓扑，避免单个故障进程拖垮整台宿主机。
3. **标准化生态接口**：Docker 推动并遵循 OCI（Open Container Initiative）规范，使得构建产物可在单机 Docker Engine、Kubernetes（containerd / CRI-O）及各类云容器服务之间无损流转。

![Docker Engine 与 containerd/runc 运行时架构](/manual-assets/diagrams/docker-engine-architecture.svg)

*图：Docker CLI 通过 REST API 与 `dockerd` 通信，`dockerd` 经由 gRPC 将容器生命周期委托给 `containerd`，最终由 `containerd-shim-runc-v2` 与 `runc` 调用 Linux 内核机制启动隔离进程。*

## 容器与虚拟机的架构对比

在规划生产基础设施时，不能把容器当成虚拟机的完全替代品。两者在隔离边界、密度和适用场景上存在本质差异，实践中往往采用“云虚拟机（或裸金属）作为强隔离宿主 + 容器作为标准化应用载体”的组合模式。

| 对比维度 | Docker 容器（OS 级虚拟化） | 传统虚拟机（Hypervisor 虚拟化） | 工程选型建议 |
| --- | --- | --- | --- |
| 内核模型 | 与宿主机共享同一 Linux 内核 | 每个 VM 运行独立 Guest OS 内核 | 多租户不可信代码优先 VM 或 Kata/Firecracker |
| 启动耗时 | 毫秒至秒级（仅创建进程与挂载层） | 数十秒级（需引导内核与 systemd） | 弹性扩缩容、CI 短时任务优先容器 |
| 资源开销 | 极低，无固定内存预占 | 较高，需承担 Guest OS 内核与页面缓存 | 高密度微服务部署优先容器 |
| 隔离强度 | 依赖 Namespace、Cgroups、Seccomp、LSM | 硬件级虚拟化边界（VT-x / AMD-V） | 内核漏洞影响面在容器下更大，需加固 |
| 交付格式 | OCI 镜像分层复用，增量分发极快 | QCOW2 / AMI 整盘镜像，体积庞大 | 频繁迭代的业务服务优先 OCI 镜像 |

## 核心抽象对象与 OCI 标准体系

理解 Docker Engine 的第一步，是分清它管理的五大一等对象以及背后的开放标准：

| 核心对象 | 工程语义 | 典型生命周期与注意点 |
| --- | --- | --- |
| **镜像（Image）** | 由多个只读文件系统层与 JSON 元数据组成的不可变模板 | 按 SHA256 内容寻址；多容器可共享同一底层只读层以节省磁盘与页缓存 |
| **容器（Container）** | 镜像的运行时实例，在只读层之上叠加一层可写层（Container Layer） | 属于易失状态（Ephemeral），删除容器即可写层随之销毁 |
| **仓库（Registry）** | 分发和存储 OCI 镜像的远程服务端（如 Docker Hub、Harbor、GHCR） | 生产环境强烈建议部署内网 Harbor 或 Pull-Through 缓存代理 |
| **数据卷（Volume）** | 脱离联合文件系统、由引擎托管的持久化存储目录 | 绕过 OverlayFS 写时复制损耗，适合数据库与状态文件 |
| **网络（Network）** | 基于 Linux Bridge、VXLAN、Macvlan 等构建的逻辑网络域 | 自定义 Bridge 提供内置 DNS 服务发现与子网隔离 |

这些对象底层并非 Docker 私有黑盒，而是建立在三大 **OCI 规范**之上：

- **OCI Image Spec**：定义镜像清单（Manifest）、配置（Config）和只读层的归档格式。
- **OCI Runtime Spec**：定义 `config.json` 与低层运行时（默认 `runc`）启动容器的标准协议。
- **OCI Distribution Spec**：定义客户端与镜像仓库之间通过 HTTP API 推送与拉取镜像的协议。

## 镜像引用语法、写时复制与执行全景

日常最容易在生产环境引发隐患的细节之一，是对镜像标识（Image Reference）理解不够精确。一个完整的镜像引用格式为：

```text
[registry-host[:port]/][namespace/]repository[:tag][@sha256:digest]
```

以 `registry.example.com/platform/api-gateway:1.14.2@sha256:8f4c...` 为例：

- **Tag（标签）是可变指针**：`nginx:alpine` 或 `latest` 随时可能被维护者覆盖指向新构建的镜像，导致今天和下周扩缩容拉出不同版本的依赖库。
- **Digest（摘要）是不可变哈希**：基于镜像清单计算的 SHA256 值。一旦锁定 `@sha256:...`，即使远端 Tag 被篡改，拉取端也能确保字节级一致。

当你执行一条 `docker run` 命令时，引擎内部按顺序完成五步编排：

1. **解析并按需拉取镜像**：本地缓存未命中时向 Registry 请求 Manifest（多架构下匹配当前 OS/Arch）并并发拉取缺失的只读层压缩包。
2. **组装联合根文件系统**：存储驱动（主流为 `overlay2`）将镜像只读层挂载为 `lowerdir`，分配空白 `upperdir` 形成可写层。进程修改原有只读文件时触发**写时复制（Copy-on-Write）**——先把文件拷贝进可写层再写入。
3. **装配网络与卷挂载**：创建 `veth pair` 挂入目标网桥、分配 IP 与路由、按需注入 `iptables` DNAT 端口映射，并将数据卷挂载至容器目录树。
4. **写入 Cgroups 限额与安全策略**：设置 `memory.max`、`cpu.max`、`pids.max`，加载 Seccomp/AppArmor 配置与 Capabilities 裁剪列表。
5. **切换命名空间并启动 PID 1**：由 `runc` 调用 `pivot_root` 切换根目录并 `exec` 业务进程，随后 `runc` 退出，由 `containerd-shim` 常驻接管生命周期。

因此，如果把数据库数据文件直接放在容器可写层中，不仅容器重建后数据立刻丢失，大文件随机写还会反复触发写时复制导致 I/O 性能雪崩。关于挂载策略与持久化细节，请参阅[数据卷与持久化](../volumes/)。

## 快速体检：新接手宿主机时的诊断基线

当你登录一台已经部署 Docker Engine 的 Linux 服务器，准备评估其健康度与运行配置时，建议按以下顺序执行只读巡检，而不要直接盲目重启服务或清理镜像：

```bash
# 1. 查看客户端与服务端版本、API 兼容级别与架构信息
docker version

# 2. 全面检查存储驱动、Cgroup 版本、日志驱动、镜像源与安全特性
docker info --format '
ServerVersion: {{.ServerVersion}}
StorageDriver: {{.Driver}}
CgroupDriver:  {{.CgroupDriver}} (v{{.CgroupVersion}})
LoggingDriver: {{.LoggingDriver}}
LiveRestore:   {{.LiveRestoreEnabled}}
DockerRootDir: {{.DockerRootDir}}
'

# 3. 检查镜像、容器、数据卷与构建缓存的磁盘占用明细
docker system df -v

# 4. 查看当前活跃上下文，确认命令操作的是本机还是远端节点
docker context ls

# 5. 实时订阅引擎事件流，排查高频重启、OOM 或健康探针失败（Ctrl-C 退出）
docker events --since 30m --filter 'event=die' --filter 'event=oom' --filter 'event=health_status'
```

如果 `docker info` 返回 `permission denied while trying to connect to the Docker daemon socket`，说明当前用户既无 `sudo` 权限也不在 `docker` 用户组中；如果 `LoggingDriver` 为 `json-file` 且未在 `/etc/docker/daemon.json` 配置 `max-size` 与 `max-file`，则存在容器日志打满根分区的极高风险，务必立即参考[容器日志](../logs/)补齐轮转策略。

## 生产常见反模式与架构选型边界

团队初次将传统虚拟机业务迁移至容器时，最容易踩入以下四个反模式：

| 常见反模式 | 生产危害 | 正确容器化实践 |
| --- | --- | --- |
| 在单容器内塞入 Nginx + App + Cron + SSH | 进程管理失控、日志混杂、单组件故障无法被健康检查感知 | 坚持**单容器单关注点**，借助 Compose 编排多容器协作 |
| 登录运行中容器手工改配置或打补丁 | 容器重建后改动全部蒸发，形成不可复现的“宠物容器” | 一切变更回流至 Dockerfile、配置挂载或环境变量，重建替换 |
| 把密钥与环境差异直接写死进镜像 | 镜像无法在测试/预发/生产间复用，且泄露敏感凭据 | “一次构建，处处运行”，配置与密钥通过运行时挂载注入 |
| 无限制运行容器且不设日志轮转 | 单个异常容器即可 OOM 拖垮宿主机或写满系统盘 | 上线前强制补齐资源限额、健康探针与日志轮转基线 |

在架构选型上，并非所有项目一上来都需要 Kubernetes：

- **优先 Docker Engine + Docker Compose**：单机或少量固定节点、服务数在十几个以内、无需跨节点自动漂移与复杂服务网格、希望快速落地一致的本地与生产交付。配合 `live-restore`、健康检查、反向代理（Nginx / Caddy / Traefik）与自动化备份，已足够支撑可观的中小规模业务流量。
- **转向 Kubernetes**：需要跨可用区高可用与故障节点自动自愈、存在大量微服务需要精细 RBAC/NetworkPolicy、需要根据 QPS 或队列积压自动水平扩缩容（HPA/KEDA）、或需要统一的声明式平台工程体系。

即使未来演进至 Kubernetes，你在本手册中掌握的 OCI 镜像分层优化、多阶段构建、PID 1 信号处理、Cgroups 资源限额、容器内 JVM/Go 运行时感知与最小权限安全模型，依然是完全通用的核心底座能力。

## 推荐阅读与排障路径

为帮助你在不同工程阶段高效查阅，本手册按“底层机制 → 运行与资源 → 镜像工程 → 编排与安全”组织：

1. 深入进程链路与守护进程配置：先读[客户端、引擎与运行时](../architecture/)，再按[Ubuntu 安装 Docker Engine](../install/)完成生产级初始化。
2. 掌握容器日常运行与排错：依次查阅[运行容器](../run/)、[镜像管理命令](../images/)、[容器网络](../network/)与[数据卷与持久化](../volumes/)。
3. 打造极速且安全的构建流水线：精读[Dockerfile 参考](../dockerfile/)与[多阶段构建](../multi-stage/)，并用[Docker Compose 入门](../compose/)统一编排。
4. 迈向生产稳定性与合规加固：重点落地[容器资源限制](../resources/)、[容器日志](../logs/)、[containerd 镜像存储](../containerd/)以及[Docker Engine 安全](../security/)。
