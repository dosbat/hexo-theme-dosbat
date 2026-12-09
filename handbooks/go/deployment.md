## 极简多阶段 Dockerfile 与 BuildKit 缓存挂载

Go 编译产物为单二进制文件，生产镜像切忌把包含编译器、源码和 Shell 的完整 `golang` 基础镜像（800+ MB）直接上线。应采用 **多阶段构建（Multi-stage Build）+ BuildKit 缓存挂载**，兼顾秒级增量构建与极小攻击面（通常 10–25 MB）：

```dockerfile
# syntax=docker/dockerfile:1.7
FROM golang:1.23-alpine AS builder
WORKDIR /src

# 1. 先单独拷贝 go.mod/go.sum 充分利用分层缓存
COPY go.mod go.sum ./
RUN --mount=type=cache,target=/go/pkg/mod \
    go mod download

# 2. 挂载 mod cache 与 build cache 加速增量编译
COPY . .
ARG VERSION=dev
ARG COMMIT=unknown
RUN --mount=type=cache,target=/go/pkg/mod \
    --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 GOOS=linux GOARCH=amd64 \
    go build -trimpath \
      -ldflags="-s -w -X main.version=${VERSION} -X main.commit=${COMMIT}" \
      -o /out/order-api ./cmd/order-api

# 3. 生产运行镜像：Google Distroless static（自带 CA 证书与 nonroot 用户，无 Shell/包管理器）
FROM gcr.io/distroless/static-debian12:nonroot
WORKDIR /app
COPY --from=builder /out/order-api /app/order-api
USER nonroot:nonroot
EXPOSE 8080
ENTRYPOINT ["/app/order-api"]
```

不同运行基础镜像选型对比：

| 运行镜像 | 典型体积 | CA 证书 / 时区 | Shell / 排障工具 | 适用场景 |
| --- | --- | --- | --- | --- |
| `scratch` | 仅二进制（~10 MB） | 无（需手动拷贝或代码嵌入） | 无 | 极致精简、严格控制所有文件来源的场景 |
| `distroless/static:nonroot` | ~15–20 MB | 内置 CA 证书与时区数据 | 无（可用 `:debug` 临时变体） | **生产首选**：零 Shell 提权面、默认非 root 安全合规 |
| `alpine:3.20` | ~25–30 MB | 需 `apk add ca-certificates tzdata` | 有 `sh` / `wget` | 依赖少量运维脚本或必须动态链接 musl 的场景 |

## 静态编译、CA 证书与时区零坑处理

使用 `CGO_ENABLED=0` 静态编译部署到 `scratch` 或极简容器时，最常见的两个生产“冷启动事故”是：

1. **访问 HTTPS 外网报 `x509: certificate signed by unknown authority`**：容器内缺少根证书文件 `/etc/ssl/certs/ca-certificates.crt`。使用 `distroless/static` 可直接解决；若用 `scratch`，需从 `builder` 阶段显式 `COPY --from=builder /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/`。
2. **调用 `time.LoadLocation("Asia/Shanghai")` 报 `unknown time zone`**：容器内缺少 `/usr/share/zoneinfo`。Go 1.15+ 最优雅的无依赖解法是在 `main.go` 中匿名导入内置时区数据包：

```go
package main

import (
	"fmt"
	"time"
	_ "time/tzdata" // 将 IANA 时区数据库直接嵌入二进制（约增加 ~450 KB），彻底摆脱宿主机依赖
)

var (
	version = "dev"
	commit  = "unknown"
)

func initTimezone() (*time.Location, error) {
	loc, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		return nil, fmt.Errorf("load tzdata: %w", err)
	}
	return loc, nil
}
```

> **提示**：`-ldflags="-s -w"` 会剥离符号表与 DWARF 调试信息以减小 ~25% 体积，但 **不会影响 `panic` 堆栈与 `pprof` 函数名符号解析**（Go 运行时独立的 `pclntab` 仍保留在二进制中）。

## 容器 PID 1 信号处理与 K8s 零丢包优雅退出

在 Dockerfile 中必须使用 **exec 形式** `ENTRYPOINT ["/app/order-api"]`，严禁使用 shell 形式 `ENTRYPOINT /app/order-api`。后者会由 `/bin/sh -c` 作为 PID 1 启动，导致 Kubelet 下发的 `SIGTERM` 被 Shell 吞掉而不转发给 Go 进程，最终在 `terminationGracePeriodSeconds` 到期后被 `SIGKILL` 强杀并丢失在途请求。

在 Kubernetes 滚动更新时，**Pod 收到 `SIGTERM` 与 `kube-proxy` / Ingress 完成 Endpoints 摘除是并发异步进行的**。如果 Go 进程收到 `SIGTERM` 的瞬间就立刻关闭监听端口，接下来 1–3 秒内尚未同步完路由表的网关仍会把新流量打到该 Pod，引发短暂的 `502 Bad Gateway` 或 `connection reset`。

