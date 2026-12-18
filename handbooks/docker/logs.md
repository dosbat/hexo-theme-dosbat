<!-- 中文整理版 · 参考 Docker 官方文档 · Dosbat 改写，保留来源与许可 -->
## 容器日志管线原理与 12-Factor 规范

按照云原生 12-Factor 应用原则，容器化应用**不应该自己管理宿主机上的日志文件切割**，而应将所有日志以结构化文本（强烈推荐单行 JSON，包含 `timestamp`、`level`、`trace_id`、`service` 字段）直接输出至标准输出（`stdout`）与标准错误（`stderr`）。

其底层流转链路为：容器内进程写入 `stdout/stderr` → `containerd-shim` 通过管道读取 → 交由 `dockerd` 配置的 **Logging Driver（日志驱动）** 落盘或异步转发至远程日志收集平台（如 Loki、Elasticsearch、ClickHouse）。

对于像 Nginx、Apache 或老旧 Java 应用这类默认只写本地文件的软件，官方镜像的经典做法是在 Dockerfile 中将日志文件软链接到设备文件：

```dockerfile
RUN ln -sf /dev/stdout /var/log/nginx/access.log \
 && ln -sf /dev/stderr /var/log/nginx/error.log
```

> **反模式警示**：如果把应用日志写到容器内部的普通文件（如 `/app/logs/app.log`）且既不挂载卷又不做轮转，这些日志会不断撑大 OverlayFS 可写层，既无法用 `docker logs` 查看，还会悄无声息耗尽宿主机 `/var/lib/docker` 磁盘空间。

## 主流日志驱动架构对比与选型

Docker Engine 支持多种内置与插件日志驱动，不同驱动在磁盘安全、性能损耗和 `docker logs` 兼容性上差别极大：

| 日志驱动 | 存储/转发机制 | 默认是否自动轮转？ | 支持 `docker logs`？ | 生产选型建议 |
| --- | --- | --- | --- | --- |
| **`json-file`**（引擎默认） | 每容器一个 JSON 文本文件（`/var/lib/docker/containers/<id>/*-json.log`） | **否！无限增长至爆盘！** | 支持 | 广泛兼容 Filebeat/Promtail/Fluent-Bit 采集，**但必须手动强制配置 `max-size` 与 `max-file`** |
| **`local`** | 内部紧凑二进制 Protobuf 格式存储并自动压缩 | **是**（默认 `20m × 5`） | 支持 | **单机极简部署最省盘、I/O 损耗最低**；缺点是外部采集 Agent 无法直接读取原始文件 |
| **`journald`** | 写入宿主机 `systemd-journald` 统一日志中心 | 遵循宿主机 `journald.conf` | 支持 | 适合已标准化使用 systemd journald + Alloy/Fluent-Bit 采集的宿主机 |
| **`fluentd` / `syslog` / `gelf`** | 通过网络实时推送至远程日志聚合端 | 由远端平台负责 | **默认不支持**（需开启双读缓存或用外部采集替代） | 仅在明确不能落盘时使用，**必须开启 `non-blocking` 防阻塞** |

### 生产最稳健的日志采集架构

实践证明，**最可靠的集中式日志架构不是把 `dockerd` 日志驱动直接改成 `fluentd`/`syslog`**，而是采用“**本地 `json-file`（带轮转与压缩） + 宿主机侧独立采集 Agent（Grafana Alloy / Fluent-Bit / Filebeat）**”的解耦方案：

1. 运维随时保留原生 `docker logs` 本地排障能力，网络中断时现场日志不丢失；
2. 当远端 Elasticsearch / Loki 维护重启时，宿主机 Agent 借助本地文件位点（Offset Checkpoint）暂存进度，恢复后断点续传，**彻底隔离远端日志中心抖动对线上业务容器的影响**。

## 生产铁律：强制日志轮转与 `non-blocking` 防卡死模式

### 1. 全局配置日志轮转与元数据注入

部署新宿主机时，第一件必须写进 `/etc/docker/daemon.json` 的配置就是日志轮转上限、非阻塞交付模式与标签模板：

```json
{
  "log-driver": "json-file",
  "log-opts": {
    "max-size": "50m",
    "max-file": "5",
    "compress": "true",
    "mode": "non-blocking",
    "max-buffer-size": "4m",
    "labels": "env,service",
    "tag": "{{.ImageName}}/{{.Name}}/{{.ID}}"
  }
}
```

配置说明与**极易忽略的生效规则**：

