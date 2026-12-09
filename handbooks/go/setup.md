## 工具链安装与 `go env` 核心配置

生产环境建议统一团队的 Go 次版本号（例如 `go1.23.x`），通过官方二进制包安装并校验 `go version` 与关键环境变量。在 Go 1.21+ 中，工具链支持通过 `go.mod` 的 `toolchain` 指令自动对齐版本，但 CI/CD 镜像仍应显式锁定基础版本。

```bash
# 查看关键环境变量
go env GOVERSION GOROOT GOPATH GOMODCACHE GOPROXY GOPRIVATE GOSUMDB

# 国内或企业内网环境常用代理与私有仓库配置
go env -w GOPROXY=https://goproxy.cn,direct
go env -w GOPRIVATE=git.internal.company.com,*.corp.local
go env -w GONOSUMDB=git.internal.company.com
go env -w GOTOOLCHAIN=local
```

| 环境变量 | 典型值 | 生产作用与注意事项 |
| --- | --- | --- |
| `GOPROXY` | `https://goproxy.cn,direct` | 模块下载代理，`direct` 表示代理失败时回退直连源站 |
| `GOPRIVATE` | `git.corp.com/*` | 标记企业私有模块，自动同时生效于 `GONOPROXY` 与 `GONOSUMDB` |
| `GOMODCACHE` | `$GOPATH/pkg/mod` | 模块缓存目录，CI 中挂载为构建缓存可大幅提速 |
| `CGO_ENABLED` | `0` 或 `1` | 设为 `0` 可禁用 CGO 生成纯静态二进制，避免 glibc 版本不兼容 |
| `GOTOOLCHAIN` | `local` | 禁止 CI 或内网机器隐式从外网拉取其他 Go 工具链 |

## Go Modules：`go.mod` 与 `go.sum` 依赖治理

Go Modules 是 Go 唯一的标准依赖管理方案，不再依赖旧版 `GOPATH/src` 目录约束。每次变更依赖后应运行 `go mod tidy`，确保 `go.mod` 与 `go.sum` 和实际 `import` 保持一致。

```bash
# 初始化模块（模块路径通常与仓库路径一致）
go mod init git.corp.com/platform/order-service

# 添加或升级指定版本依赖
go get github.com/jackc/pgx/v5@v5.7.1

# 清理未使用的依赖并补全缺失条目
go mod tidy

# 校验本地缓存模块哈希是否被篡改
go mod verify

# 排查为什么间接引入了某个包
go mod why -m golang.org/x/net
```

一个典型的生产级 `go.mod` 文件结构如下：

```text
module git.corp.com/platform/order-service

go 1.23.4

require (
	github.com/jackc/pgx/v5 v5.7.1
	golang.org/x/sync v0.10.0
)

require (
	github.com/jackc/pgpassfile v1.0.0 // indirect
	golang.org/x/crypto v0.31.0 // indirect
)
```

> 关键点：`go.sum` 记录了所有直接和间接依赖的加密校验和，**必须提交到 Git 仓库**，且不可手动编辑。若在企业无外网环境下构建，可使用 `go mod vendor` 并配合 `go build -mod=vendor`。

## `go work` 多模块本地联调工作区

当需要同时修改主服务仓库和本地公共基础库（例如 `../common-kit`）时，不再需要在 `go.mod` 中反复增删 `replace` 指令导致误提交，使用 Go 1.18+ 的 `go work` 即可在本地形成统一工作区。

```bash
# 在上级或项目根目录创建工作区
go work init ./order-service ./common-kit

# 后续追加新的本地模块
go work use ./proto-gen

# 同步工作区模块依赖视图
go work sync
```

生成的 `go.work` 文件内容简洁直观：

```text
go 1.23.4

use (
	./common-kit
	./order-service
)
```

**工程规范**：单仓库独立开发时，通常应将 `go.work` 与 `go.work.sum` 加入 `.gitignore`，避免本地相对路径污染 CI 构建；仅在 Monorepo 统一管理多模块时才显式提交 `go.work`。

## 标准工程目录规范

Go 官方推荐保持目录扁平、清晰，避免照搬 Java 的深层分层包名（如 `models`、`utils`、`common` 等无语义大杂烩）。中大型后端服务常见且经过验证的目录布局如下：

```text
order-service/
├── cmd/
│   ├── api/                 # HTTP/gRPC API 服务入口（只做装配与启动）
│   │   └── main.go
│   └── worker/              # 异步任务消费者入口
│       └── main.go
├── internal/                # 编译器强制保护：禁止外部仓库 import
│   ├── config/              # 配置加载与校验
│   ├── domain/              # 领域模型与核心业务规则
│   ├── handler/             # HTTP/RPC 传输层与参数校验
│   ├── repository/          # 数据库、Redis 等持久化实现
│   └── service/             # 业务编排与事务边界
├── pkg/                     # 确有跨仓库复用承诺的稳定公共库（谨慎暴露）
├── migrations/              # SQL 变更脚本
├── Makefile                 # 统一 build/test/lint 入口
├── go.mod
└── go.sum
```

| 目录 | 可见性约束 | 设计要点 |
| --- | --- | --- |
| `cmd/<app>` | 可执行入口 | `main.go` 保持精简，负责读配置、初始化依赖、注入组件与优雅停机 |
| `internal/` | Go 编译器强制私有 | 默认所有业务代码都应放在 `internal/` 下，降低对外 API 维护负担 |
| `pkg/` | 公开可被外部导入 | 仅在明确需要被其他模块引用时创建，小项目可完全省略 |

## 静态交叉编译与构建元数据注入

Go 原生支持跨操作系统与 CPU 架构交叉编译。部署到轻量级容器镜像（如 `distroless`、`alpine` 或 `scratch`）时，关闭 CGO 并裁剪符号表是标准做法。

```bash
# 在 macOS / Windows 上交叉编译 Linux amd64 纯静态二进制
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 \
  go build -trimpath \
  -ldflags="-s -w -X 'main.version=v1.4.2' -X 'main.commit=$(git rev-parse --short HEAD)'" \
  -o bin/order-api ./cmd/api
```

```go
package main

import (
	"fmt"
	"runtime/debug"
)

var (
	version = "dev"
	commit  = "none"
)

func printVersion() {
	info, _ := debug.ReadBuildInfo()
	fmt.Printf("version=%s commit=%s go=%s\n", version, commit, info.GoVersion)
}
```

### 构建参数说明与常见坑

- `-trimpath`：去除二进制中记录的本机绝对文件路径，提升可复现构建安全性。
- `-ldflags="-s -w"`：`-s` 去除符号表，`-w` 去除 DWARF 调试信息，通常可缩减 25%–35% 体积；注意如果线上需要直接用 `delve` 调试或依赖完整 DWARF 信息，则保留 `-w`，但 `pprof` 和 panic 堆栈依然正常工作。
- **CGO 隐形依赖坑**：标准库 `net` 与 `os/user` 在 `CGO_ENABLED=1` 时可能动态链接 `libc`，导致在 `alpine`（musl）或 `scratch` 镜像启动时报 `no such file or directory`；容器发布前务必用 `ldd bin/order-api`（Linux 下输出 `not a dynamic executable`）验证静态性。
- **循环依赖排查**：Go 严格禁止包循环导入，若 `service` 与 `repository` 互相依赖，应将接口定义下沉到消费方（或独立 `domain` 包）解耦。
