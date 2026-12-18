<!-- 中文整理版 · 参考 Docker 官方文档 · Dosbat 改写，保留来源与许可 -->
## 从经典 Graphdriver 到 containerd 镜像存储的演进

在传统 Docker Engine 架构中，虽然容器进程执行早已交由 `containerd` 接管，但**镜像拉取、元数据管理与本地分层存储**长期仍由 `dockerd` 内部的一套历史遗留组件——**Classic Image Store（基于 Graphdriver，如 `overlay2`）** 独立维护。这带来了一个长期存在的架构割裂：

- BuildKit 使用一套内容寻址存储（Content Store），构建完镜像后还得经过一次昂贵的打包导出与重新解包转换，才能写入 `dockerd` 的 Graphdriver，既耗时又产生双倍磁盘峰值。
- 经典存储模型诞生于 OCI 规范成熟之前，设计上只面向“单一平台的 Docker 镜像”，**本地无法原生完整保存多架构 Image Index、SBOM 物料清单、SLSA 构建来源证明（Attestations）或非容器类 OCI Artifacts**。

从 Docker Engine 24+ 开始成熟并在 26/27+ 稳定推进的 **containerd 镜像存储（containerd Image Store）**，将镜像管理与快照挂载彻底统一到了 `containerd` 的原生 Content Store 与 **Snapshotters（快照器）** 体系之上，使单机 Docker Engine 与 Kubernetes 节点底层共享完全一致的现代 OCI 存储底座。

## 经典 Graphdriver 与 containerd Snapshotter 架构对比

| 能力维度 | 经典 Graphdriver（Legacy `overlay2`） | containerd 镜像存储（`containerd-snapshotter`） |
| --- | --- | --- |
| 底层实现 | `dockerd` 私有历史存储层 | `containerd` 原生 Content Store + Pluggable Snapshotter |
| 多架构镜像索引（Image Index） | 拉取时直接丢弃索引，仅保留本机单架构清单 | **本地原生完整保留多平台索引**，支持本地直接构建/检视/推送多平台镜像 |
| 供应链证明（SBOM / Provenance） | 无法在本地镜像库保留完整 OCI Attestation | **原生支持 OCI Artifacts、SBOM、SLSA 证明与签名对象** |
| 远程延迟拉取（Lazy Pulling） | 不支持，必须完整下载并解压全部分层才能启动 | **支持挂载 Stargz / eStargz / Nydus / SOCI 等外部 Snapshotter** |
| BuildKit 导出开销 | 需要跨存储层打包传输，耗时且占用双份空间 | 与 BuildKit 共享内容存储，大幅缩短本地构建导出时间 |
| 磁盘体积语义 | `docker images` 仅反映单平台解压体积 | 清晰区分压缩 Content Size 与解压后磁盘占用，更贴近 OCI 实际分布 |

## 解锁的核心生产能力剖析

### 1. 原生多平台镜像与供应链安全（SBOM & Attestations）

启用 containerd 镜像存储后，你可以在本地通过 `docker buildx build` 直接将包含 `amd64` + `arm64` 双架构二进制、SPDX 软件物料清单与 SLSA 构建溯源证明的完整 OCI Image Index 写入本地 Docker 镜像库（不再受限于旧版必须立刻 `--push` 到远端或报 `docker exporter does not currently support exporting manifest lists` 错误）：

```bash
# 本地构建同时附带 SBOM 与 SLSA 构建证明的多平台镜像，并直接载入本地 containerd 存储
docker buildx build \
  --platform linux/amd64,linux/arm64 \
  --sbom=true \
  --provenance=mode=max \
  --tag registry.example.com/shop/orders-api:2.4.1 \
  --load \
  .

# 本地离线审查镜像索引、平台摘要以及附带的供应链证明清单，合规后再推送
docker buildx imagetools inspect registry.example.com/shop/orders-api:2.4.1
```

### 2. 延迟拉取（Lazy Pulling）：大模型与巨型镜像的秒级冷启动

在 AI 推理（CUDA + PyTorch + 模型依赖动辄 8～15 GB）或大型数据科学计算场景下，传统容器冷启动的 90% 耗时都花在了“把整坨镜像下载并全部解压完毕”上，而容器启动真正需要读取的文件往往不到总镜像体积的 10%。

由于 containerd 采用可插拔的 **Snapshotter 接口**，除了内置的 `overlayfs` 快照器外，还可接入 **eStargz（`stargz-snapshotter`）**、**Nydus** 或 **AWS SOCI** 等远程按需快照器：容器在拉取极小的文件索引元数据后即可**立即启动进程**，当应用真正 `open()` / `read()` 某个动态库或模型分片时，快照器再通过 HTTP Range 请求从镜像仓库按块流式按需拉取并缓存。这使得数 GB 的容器冷启动时间可以从分钟级压缩到数秒级。

