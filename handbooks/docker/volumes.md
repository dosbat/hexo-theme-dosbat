<!-- 中文整理版 · 参考 Docker 官方文档 · Dosbat 改写，保留来源与许可 -->
## 为什么不能把持久数据写在容器可写层

如前文[镜像管理命令](../images/)所述，容器自身的可写层（`upperdir`）依赖联合文件系统（OverlayFS）实现，天生存在两大硬伤：**生命周期与容器强绑定**（容器一旦重建或被 `docker rm` 删除，可写层内所有变更瞬间消失），以及**写时复制（Copy-on-Write）带来的随机写 I/O 放大**。对于数据库、消息队列、用户上传附件以及日志归档等有状态数据，必须将其剥离至容器可写层之外。

![数据卷位于容器可写层之外（源自 Docker 官方文档）](/manual-assets/docker-volumes.webp)

*图：数据卷（Volume）由 Docker 直接在宿主机文件系统中托管，绕过联合文件系统，数据独立于容器生命周期存在。*

当多个微服务容器（例如内容生成 Worker 与 Nginx 静态文件服务器）需要读写同一份持久化目录时，也可以将同一个命名卷同时挂载到多个容器，并按最小权限原则为只读消费方加上 `readonly` 标志：

![多容器共享同一数据卷示意图（源自 Docker 官方文档）](/manual-assets/diagrams/docker-official-volumes-shared.webp)

*图：多个容器同时挂载同一个数据卷，可结合 `readonly` 约束实现一写多读的安全共享模式。*

## 三种挂载方式的工程选型对比

Docker 提供 Volume（数据卷）、Bind Mount（绑定挂载）与 `tmpfs` 三种持久化/挂载机制，生产选型不应随意混用：

| 对比维度 | Volume（命名数据卷） | Bind Mount（宿主机绑定挂载） | `tmpfs`（内存临时挂载） |
| --- | --- | --- | --- |
| 存储位置 | Docker 托管目录（默认 `/var/lib/docker/volumes/`） | 宿主机任意显式路径（如 `/etc/nginx/conf.d`） | 仅存在于宿主机内存（RAM），不落盘 |
| 生命周期 | 独立于容器，需显式 `docker volume rm` | 依赖宿主机文件系统，容器删除不影响 | 容器停止即彻底清空 |
| 镜像已有文件初始化 | 挂载**空卷**时，Docker 自动将镜像目标目录原有文件及权限拷贝进卷 | **直接遮盖**容器镜像内原目标目录，不会自动拷贝 | 直接遮盖容器内原路径 |
| 跨平台与权限移植性 | 高，支持扩展卷驱动（NFS/CIFS/云盘） | 强耦合宿主机目录结构与 UID/GID | 仅限 Linux 宿主机 |
| 推荐生产场景 | 数据库（PG/MySQL/Redis）、有状态应用数据 | 宿主机只读配置文件、TLS 证书、本地开发热重载 | 敏感临时密钥、会话缓存、配合 `--read-only` 的 `/tmp` |

## 优先使用 `--mount` 而非 `-v` 的工程理由

旧式 `-v /host/app.conf:/etc/app.conf:ro` 虽然简短，但在生产环境中潜藏一个极其隐蔽的坑：**当宿主机源路径 `/host/app.conf` 因拼写错误或尚未部署而不存在时，`-v` 不会报错，而是静默在宿主机上创建一个名为 `app.conf` 的空目录并挂进容器**，导致应用读取配置报 `is a directory` 甚至用空配置启动！

与之相比，显式键值对语法 **`--mount`** 语义清晰、支持丰富驱动参数，且在绑定挂载源路径缺失时会**立即快速失败（Fail Fast）**：

```bash
# 1. 创建命名数据卷（生产建议加上明确标签便于资产审计）
docker volume create --label env=prod --label app=postgres pg-data

# 2. 使用 --mount 挂载命名卷、只读绑定配置与内存临时目录
docker run -d \
  --name pg-primary \
  --mount type=volume,source=pg-data,target=/var/lib/postgresql/data \
  --mount type=bind,source=/etc/pg/postgresql.conf,target=/etc/postgresql/postgresql.conf,readonly \
  --mount type=tmpfs,target=/dev/shm,tmpfs-size=268435456 \
  -e POSTGRES_PASSWORD_FILE=/run/secrets/pg_pass \
  postgres:16-alpine
```

## 高频痛点排雷：UID/GID 权限冲突与 SELinux 标签

### 1. 非 Root 容器挂载目录报 `Permission denied`

容器内外共享同一套 Linux 内核 UID/GID 数值体系，**内核只认数字 UID，不认用户名**。当你使用非特权用户（例如 `UID 10001`）运行容器，却挂载了一个宿主机上归属 `root:root`（`0:0`、`0755`）的绑定目录时，容器必然报错无法写入。

