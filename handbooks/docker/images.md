<!-- 中文整理版 · 参考 Docker 官方文档 · Dosbat 改写，保留来源与许可 -->
## 镜像分层与 OverlayFS 底层机制

Docker 镜像并非一个巨大的单文件压缩包，而是由<strong>若干按内容哈希寻址的只读文件系统层（Layers）</strong>以及一份描述元数据的 JSON 配置组合而成。同一台宿主机上，即便同时启动 20 个基于 `ubuntu:24.04` 的不同微服务容器，基础操作系统层在宿主机磁盘和内核页缓存（Page Cache）中也**只存一份**，每个容器仅额外拥有一层极薄的独立可写层。

![Docker 多容器共享只读镜像层结构（源自 Docker 官方文档）](/manual-assets/diagrams/docker-official-sharing-layers.webp)

*图：多个容器共享底层只读镜像层，各自维护独立的薄可写层，显著降低磁盘占用与内存消耗。*

现代 Linux 发行版上 Docker 默认采用 `overlay2` 存储驱动，它基于内核原生 **OverlayFS** 将多个目录合并呈现为容器眼中的单一根文件系统：

![OverlayFS lowerdir、upperdir 与 merged 视图原理（源自 Docker 官方文档）](/manual-assets/diagrams/docker-official-overlay.webp)

*图：OverlayFS 将只读镜像层挂载为 `lowerdir`，容器可写层作为 `upperdir`，对外统一暴露 `merged` 视图。*

在排查镜像体积膨胀与磁盘异常时，必须理解 OverlayFS 的两个关键行为：

1. <strong>读穿透与写时复制（Copy-up）</strong>：容器读取文件时优先查 `upperdir`，未命中则自顶向下查 `lowerdir`；一旦需要修改 `lowerdir` 中的只读文件，内核必须先把整个文件拷贝到 `upperdir` 再写入。这不仅产生额外磁盘空间消耗，对数百 MB 的大文件做单字节修改也会造成显著 I/O 尖峰。
2. <strong>删除屏蔽文件（Whiteout File）</strong>：因为 `lowerdir` 是只读的，在容器内或后续 `RUN` 指令中执行 `rm -rf /tmp/huge.tar.gz`，并不会真正擦除下层数据，而是在 `upperdir` 中创建一个同名、主次设备号为 `0/0` 的字符设备文件（whiteout）来“遮挡”该文件。**这就是为什么 Dockerfile 里把下载、解压和 `rm` 拆成多条 `RUN` 指令根本无法减小镜像体积的根本原因！**

## 不可变交付：Tag 可变性与 Digest 摘要锁定

在生产发布流水线中，使用 `:latest` 甚至使用语义化短标签（如 `node:20-alpine`、`nginx:1.27`）都存在隐性漂移风险：上游维护者随时会在同一 Tag 上推送包含新 OpenSSL 或新 glibc 的安全更新，导致同一份部署清单在不同时间点拉取到不同二进制。

**高可靠生产实践**：使用“可读 Tag + 不可变 SHA256 Digest”的双重引用方式，既方便人工阅读版本，又保证全集群拉取的镜像字节级完全一致：

```bash
# 1. 拉取镜像并获取其在仓库中的不可变 RepoDigest
docker pull nginx:1.27-alpine
docker inspect --format='{{index .RepoDigests 0}}' nginx:1.27-alpine
# 输出示例：nginx@sha256:6b1daa946c0cc6dd73d4652b123a96...

# 2. 在 Dockerfile、Compose 或部署脚本中锁定完整引用
docker run -d --name edge-proxy \
  nginx:1.27-alpine@sha256:6b1daa946c0cc6dd73d4652b123a96...
```

> **注意**：同时指定 `:tag` 和 `@sha256:...` 时，Docker 引擎实际完全以 `@sha256:...` 摘要为准，`:tag` 仅起人类可读注释作用。当需要升级安全补丁时，通过 Renovate / Dependabot 或 CI 自动化同步更新摘要即可。

## 多架构镜像（Multi-Arch）与 OCI Image Index

随着 Apple Silicon（ARM64）开发机与 AWS Graviton / 鲲鹏等 ARM64 云服务器的普及，“本地构建上传、线上运行报 `exec format error`”已成为高频故障。

现代镜像仓库通过 **OCI Image Index（又称 Manifest List）** 解决多架构分发：同一个镜像标签背后指向一份平台索引表，记录 `linux/amd64`、`linux/arm64` 等不同架构对应的具体子镜像摘要。客户端执行 `docker pull` 时，引擎自动根据宿主机 CPU 架构匹配拉取。