在 `/etc/containerd/config.toml` 中注册外部远程快照器后，只需在 `daemon.json` 指定 `"storage-driver": "stargz"` 即可启用按需拉取体验：

```toml
# /etc/containerd/config.toml 片段示例：挂载外部 stargz 远程快照器插件
[proxy_plugins]
  [proxy_plugins.stargz]
    type = "snapshot"
    address = "/run/containerd-stargz-grpc/containerd-stargz-grpc.sock"
```

## 启用 containerd 镜像存储与验证步骤

在 `/etc/docker/daemon.json` 中添加 `features.containerd-snapshotter` 开关即可启用（要求 Docker Engine 24.0+，生产强烈建议 26.0/27.0+ 稳定版）：

```json
{
  "features": {
    "containerd-snapshotter": true
  }
}
```

校验 JSON 后重启守护进程并核验存储驱动类型：

```bash
# 1. 校验配置并重启 dockerd
jq empty /etc/docker/daemon.json
sudo systemctl restart docker

# 2. 验证是否已切换为 containerd snapshotter（关键标志：driver-type: io.containerd.snapshotter.v1）
docker info -f '{{json .DriverStatus}}' | jq .
# 预期输出包含：["driver-type","io.containerd.snapshotter.v1"]

# 3. 通过 ctr 直接查看 containerd moby 命名空间下的原生内容、镜像与快照视图
sudo ctr -n moby images ls
sudo ctr -n moby snapshots ls
sudo ctr -n moby content ls | head -n 15
```

## 生产迁移关键陷阱、兼容性排雷与回滚 SOP

> **高危迁移警示：切换存储引擎不会自动迁移已有镜像与容器！**

这是运维人员在线上开启 `containerd-snapshotter` 时最容易踩的大坑：

- **两套存储彼此隔离**：经典 Graphdriver 的镜像和容器保存在 `/var/lib/docker/image/overlay2/` 与 `/var/lib/docker/overlay2/`；而启用 `containerd-snapshotter` 后，Docker 转而读写 `/var/lib/containerd/` 下的内容与快照。
- **表象与真相**：开启开关并重启 `dockerd` 后，执行 `docker images` 和 `docker ps -a` 会发现**列表瞬间变空**！请不要惊慌——你的旧镜像、旧容器以及挂载在 `/var/lib/docker/volumes/` 中的命名数据卷**并没有被删除**，只是被暂时隐藏在经典存储视图中。

### 常见企业兼容性排雷

| 迁移后典型现象 | 根本原因 | 解决方案 |
| --- | --- | --- |
| 推送至老旧私有 Registry 报 `manifest invalid` 或 `unsupported media type` | 老版本 Registry 仅认 Docker Schema 2，不识别 `application/vnd.oci.image.index.v1+json` | 升级 Harbor/Registry；或构建时临时加 `--output type=registry,oci-mediatypes=false` |
| 第三方宿主机安全/监控 Agent 报找不到镜像层 | Agent 仍硬编码读取旧目录 `/var/lib/docker/overlay2` | 升级 Agent 至支持 containerd Content Store / CRI 的版本 |
| 切换后磁盘占用暂时翻倍 | 新拉取的镜像写入 `/var/lib/containerd`，同时旧 `/var/lib/docker/overlay2` 尚未释放 | 确认稳定运行且不再回滚后，再清理遗留的旧 `overlay2` 目录 |

### 生产级平滑切换与零损回滚步骤

1. **禁止在运行中生产节点直接热切**：优先在新建宿主机初始化阶段直接启用 `containerd-snapshotter`，通过滚动替换节点完成无损演进。
2. **必须原地切换时的维护窗口操作**：
   ```bash
   # 切换前：备份镜像清单与所有 Compose 编排配置（命名数据卷位于 /var/lib/docker/volumes 不受影响）
   docker images --format "{{.Repository}}:{{.Tag}}" > /root/pre-migration-images.txt
   docker compose down  # 优雅停服（切忌加 -v！）

   # 修改 /etc/docker/daemon.json 加入 "features": {"containerd-snapshotter": true}
   sudo systemctl restart docker

   # 重新拉取镜像并拉起服务，确认数据卷完整挂载、业务探针健康
   docker compose pull && docker compose up -d --wait
   ```
3. **验证无误后的空间回收**：若已确认彻底不再回滚至经典存储，且观察数日运行稳定，可先停服核对后清理遗留的 `/var/lib/docker/overlay2` 与 `/var/lib/docker/image` 目录释放空间（**严禁触碰 `/var/lib/docker/volumes`**）。
4. **秒级紧急回滚方案**：若切换后遇到第三方老旧 Agent 或私有仓库不兼容，只需将 `daemon.json` 中的 `"containerd-snapshotter"` 改回 `false` 并执行 `sudo systemctl restart docker`，之前经典存储下的全部旧镜像与旧容器即刻完好无损地重新出现。