生产环境切忌为了省事而 `chmod -R 777`！规范做法如下：

- **绑定挂载场景**：在宿主机提前建好目录并把所有权精确赋给容器运行时对应的数字 UID（无需在宿主机 `/etc/passwd` 创建该用户）：`sudo install -d -o 10001 -g 10001 -m 0750 /data/app-uploads`。
- **命名卷场景**：在 Dockerfile 中先创建目标目录并 `chown -R 10001:10001 /data`，Docker 首次挂载空命名卷时会自动继承该目录的 UID/GID 与权限位；若卷已存在旧权限，可用一次性 Init 容器修正权限后再启动业务。

### 2. RHEL / Rocky / Fedora 下的 SELinux `:z` 与 `:Z`

在开启了 SELinux Enforcing 模式的 Linux 发行版上，即使宿主机目录权限和 UID 完全匹配，容器写入绑定挂载依然可能触发 `Permission denied`（宿主机 `/var/log/audit/audit.log` 会记录 `avc: denied`）。此时需要为绑定挂载附加 SELinux 重新打标选项：

- **`:z`（小写）**：将该目录标记为多容器共享内容（`svirt_sandbox_file_t`），允许多个容器共同访问。
- **`:Z`（大写）**：将该目录标记为当前容器私有独享标签（附带独立 MCS 类别），其他容器均不可读写。

> **高危警告**：**绝对不要对宿主机系统目录（如 `/etc`、`/usr`、`/var`、`/home`）添加 `:Z` 或 `:z`！** 重新打标会改写宿主机原有 SELinux 上下文，可能导致 SSH 无法登录甚至宿主机系统服务大面积崩溃。仅对专为容器创建的独立数据目录使用该标志。

## 远程共享存储：NFS / CIFS 卷驱动

若多台 Docker 宿主机需要共享上传文件或只读静态资源，不必在每台宿主机手工维护 `/etc/fstab`，可直接通过 `local` 驱动的内核挂载参数声明 NFSv4 数据卷：

```bash
docker volume create \
  --driver local \
  --opt type=nfs \
  --opt o=addr=10.0.20.50,rw,nfsvers=4.1,soft,timeo=100,retrans=3 \
  --opt device=:/exports/shared-assets \
  nfs-shared-assets
```

> **性能与一致性提醒**：NFS 适合共享静态文件、归档与只读资产，**严禁将 PostgreSQL、MySQL、SQLite、Etcd 等高并发随机写数据库的数据目录放在 NFS/CIFS 网络卷上**，文件锁异常或网络闪断极易引发索引损坏。

## 数据一致性的备份与恢复 SOP

备份容器数据的头号铁律是：**区分“静默文件卷”与“运行中数据库”**。直接对正在写入的 MySQL / PostgreSQL 数据卷执行 `tar` 打包，拷贝出来的往往是页面撕裂（Torn Page）、WAL 与数据文件时间点不一致的损坏副本，真正灾备演练恢复时根本无法启动！

### 场景 A：数据库卷——始终使用应用层一致性逻辑/物理备份

```bash
# PostgreSQL 在线热备（自定义压缩格式，支持并行恢复，无需停服）
docker exec pg-primary \
  pg_dump -U postgres -Fc -Z 6 appdb \
  > "/backup/pg-appdb-$(date +%F-%H%M).dump"

# 恢复验证 SOP：务必先在全新的临时库/临时卷上演练恢复，确认无误再替换生产
docker exec -i pg-staging \
  pg_restore -U postgres -d appdb_verify --clean --if-exists \
  < /backup/pg-appdb-2026-01-15-0200.dump
```

### 场景 B：普通文件卷——冻结写入后使用临时容器离线打包与还原

```bash
# 1. 建议先短暂停写或使用只读挂载（readonly）避免打包期间文件变动
docker run --rm \
  --mount type=volume,source=app-uploads,target=/source,readonly \
  --mount type=bind,source=/backup,target=/backup \
  alpine:3.21 \
  tar -czf "/backup/app-uploads-$(date +%F).tar.gz" -C /source .

# 2. 恢复到全新的目标卷 app-uploads-restored（不直接覆盖生产卷）
docker volume create app-uploads-restored
docker run --rm \
  --mount type=volume,source=app-uploads-restored,target=/target \
  --mount type=bind,source=/backup,target=/backup,readonly \
  alpine:3.21 \
  tar -xzf /backup/app-uploads-2026-01-15.tar.gz -C /target

# 3. 清理未被引用的孤儿卷前，务必先清单核对，避免误删历史有状态数据
docker volume ls -f dangling=true
docker volume inspect <volume-name>
```
