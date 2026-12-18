<!-- 中文整理版 · 参考 Docker 官方文档 · Dosbat 改写，保留来源与许可 -->
## BuildKit 语法声明与现代 Dockerfile 工程范式

从 Docker Engine 23.0 起，**BuildKit** 已成为默认构建引擎，彻底取代了老旧的串行 Legacy Builder。BuildKit 支持依赖图（DAG）并行构建、精细缓存挂载、密钥安全注入、跨平台构建以及无污染的临时文件操作。

编写每一份生产级 `Dockerfile` 时，第一行都应当显式声明 <strong>Parser Directive（解析器指令）</strong>：

```dockerfile
# syntax=docker/dockerfile:1
```

这一行并不是普通注释！BuildKit 在解析前会识别它，并自动拉取 `dockerfile:1` 稳定大版本对应的最新前端语法解析器。这样即便宿主机上的 `dockerd` 版本较旧，也能无缝使用 `HEREDOC`、`COPY --link`、`--mount=type=cache` 等现代特性，且保证大版本内向后兼容。

## 决定缓存命中率的指令排序与 `.dockerignore`

Docker 构建遵循**逐层缓存失效规则**：一旦某一层的指令内容或 `COPY` 进来的文件校验和发生变化，该层及之后所有层都会缓存失效并重新执行。因此，指令必须严格遵循<strong>“变更频率从低到高”</strong>的黄金排序：

1. 锁定基础镜像（带版本与摘要）与系统级运行依赖安装；
2. 仅复制包管理锁文件（如 `go.mod`/`go.sum`、`package.json`/`package-lock.json`、`pyproject.toml`/`uv.lock`）；
3. 安装第三方依赖（只要锁文件不变，这步耗时最长的下载会被 100% 缓存命中）；
4. 复制业务源代码并执行编译；
5. 切换非 root 用户并声明健康检查与入口命令。

### 不可或缺的 `.dockerignore`

构建开始前，CLI 会先把整个构建上下文目录打包传给 BuildKit。缺少 `.dockerignore` 不仅会导致数百 MB 的 `.git` 历史和本地 `node_modules` 拖慢构建、频繁击穿 `COPY . .` 缓存，更可能把本地 `.env`、私钥文件意外打进镜像造成严重信息泄露：

```gitignore
# .dockerignore 生产推荐基线
.git
.gitignore
.github
.vscode
.idea
**/.DS_Store
node_modules
dist
build
__pycache__
*.pyc
.venv
.env
.env.*
*.pem
*.key
Dockerfile*
compose*.yaml
README.md
```

## 核心指令避坑：`COPY` vs `ADD` 与 `ENTRYPOINT` vs `CMD`

### 1. 始终优先使用 `COPY`，慎用 `ADD`

`COPY` 语义纯粹，只做本地文件或前置构建阶段的拷贝；而 `ADD` 隐藏了两个容易踩坑的“魔法行为”——遇到本地 `.tar.gz`/`.tar.xz` 会自动解压，遇到远程 URL 会自动下载（但无法像 `curl` 那样优雅校验 SHA256 或在同一层清理）。除非明确需要 `ADD` 自动解压本地归档或借助 `ADD --checksum=...` 校验拉取，其余场景一律使用 `COPY`（并配合 `--chown=app:app` 避免额外执行一层 `RUN chown -R` 导致镜像体积翻倍）。

### 2. `ENTRYPOINT` 与 `CMD`：Exec 形式 vs Shell 形式

这两条指令的组合方式与写法直接决定了容器能否响应 `SIGTERM` 优雅停机：

| 写法形式 | 示例 | 实际 PID 1 进程 | 能否正常接收 `SIGTERM`？ | 适用建议 |
| --- | --- | --- | --- | --- |
| **Exec 形式（推荐）** | `ENTRYPOINT ["/app/api"]` | `/app/api` 本身 | **能**（直接接收信号） | 生产环境默认唯一推荐写法 |
| **Shell 形式（慎用）** | `ENTRYPOINT /app/api` | `/bin/sh -c "/app/api"` | **否**（`/bin/sh` 不转发信号，且会忽略 `CMD` 参数） | 仅在确需环境变量展开时用，但必须写成 `exec /app/api` |

**二者协同规律**：把不可变的主可执行程序放在 `ENTRYPOINT ["..."]`，把允许运维在 `docker run` 时按需覆盖的默认参数放在 `CMD ["..."]`。例如：

```dockerfile
ENTRYPOINT ["/app/server"]
CMD ["--port=8080", "--log-level=info"]
```

这样直接运行镜像会执行 `/app/server --port=8080 --log-level=info`；而排障时只需 `docker run my-image --log-level=debug` 即可无缝覆盖默认参数，无需重敲主命令路径。

## BuildKit 进阶黑科技：缓存挂载、密钥挂载与 HEREDOC

