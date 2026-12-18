<!-- 中文整理版 · 参考 Docker 官方文档 · Dosbat 改写，保留来源与许可 -->
## 安装前规划与宿主机内核预检

在 Ubuntu 22.04 LTS（Jammy）或 Ubuntu 24.04 LTS（Noble）上部署生产级 Docker Engine 时，最常见的误区是直接运行 `apt install docker.io` 或 `snap install docker`。前者往往滞后官方主线数个大版本、缺少最新 BuildKit 与 Compose v2 特性；后者受 Snap 沙箱挂载路径限制，在挂载宿主卷、配置自定义 `daemon.json` 和排障时极易出现权限与路径诡异行为。**生产环境务必使用 Docker 官方 APT 仓库安装 `docker-ce` 套件**。

安装前请先确认内核模块、Cgroups 版本、存储文件系统与 CPU 架构：

```bash
# 1. 确认系统版本与架构（支持 x86_64/amd64、arm64、armhf 等）
lsb_release -a
uname -r -m

# 2. 确认 Cgroups v2 已启用（Ubuntu 22.04+ 默认开启，输出 cgroup2fs 即正常）
stat -fc %T /sys/fs/cgroup/

# 3. 检查 /var/lib/docker 所在分区剩余空间与文件系统类型（推荐独立数据盘挂载 ext4 或 ftype=1 的 xfs）
df -hT /var/lib

# 4. 核对关键内核模块（overlay 与 br_netfilter）是否可用
lsmod | grep -E "overlay|br_netfilter" || true
```

### 彻底卸载历史遗留冲突包

Ubuntu 预装镜像或云厂商模板中可能自带非官方冲突包，安装前需全部清理。注意卸载软件包不会删除 `/var/lib/docker` 中原有镜像与数据卷：

```bash
for pkg in docker.io docker-doc docker-compose docker-compose-v2 podman-docker containerd runc; do
  sudo apt-get remove -y "$pkg" 2>/dev/null || true
done
sudo apt-get autoremove -y
```

## 使用 DEB822 格式配置官方 APT 源

从 Ubuntu 24.04 起，APT 全面推荐使用结构化的 **DEB822 `.sources` 格式**，并将第三方公钥隔离存放在 `/etc/apt/keyrings/`（替代已废弃的 `apt-key`）。该方式同时完美兼容 Ubuntu 22.04 与 24.04：

```bash
# 1. 安装 HTTPS 传输与证书校验依赖
sudo apt-get update
sudo apt-get install -y ca-certificates curl

# 2. 下载并验证 Docker 官方 GPG 公钥
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc

# 3. 写入 DEB822 格式的软件源定义文件
sudo tee /etc/apt/sources.list.d/docker.sources > /dev/null <<EOF
Types: deb
URIs: https://download.docker.com/linux/ubuntu
Suites: $(. /etc/os-release && echo "${UBUNTU_CODENAME:-$VERSION_CODENAME}")
Components: stable
Signed-By: /etc/apt/keyrings/docker.asc
EOF

sudo apt-get update
```

> **国内网络环境提示**：如果访问 `download.docker.com` 受限，可将 `URIs` 替换为国内高校或云厂商镜像站（如阿里云、清华 TUNA、中科大 USTC 的 `docker-ce/linux/ubuntu` 地址），但公钥文件 `docker.asc` 仍建议通过 `gpg --show-keys /etc/apt/keyrings/docker.asc` 核对官方指纹 `9DC8 5822 9FC7 DD38 854A E2D8 8D81 803C 0EBF CD88`，切勿跳过签名验证。

## 安装套件与生产版本锁定（Version Pinning）

在多节点集群或受控变更环境中，不应在各台机器上无差别安装“当前最新版”，而应明确指定经测试验证的版本号并锁定更新，防止 `unattended-upgrades` 在深夜自动升级 `docker-ce` 引发业务中断：

```bash
# 1. 查询仓库中可用的精确版本列表
apt-cache madison docker-ce | awk '{ print $3 }' | head -n 10

# 2. 指定版本安装核心组件、Buildx 与 Compose v2 插件
VERSION_STRING="5:27.5.1-1~ubuntu.24.04~noble"
sudo apt-get install -y \
  docker-ce="$VERSION_STRING" \
  docker-ce-cli="$VERSION_STRING" \
  containerd.io \
  docker-buildx-plugin \
  docker-compose-plugin

# 3. 锁定关键包，防止系统常规 apt upgrade 误升级容器引擎
sudo apt-mark hold docker-ce docker-ce-cli containerd.io
```

若需要一键安装最新稳定版（如开发测试机），直接省略 `="$VERSION_STRING"` 即可；未来计划维护窗口升级时，先执行 `sudo apt-mark unhold docker-ce docker-ce-cli containerd.io`，完成升级与验证后再重新 `hold`。

## 初始化 daemon.json、企业代理与私有 CA 证书

服务启动后，第一时间配置 `/etc/docker/daemon.json`，把**日志轮转、独立数据目录、网络地址池与镜像仓库代理**固定下来，避免跑几个月后磁盘爆满或内网子网冲突：

```bash
sudo tee /etc/docker/daemon.json > /dev/null <<'EOF'
{
  "data-root": "/data/docker",
  "storage-driver": "overlay2",
  "log-driver": "json-file",
  "log-opts": {
    "max-size": "50m",
    "max-file": "5",
    "compress": "true"
  },
  "live-restore": true,
  "registry-mirrors": [
    "https://mirror.example.internal"
  ],
  "default-address-pools": [
    {
      "base": "172.26.0.0/16",
      "size": 24
    }
  ]
}
EOF

sudo systemctl enable --now docker
sudo systemctl restart docker
```