- `max-size: "50m"` + `max-file: "5"`：单个容器最多保留 5 个切片（1 个活跃文件 + 4 个已压缩归档），磁盘上限严格封顶在 ~100–250 MB 内。
- **`compress: "true"`**：历史归档切片自动 gzip 压缩，结构化 JSON 日志压缩率通常高达 85%～90%。
- **`labels` / `tag` 元数据**：将容器标签（如 `env=prod`、`service=orders`）自动附加到每条日志属性中，方便后续集中检索按业务线聚合，无需靠正则硬拆容器 ID。
- **生效范围警示**：修改 `daemon.json` 并重启 `dockerd` 后，**新配置仅对之后新创建的容器生效！** 存量已经创建的容器依然沿用旧的无限增长日志配置，必须逐个重建（如 `docker compose up -d --force-recreate`）才能生效。

### 2. 为什么必须开启 `mode=non-blocking`？

Docker 日志驱动默认采用 **`mode=blocking`（阻塞模式）**。它的行为是：每当容器向 `stdout` 写日志，如果下游日志驱动暂时处理不过来（例如远程 Fluentd / Syslog 宕机、网络闪断，或者宿主机磁盘 I/O 突发拥堵导致写盘延迟），Linux 管道缓冲区一旦填满，**容器内所有调用 `write(1, ...)` 打印日志的业务线程都会被内核直接阻塞挂死！**

许多看似莫名其妙的“线上服务毫无报错、CPU 归零却所有 HTTP 请求超时”，真凶正是阻塞模式下的日志管线反压。

开启 **`"mode": "non-blocking"`** 并搭配 **`"max-buffer-size": "4m"`** 后，`dockerd` 会在内存中维护一块固定大小的环形缓冲区：正常情况下全量落盘，一旦下游严重卡顿导致缓冲区写满，宁可丢弃部分最老的日志消息，也**绝不阻塞生产业务线程继续响应用户请求**。如果高吞吐单容器需要覆盖全局设置，也可以在 `compose.yaml` 中精细指定：

```yaml
services:
  payment-gateway:
    image: registry.example.com/pay/gateway:3.1.0
    labels:
      env: prod
      service: payment-gateway
    logging:
      driver: "json-file"
      options:
        max-size: "100m"
        max-file: "10"
        mode: "non-blocking"
        max-buffer-size: "8m"
```

## 高效日志检索与排障命令

不要动辄直接 `docker logs my-api` 把几百万行历史日志全刷到终端（既卡爆 SSH 又消耗 `dockerd` 内存）：

```bash
# 1. 按精确时间窗截取故障前后 5 分钟日志并附带时间戳
docker logs \
  --timestamps \
  --since "2026-01-15T14:25:00Z" \
  --until "2026-01-15T14:30:00Z" \
  orders-api

# 2. 仅看最近 10 分钟的最后 200 行并实时跟踪，过滤错误级别（注意 stderr 需 2>&1 合并）
docker logs --tail 200 --since 10m -f orders-api 2>&1 | grep -iE "error|panic|timeout"

# 3. 批量巡检宿主机上哪些存量容器仍未启用日志轮转（输出空的即为隐患容器！）
docker ps -q | xargs -r docker inspect \
  --format '{{.Name}}\t{{.HostConfig.LogConfig.Type}}\t{{.HostConfig.LogConfig.Config}}'
```

## 应急演练：容器日志撑爆宿主机磁盘的无损抢救 SOP

如果接手了一台未配轮转的遗留宿主机，且根分区已达到 `100%`（`No space left on device`），此时**绝对不要直接 `rm -f /var/lib/docker/containers/<id>/<id>-json.log`**！因为 `dockerd` 进程仍然持有该文件的打开文件描述符（Open FD），`rm` 仅移除了目录项，底层磁盘块在重启容器或 `dockerd` 前完全不会释放，反而导致你再也找不到该文件，只能靠 `lsof +L1` 补救。

正确的零中断紧急止血步骤如下：

```bash
# 1. 快速找出占用最大的前 10 个容器日志文件（单位人类可读）
sudo find /var/lib/docker/containers/ -name "*-json.log" -exec du -h {} + \
  | sort -hr | head -n 10

# 2. 查出对应的容器名称，便于事后定位疯狂打日志的罪魁祸首
CONTAINER_ID="a1b2c3d4e5f6"
docker ps -a --filter "id=${CONTAINER_ID}" --format "{{.ID}}\t{{.Names}}\t{{.Status}}"

# 3. 使用 truncate 原地清空文件内容（保留 inode 与打开的文件句柄，立即归还全部磁盘空间！）
LOG_PATH=$(docker inspect --format '{{.LogPath}}' "${CONTAINER_ID}")
sudo truncate -s 0 "$LOG_PATH"

# 4. 确认磁盘已立刻恢复，随后立刻在 daemon.json 补齐轮转配置并择机重建该容器
df -h /var/lib/docker
```

事后复盘务必跟进两件事：一是在宿主机补齐 `max-size` / `max-file` 并重建老容器；二是排查业务代码为何在循环里疯狂打印 DEBUG 或报错堆栈（例如数据库连接断开后无退避的死循环报错每秒输出数万行）。
