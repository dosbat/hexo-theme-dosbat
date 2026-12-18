<!-- 中文整理版 · 参考 Docker 官方文档 · Dosbat 改写，保留来源与许可 -->
## 容器生命周期与 `docker run` 执行全景

从工程实现看，`docker run` 并不是单个原子接口，而是 CLI 连续调用了<strong>创建容器（`docker create`）</strong>、**建立网络/卷挂载**与<strong>启动主进程（`docker start`）</strong>的组合操作。容器在其一生中会在以下核心状态间流转：

```text
created ──▶ running ──▶ paused (cgroups freezer)
               │  ▲
               ▼  │ (restart policy)
            restarting ──▶ exited ──▶ removed (docker rm)
```

理解容器生命周期的铁律只有一条：**容器的存亡严格绑定于其内部 PID 1 主进程的存活状态**。无论你在后台启动了多少个子线程或守护进程，只要 PID 1 退出，内核就会销毁该容器的 PID 命名空间，强制向剩余所有子进程发送 `SIGKILL`。这也是为什么在容器内运行 Nginx 时必须加上 `daemon off;`（前台运行），而不是以传统 Linux 后台守护进程方式启动。

## 生产常用运行参数与安全默认基线

一份符合生产标准的 `docker run` 命令很少只有 `-d` 和 `-p`，通常需要同时约束命名、信号转发、重启策略、端口监听面与健康探针：

```bash
docker run -d \
  --name orders-api \
  --init \
  --restart unless-stopped \
  --publish 127.0.0.1:8080:8080 \
  --env-file /etc/apps/orders-api.env \
  --read-only \
  --tmpfs /tmp:rw,noexec,nosuid,size=64m \
  --health-cmd="curl -fsS http://127.0.0.1:8080/healthz || exit 1" \
  --health-interval=15s \
  --health-timeout=3s \
  --health-retries=3 \
  --health-start-period=20s \
  registry.example.com/shop/orders-api:2.4.1
```

关键标志位工程语义拆解：

- <strong>`-d`（Detached）</strong>：后台运行并输出容器完整 ID；与之相对的 **`-it`** 用于交互式终端（`-i` 保持 stdin 打开，`-t` 分配伪终端 PTY），常用于临时调试与一次性任务，生产常驻服务不应滥用 `-t`（会引入额外终端缓冲并合并 stdout/stderr）。
- <strong>`--rm`</strong>：容器退出后自动删除可写层与元数据，专用于一次性 CLI 工具、数据库迁移脚本或 CI 校验任务；不能与 `--restart` 同时使用。
- <strong>`--publish 127.0.0.1:8080:8080`</strong>：**显式绑定回环地址**！如果不写前缀 IP（直接写 `-p 8080:8080`），Docker 默认绑定 `0.0.0.0` 并通过 `iptables` 直接放行公网流量，会绕过 UFW 规则造成数据库/管理后台裸奔。

## PID 1 陷阱、僵尸进程与优雅停机（SIGTERM vs SIGKILL）

在 Linux 内核中，PID 1（传统系统中是 `systemd` 或 `init`）享有两项极其特殊的语义，而普通业务程序直接作为容器 PID 1 运行时往往没有做好准备：

1. **忽略未显式注册的终止信号**：Linux 内核保护 PID 1 不会被意外杀死。如果容器里跑的是一个普通 Shell 脚本或未捕获 `SIGTERM` 的 Java/Node/Go 程序，执行 `docker stop` 发送 `SIGTERM` 时内核会直接丢弃该信号。结果就是每次发布都要傻等默认的 **10 秒超时**，然后被 `dockerd` 粗暴发送 `SIGKILL` 强制斩杀——正在处理的 HTTP 请求被截断、数据库连接池来不及归还、内存缓冲区未落盘！
2. <strong>必须回收孤儿僵尸进程（Zombie Reaping）</strong>：当容器内的进程 `fork` 出子进程且父进程提前退出时，子进程会被过继给 PID 1。如果 PID 1 没有循环调用 `waitpid()`，退出后的子进程就会永久滞留在内核进程表中呈现 `<defunct>`（`Z` 状态），长期积累会耗尽宿主机或容器的 `--pids-limit`。

### 解决 PID 1 问题的三条正道

- <strong>开启 `--init`</strong>：Docker 会在容器内注入极轻量的 `tini` 作为真正的 PID 1，由它负责精准转发信号给业务进程并自动回收所有僵尸进程，几乎零开销。
- **Dockerfile 始终使用 Exec 形式**：写成 `ENTRYPOINT ["/app/server"]` 而非 Shell 形式 `ENTRYPOINT /app/server`（Shell 形式会以 `/bin/sh -c` 作为 PID 1，且 `/bin/sh` 不会把 `SIGTERM` 转发给子进程）。如果必须用启动脚本预处理环境变量，脚本最后一行必须用 **`exec "$@"`** 替换自身进程成为 PID 1。
- **合理设置停机宽限期与自定义信号**：对于需要排空长连接或刷盘的数据库/网关服务，停机时使用 `docker stop -t 60 <container>`，或在镜像中通过 `STOPSIGNAL SIGQUIT`（如 Nginx）匹配应用自身的优雅退出协议。

## 重启策略（Restart Policies）对比与避坑

重启策略由 `dockerd` 托管，适用于进程意外崩溃或宿主机重启后的自动恢复，但**不能替代监控告警**——如果程序因为配置错误每秒崩溃一次，Docker 会采用指数退避（100ms、200ms、400ms...）反复拉起，表面看似“还在跑”，实际服务完全不可用。