如果修改了 `data-root`（例如挂到独立云盘 `/data/docker`），务必确保 `/data/docker` 所在文件系统为 `ext4` 或 `xfs`（XFS 需开启 `ftype=1`，可用 `xfs_info /data` 验证，否则 `overlay2` 删除文件会出现异常）。

### 企业内网常见配置：HTTPS 代理与私有仓库自签 CA

在需要通过公司出口代理拉取镜像的环境中，仅在 Shell 中 `export HTTPS_PROXY` 对 `docker pull` **完全无效**（拉取动作由后台守护进程 `dockerd` 发起）。需要通过 systemd Drop-in 为守护进程注入代理变量，并将内网 Harbor 的私有 CA 证书放到指定目录（避免退而求其次使用不安全的 `insecure-registries`）：

```bash
# 1. 为 dockerd 配置出口代理（切记将内网网段与私有仓库写入 NO_PROXY）
sudo mkdir -p /etc/systemd/system/docker.service.d
sudo tee /etc/systemd/system/docker.service.d/http-proxy.conf > /dev/null <<'EOF'
[Service]
Environment="HTTP_PROXY=http://proxy.corp.internal:3128"
Environment="HTTPS_PROXY=http://proxy.corp.internal:3128"
Environment="NO_PROXY=localhost,127.0.0.1,10.0.0.0/8,172.16.0.0/12,.corp.internal"
EOF

# 2. 信任内网私有 Harbor 仓库的自定义根 CA 证书（无需重启 dockerd 即生效）
sudo mkdir -p /etc/docker/certs.d/harbor.corp.internal
sudo cp /path/to/corp-root-ca.crt /etc/docker/certs.d/harbor.corp.internal/ca.crt

sudo systemctl daemon-reload
sudo systemctl restart docker
```

## 非 Root 权限权衡：docker 组 vs Rootless 模式

安装完成后，默认只有 `root` 和 `docker` 组成员可以访问 `/var/run/docker.sock`。许多教程会随手让你运行 `sudo usermod -aG docker $USER`，但在生产环境中必须清醒认识其安全边界：

| 授权方案 | 宿主机提权风险 | 功能完整度 | 生产适用建议 |
| --- | --- | --- | --- |
| 加入 `docker` 用户组 | **极高（等价免密 root）**，任意成员可通过 `-v /:/host` 读写宿主机全部文件 | 100% 完整 | 仅限单人开发机或已具备完整 root 权限的运维账号 |
| `sudo docker ...` + 审计日志 | 中高，但受 sudoers 策略、会话超时与审计日志约束 | 100% 完整 | **生产宿主机推荐**：保留审计轨迹，配合最小 sudo 权限 |
| **Rootless Docker** | **极低**，`dockerd` 与容器均运行在非特权用户命名空间内 | 略有限制（如低端口绑定、部分网络驱动） | 多用户共享计算节点、安全合规要求极高的环境 |

若需在普通用户下启用 Rootless 模式，可在安装 `uidmap` 与 `dbus-user-session` 后执行官方工具初始化：

```bash
sudo apt-get install -y uidmap dbus-user-session slirp4netns fuse-overlayfs
# 停用系统级 root dockerd（避免与用户级守护进程混淆）
sudo systemctl disable --now docker.service docker.socket

# 切换为普通业务用户执行（不要加 sudo）
dockerd-rootless-setuptool.sh install
systemctl --user enable --now docker
sudo loginctl enable-linger "$(whoami)"
```

## 安装后校验与 UFW / firewalld 防火墙警示

完成安装与配置后，执行端到端自检，确认引擎、插件、拉取链路和隔离运行正常：

```bash
# 验证引擎与插件版本
docker version
docker compose version
docker buildx version

# 运行最小测试容器并自动清理
sudo docker run --rm hello-world

# 检查 daemon.json 关键项是否真正生效
sudo docker info | grep -E "Storage Driver|Logging Driver|Cgroup Version|Docker Root Dir|Live Restore"
```

### 生产必读：Docker 与 UFW / firewalld 的绕过陷阱

在 Ubuntu 上启用了 UFW（Uncomplicated Firewall）的服务器中，**Docker 默认会直接向内核 `iptables` 的 `NAT` 表与 `DOCKER` 链插入规则，其优先级高于 UFW 管理的 `ufw-user-input` 链**。这意味着即使你在 UFW 中执行了 `ufw default deny incoming` 且只放行了 `22` 和 `443`，只要运行了 `docker run -p 6379:6379 redis`，该 6379 端口就会**直接暴露给整个公网**！

规避这一高危事故的正确姿势有两条，建议同时落地：

1. **绑定本地回环地址**：非公网入口服务始终写 `-p 127.0.0.1:6379:6379`，由前置 Nginx/Caddy 或内网 VPN 统一代理。
2. **使用 `DOCKER-USER` 链或云安全组兜底**：Docker 承诺永不覆盖 `iptables` 的 `DOCKER-USER` 链，宿主机级访问控制应写在该链中，而非依赖 UFW 拦截容器转发流量；同时切勿轻易在 `daemon.json` 里设置 `"iptables": false`（会导致容器间互通与外网 SNAT 全面失效）。更多网络隔离细节，详见[容器网络](../network/)。