传统的 Dockerfile 为了不把 APT/Pip/NPM 缓存留在镜像层里，不得不在每次构建都从零下载并在结尾 `rm -rf /var/cache/...`，导致 CI 既慢又费流量。更危险的是，为了拉取私有仓库依赖，有人把 `NPM_TOKEN` 通过 `ARG` 或 `ENV` 传进镜像——<strong>`ARG` 传参会明文残留在 `docker history` 镜像历史中，属于高危密钥泄露！</strong>

BuildKit 的 `RUN --mount` 与 `HEREDOC` 彻底终结了这些反模式：

```dockerfile
# syntax=docker/dockerfile:1
FROM python:3.12-slim-bookworm

WORKDIR /app

# 1. 使用 HEREDOC 编写清晰的多行系统依赖安装脚本，同时利用 type=cache 持久化 apt 缓存
# 注意删除 Debian 默认自带的 docker-clean 钩子，防止 apt 自动清空挂载的缓存目录
RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt,sharing=locked \
    <<EOF
set -eux
rm -f /etc/apt/apt.conf.d/docker-clean
echo 'Binary::apt::APT::Keep-Downloaded-Packages "true";' > /etc/apt/apt.conf.d/keep-cache
apt-get update
apt-get install -y --no-install-recommends curl ca-certificates
EOF

# 2. 使用 --mount=type=secret 安全挂载私有源凭据，构建完毕自动卸载，绝不写入任何镜像层！
COPY requirements.txt ./
RUN --mount=type=cache,target=/root/.cache/pip \
    --mount=type=secret,id=pip_conf,target=/etc/pip.conf \
    pip install --no-compile -r requirements.txt

# 3. 如需通过 SSH 拉取私有 Git 依赖，使用 --mount=type=ssh 转发宿主机 ssh-agent（零私钥落盘）
# RUN --mount=type=ssh git clone git@github.com:org/private-lib.git

COPY --chown=10001:10001 src/ ./src/

# 4. 创建无登录权限的专用低权限用户并声明原生健康检查
RUN useradd --uid 10001 --no-create-home --shell /usr/sbin/nologin appuser
USER 10001:10001

EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=3s --start-period=15s --retries=3 \
  CMD curl -fsS http://127.0.0.1:8000/healthz || exit 1

ENTRYPOINT ["python", "-m", "uvicorn"]
CMD ["src.main:app", "--host", "0.0.0.0", "--port", "8000"]
```

配合上述 `Dockerfile` 的构建命令如下：

```bash
# 仅在构建瞬间向 BuildKit 注入宿主机上的私密配置文件与 SSH Agent
docker build \
  --secret id=pip_conf,src="$HOME/.config/pip/pip.conf" \
  --ssh default \
  -t registry.example.com/team/billing-api:1.3.0 \
  .
```

> <strong>关于 `COPY --link`</strong>：在新版 BuildKit 中，给 `COPY` 加上 `--link` 参数（如 `COPY --link --chown=10001:10001 src/ ./src/`），可以让该层脱离前置层独立构建哈希，即便底层 `FROM` 基础镜像打完安全补丁重编，你的静态文件层仍可直接跨构建复用于镜像缓存，显著加快推送速度。

## 自动化质量门禁：Hadolint 静态检查

把人工 Code Review 容易漏掉的 Dockerfile 隐患交给 **Hadolint**（内置 ShellCheck 静态分析）在 CI 中自动把关：

```bash
# 零安装直接通过容器扫描本地 Dockerfile
docker run --rm -i hadolint/hadolint < Dockerfile
```

CI 团队建议重点强制以下高频核心规则：

| 规则编号 | 检测内容 | 工程修复方法 |
| --- | --- | --- |
| `DL3006` | `FROM` 未指定具体镜像版本标签 | 显式锁定次版本及摘要（如 `node:22.12-bookworm-slim`） |
| `DL3008` / `DL3018` | `apt-get` / `apk add` 未固定包版本或缺少 `--no-install-recommends` | 生产基础镜像添加 `--no-install-recommends`，关键包锁定版本 |
| `DL3020` | 应使用 `COPY` 替代 `ADD` | 普通文件复制统一改用 `COPY` |
| `DL3025` | `CMD`/`ENTRYPOINT` 使用了 Shell 形式 | 改为 JSON 数组 Exec 形式保证信号传递 |
| `DL4006` | 使用管道 `|` 的 `RUN` 未开启 `pipefail` | 增加 `SHELL ["/bin/bash", "-o", "pipefail", "-c"]` 防止上游命令静默失败 |

掌握了单阶段 Dockerfile 的最佳实践后，下一章[多阶段构建](../multi-stage/)将带你把编译环境与运行环境彻底解耦，把动辄上 GB 的业务镜像压缩到几十 MB 级别。