| 重启策略 | 退出码为 0 时重启？ | 退出码非 0 时重启？ | 宿主机/Dockerd 重启后行为 | 适用场景 |
| --- | --- | --- | --- | --- |
| `no`（默认） | 否 | 否 | 不自动启动 | 一次性批处理、手动调试 |
| `on-failure[:max]` | 否 | 是（可限最大次数） | 若此前异常退出则按策略重试 | 批处理任务、容忍有限重试的 Worker |
| `always` | 是 | 是 | **强制拉起**（即使之前被手动 `docker stop`） | 核心基础组件（注意停机维护会被宿主机重启唤醒） |
| `unless-stopped` | 是 | 是 | 仅拉起重启前处于运行态的容器 | **大多数单机生产常驻服务首选** |

## 健康检查、交互排障：`exec` 与 `attach` 的本质差异

仅靠容器状态为 `Up` 无法代表业务可用（例如进程死锁、线程耗尽或依赖库断连）。配置 `--health-cmd`（或在 Dockerfile 中声明 `HEALTHCHECK`）后，`docker ps` 的 `STATUS` 列会清晰展示 `(health: starting)` → `(healthy)` → `(unhealthy)`，便于监控系统、负载均衡与 Docker Compose `condition: service_healthy` 联动。查看最近 5 次探针详细输出：

```bash
docker inspect --format '{{json .State.Health}}' orders-api | jq .
```

日常进入运行中容器排障时，<strong>绝大多数场景应使用 `docker exec` 而非 `docker attach`</strong>：

- <strong>`docker exec -it <container> sh`</strong>：在容器的各个命名空间内启动一个**全新的独立调试进程**。排查完毕输入 `exit` 或按 `Ctrl-D` 时，仅结束这个 `sh` 进程，对容器主业务毫无影响。
- <strong>`docker attach <container>`</strong>：直接把你的终端标准输入输出挂接到容器的 **PID 1 主进程**上。此时如果习惯性地按下 `Ctrl-C`，发送的 `SIGINT` 会直接把生产容器主进程干掉！若确实需要脱离 `attach` 会话，必须使用分离序列 `Ctrl-P` 再按 `Ctrl-Q`（或启动 attach 时加 `--sig-proxy=false`）。

对于未包含任何 Shell 的极简镜像（如 `scratch` / `distroless`），无法使用 `docker exec sh`，应改用共享命名空间的临时诊断容器（Sidecar 调试法）：

```bash
# 与目标容器共享网络与 PID 命名空间，使用 netshoot 工具箱排障
docker run --rm -it \
  --network container:orders-api \
  --pid container:orders-api \
  nicolaka/netshoot
```

## 容器退出码（Exit Code）全表与排障 SOP

容器异常退出时，第一反应不是直接 `docker restart` 掩盖现场，而是先读退出码、OOM 标志和最后日志。

| 退出码 | 对应信号 / 含义 | 常见根因 | 首选排查动作 |
| --- | --- | --- | --- |
| `0` | 正常退出 | 一次性任务完成；或后台守护模式配置错误导致前台进程立刻结束 | 检查启动命令是否前台运行（如 `nginx -g 'daemon off;'`） |
| `1` | 通用应用错误 | 未捕获异常、配置文件缺失、数据库连接失败、启动参数错误 | `docker logs --tail 200 <c>` 查看应用栈追踪 |
| `125` | `docker run` 自身失败 | 传入了非法 Docker 参数、端口冲突或镜像拉取失败 | 检查命令拼写与宿主机端口占用 `ss -tulpn` |
| `126` | 命令无法执行 | 入口脚本缺少可执行权限（`chmod +x`）或挂载卷带 `noexec` | 检查文件权限、行尾换行符（CRLF vs LF） |
| `127` | 命令未找到 | `ENTRYPOINT`/`CMD` 路径错误，或 Alpine(musl) 运行了 glibc 动态编译二进制 | `ldd` 检查动态链接库，确认 `PATH` 与基础镜像匹配 |
| `130` | `128 + 2 (SIGINT)` | 交互模式下收到 `Ctrl-C` 主动中断 | 属人工中断，检查是否误用 `docker attach` |
| `137` | `128 + 9 (SIGKILL)` | **内存超限被内核 OOM Killer 强杀**，或 `docker stop` 超时被强杀 | 检查 `docker inspect` 的 `.State.OOMKilled` 与宿主机 `dmesg -T` |
| `139` | `128 + 11 (SIGSEGV)` | 进程段错误（非法内存访问、CGO/原生扩展 Bug、架构不匹配） | 核对镜像平台架构（amd64 vs arm64）与核心转储 |
| `143` | `128 + 15 (SIGTERM)` | 容器收到优雅终止信号并正常响应退出 | 正常滚动发布或缩容事件，无需恐慌 |

生产事故现场标准化排障命令（复制即用）：

```bash
# 一次性输出容器退出码、OOMKilled 标志、错误信息、启动与结束时间
docker inspect orders-api --format '
Status:    {{.State.Status}}
ExitCode:  {{.State.ExitCode}}
OOMKilled: {{.State.OOMKilled}}
Error:     {{.State.Error}}
StartedAt: {{.State.StartedAt}}
FinishedAt:{{.State.FinishedAt}}
'

# 查看带时间戳的最近日志，区分应用报错与外部终止
docker logs --timestamps --tail 100 orders-api

# 核实宿主机内核是否触发过 OOM Killer
sudo dmesg -T | grep -iE "oom|killed process" | tail -n 20
```

掌握了容器的运行与排障规律后，接下来深入[镜像管理命令](../images/)，理解只读层复用、OverlayFS 机制以及安全的磁盘治理策略。