标准零丢包配置（`preStop` + 就绪探针摘流 + 合理超时梯度）：

```yaml
spec:
  terminationGracePeriodSeconds: 35
  containers:
    - name: order-api
      image: registry.acme.internal/order-api:v1.4.2
      env:
        - name: GOMAXPROCS
          valueFrom:
            resourceFieldRef:
              resource: limits.cpu
        - name: GOMEMLIMIT
          value: "1700MiB"
      lifecycle:
        preStop:
          exec:
            # 若使用 distroless 无 sleep，可在应用内监听 SIGTERM 后先将 /readyz 置为 503 并等待 5s 再 srv.Shutdown
            command: ["/app/order-api", "sleep-drain", "5s"]
      resources:
        requests:
          cpu: "500m"
          memory: "512Mi"
        limits:
          cpu: "2"
          memory: "2Gi"
```

超时梯度必须满足：`preStop 等待（5s） + srv.Shutdown 宽限期（20s） + DB/OTel 清理（5s） < terminationGracePeriodSeconds（35s）`。

## 生产排障 SOP 命令清单

面向 Distroless 无 Shell 容器，在 Kubernetes 中可通过 **`kubectl debug` 临时诊断容器（Ephemeral Container）** 与 `kubectl port-forward` 映射内网 `127.0.0.1:6060` 完成无侵入排障：

| 线上故障现象 | 首选采集证据 | 关键排障命令 | 典型根因与突破口 |
| --- | --- | --- | --- |
| **Goroutine 持续上涨** | `goroutine?debug=1` 聚合栈 | `curl -s 127.0.0.1:6060/debug/pprof/goroutine?debug=1 \| head -n 80` | 无缓冲 Channel 写阻塞、未关闭 `resp.Body`、下游缺超时 `context` |
| **CPU 突发打满** | 30s CPU Profile 火焰图 | `go tool pprof -http=:8081 "127.0.0.1:6060/debug/pprof/profile?seconds=30"` | 死循环/高频正则编译、过度 JSON 反射、GC 死循环（看 `runtime.gcBgMarkWorker`） |
| **进程假死 / 吞吐归零** | `goroutine?debug=2` + `mutex` | `curl -s "127.0.0.1:6060/debug/pprof/goroutine?debug=2" > dump.txt` | 锁嵌套死锁、连接池耗尽（大量协程卡在 `semacquire` 或 `sql.(*DB).conn`） |
| **内存缓涨 / OOMKilled** | 两次 `heap` 快照 Diff | `go tool pprof -diff_base=t1.pb.gz -inuse_space t2.pb.gz` | 全局 Map 只增不删、大切片子切片引用未释放、缓存未设上限 |
| **长尾延迟毛刺（P99 高）** | 5s 执行 Trace | `curl -s "127.0.0.1:6060/debug/pprof/trace?seconds=5" > trace.out && go tool trace trace.out` | 同步 syscall 阻塞、锁竞争、GOMAXPROCS 超过 CPU Limit 导致 CFS 节流 |

当进程彻底卡死连 `pprof` 端口也无法响应时，可向进程发送 `SIGQUIT`（`kill -QUIT <pid>`），Go 运行时会直接向 stderr 输出所有 Goroutine 的完整调用栈并退出，从而保住第一现场。

## `dlv`（Delve）调试器的正确使用边界

在本地或测试环境排查复杂状态流转时，使用 Delve（`dlv`）进行源码级断点调试非常高效，但必须牢记编译与安全边界：

```bash
# 调试构建必须禁用优化与内联，否则断点行号漂移且无法读取局部变量
go build -gcflags="all=-N -l" -o /tmp/order-api-debug ./cmd/order-api
dlv exec /tmp/order-api-debug -- --config=./config.dev.yaml

# 测试环境远程 headless 调试（仅限测试集群且严禁暴露公网）
dlv --listen=:2345 --headless=true --api-version=2 --accept-multiclient exec /tmp/order-api-debug
```

**生产铁律**：

1. **严禁在线上生产实例挂载 `dlv` 打断点**——触发断点会通过 `ptrace` 冻结整个进程所有 Goroutine，瞬间引发健康检查失败、分布式锁过期、下游连接池雪崩与上游大量超时。
2. **线上诊断一律采用低开销非阻塞手段**：`pprof`、`go tool trace`、动态调整 `slog.LevelVar` 日志级别、Prometheus 指标与 OpenTelemetry 链路采样。
3. **测试集群若需在容器内运行 `dlv`**，容器安全策略需临时授予 `SYS_PTRACE` 能力并在排查结束后立即回收。