```bash
# 检查远端镜像支持哪些操作系统与 CPU 架构（无需先拉取整个镜像）
docker buildx imagetools inspect nginx:1.27-alpine

# 在 ARM64 Mac 上显式拉取并验证 amd64 镜像（借助 QEMU 模拟或跨平台校验）
docker pull --platform linux/amd64 nginx:1.27-alpine

# 检查本地镜像的实际架构与构建时间
docker image inspect nginx:1.27-alpine \
  --format 'OS={{.Os}} Arch={{.Architecture}} Created={{.Created}}'
```

## 磁盘占用剖析与安全清理（Prune）SOP

生产宿主机 `/var/lib/docker` 爆满时，<strong>绝对不要盲目执行 `docker system prune -a --volumes`</strong>！该命令不仅会清空你刚回滚需要的上一版镜像，一旦某个有状态容器恰好处于停止状态，连带着它挂载的数据卷也会被永久删除。

推荐遵循“先盘点、分类型、按时间窗”的安全治理流程：

```bash
# 1. 盘点四类存储占用（Images / Containers / Local Volumes / Build Cache）
docker system df -v

# 2. 清理悬空镜像（dangling，即构建产生且无任何标签指向的 <none>:<none> 镜像）
docker image prune -f

# 3. 按时间窗口清理超过 7 天（168 小时）未使用的镜像与 BuildKit 缓存
docker image prune -a --filter "until=168h" -f
docker builder prune --filter "until=168h" --keep-storage 10GB -f

# 4. 仅清理已停止超过 24 小时的容器（绝不轻易附带 --volumes）
docker container prune --filter "until=24h" -f
```

注意在 `docker system df` 中观察 `SHARED SIZE` 与 `UNIQUE SIZE`：如果 10 个业务镜像共享同一个 400 MB 的基础镜像层，删除其中 9 个镜像并不会释放 `9 × 400 MB`，只有最后一个引用该层的镜像被删除后，底层空间才会真正归还给文件系统。

## 离线分发：`save`/`load` 与 `export`/`import` 的本质区别

在金融内网、政企气隙（Air-Gapped）环境搬运镜像时，经常有人混淆 `save/load` 与 `export/import`，导致导入后容器启动失败或环境变量丢失：

| 对比维度 | `docker save` + `docker load` | `docker export` + `docker import` |
| --- | --- | --- |
| 操作对象 | **镜像（Image）** | <strong>容器（Container）</strong>的当前文件系统快照 |
| 镜像分层与历史 | **完整保留**所有只读层与 `docker history` | **拍平为单一新层**，丢失所有历史层复用能力 |
| 元数据保留 | 保留 `ENTRYPOINT`、`CMD`、`ENV`、`EXPOSE`、`USER`、`WORKDIR` | **全部丢失**，导入后必须用 `--change` 手动补齐 |
| 多镜像打包 | 支持一次打包多个镜像到同一个 tar | 仅支持单个容器导出 |
| 典型场景 | 离线环境正式交付与镜像仓库同步（推荐） | 极少数需要把脏容器文件拍平归档或取证的场景 |

生产离线搬运推荐配合 `zstd` 或 `gzip` 压缩，并校验校验和：

```bash
# 导出多个版本镜像并高压缩比归档（zstd 比 gzip 更快且压缩率更高）
docker save \
  registry.example.com/app/backend:2.1.0 \
  registry.example.com/app/frontend:2.1.0 \
  | zstd -T0 -o release-2.1.0.tar.zst

sha256sum release-2.1.0.tar.zst > release-2.1.0.tar.zst.sha256

# 目标离线宿主机校验后导入
sha256sum -c release-2.1.0.tar.zst.sha256
zstd -dc release-2.1.0.tar.zst | docker load
```

## 镜像瘦身审计：`docker history` 与 `dive` 实战

发现业务镜像高达 1.2 GB 时，不要靠猜，应逐层定位是谁写入了冗余缓存、调试符号或构建工具链：

```bash
# 1. 查看每一层对应的构建指令与精确体积（--no-trunc 避免截断长 RUN 命令）
docker history --human --no-trunc registry.example.com/app/backend:2.1.0

# 2. 使用开源神器 dive 交互式透视每层新增/修改/删除的文件与空间浪费率
docker run --rm -it \
  -v /var/run/docker.sock:/var/run/docker.sock \
  wagoodman/dive:latest registry.example.com/app/backend:2.1.0

# 3. 将 dive 接入 CI 质量门禁：镜像空间效率低于 95% 或浪费超 20MB 自动阻断合入
docker run --rm \
  -v /var/run/docker.sock:/var/run/docker.sock \
  -e CI=true \
  wagoodman/dive:latest \
  --lowestEfficiency=0.95 \
  --highestWastedBytes=20MB \
  registry.example.com/app/backend:2.1.0
```

定位到体积膨胀层后，可结合[Dockerfile 参考](../dockerfile/)的缓存挂载技巧与[多阶段构建](../multi-stage/)将镜像体积压缩一个数量级。
