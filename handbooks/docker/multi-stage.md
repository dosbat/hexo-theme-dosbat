<!-- 中文整理版 · 参考 Docker 官方文档 · Dosbat 改写，保留来源与许可 -->
## 为什么生产镜像必须采用多阶段构建

软件“构建期”和“运行期”对环境的诉求截然相反：构建期需要完整的编译器（`gcc`、`go`、`rustc`、`javac`）、源码、头文件、包管理器与测试工具；而运行期只需要编译后的产物以及极少量动态库。如果把两者混在同一个镜像里，不仅镜像体积动辄 800 MB～1.5 GB、拉取和扩容极慢，更致命的是**镜像内残留的 `curl`、`gcc`、`apt`、Shell 与几十个无关系统库，会平白制造数百个 CVE 漏洞，并在容器遭入侵后给攻击者提供全套提权与横向渗透工具箱**。

<strong>多阶段构建（Multi-stage Builds）</strong>允许在单个 `Dockerfile` 中声明多个 `FROM ... AS <stage>` 阶段，在前面的 `builder` 阶段完成编译与依赖裁剪，最终运行阶段仅通过 `COPY --from=builder` 拷贝最小产物，所有编译器、源码、测试依赖与中间缓存都会被彻底丢弃。

![Docker 多阶段构建与 BuildKit 缓存瘦身链路](/manual-assets/diagrams/docker-multistage-build.svg)

*图：构建阶段利用 BuildKit 缓存挂载高速编译，最终运行阶段基于 Distroless/Slim 仅拷贝必要二进制与配置，实现体积与攻击面的双重骤降。*

## 运行时基础镜像选型对比

最终运行阶段选什么底包，直接决定了你的镜像体积、安全扫描报告与排障复杂度：

| 基础镜像 | 典型体积 | C 标准库与 Shell | CVE 漏洞面 | 工程适用场景与注意事项 |
| --- | --- | --- | --- | --- |
| **`scratch`** | 0 MB | 无 libc、无 Shell | 接近零 | 纯静态编译二进制（Go `CGO_ENABLED=0`、Rust musl）；**必须手动拷入 CA 证书与时区文件** |
| <strong>`distroless`</strong>（Google） | ~2–20 MB | glibc / static，无 Shell、无包管理器 | 极低 | **Go / Java / Rust / Node 生产强安全首选**；自带 `ca-certificates`、`tzdata` 与 `nonroot` 用户 |
| **`alpine`** | ~7 MB | **musl libc** + BusyBox `sh` | 很低 | 轻量且保留基本排障 Shell；**注意 Python C 扩展轮子兼容差、musl DNS 解析与 glibc 存在行为差异** |
| **`debian-slim`** | ~75 MB | 完整 **glibc** + 基础工具 | 中低 | **Python / Node 原生扩展、需要完整 glibc 与成熟排障工具时的稳健默认选择** |

## 四大主流技术栈生产多阶段范例

### 1. Go：静态编译 + Distroless（终极 ~15 MB 镜像）

```dockerfile
# syntax=docker/dockerfile:1
FROM golang:1.23-bookworm AS builder
WORKDIR /src

# 先拷贝模块清单最大化利用层缓存
COPY go.mod go.sum ./
RUN --mount=type=cache,target=/go/pkg/mod \
    go mod download

COPY . .
# 禁用 CGO 生成纯静态二进制，-s -w 剥离调试符号表进一步减重 30%
RUN --mount=type=cache,target=/go/pkg/mod \
    --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 GOOS=linux go build \
    -trimpath -ldflags="-s -w" \
    -o /out/app ./cmd/server

# 运行阶段：零 Shell、自带 CA 证书、默认 UID 65532 非特权用户
FROM gcr.io/distroless/static-debian12:nonroot AS runtime
COPY --from=builder /out/app /app
EXPOSE 8080
ENTRYPOINT ["/app"]
```

### 2. Java：Maven 构建 + `jlink` 裁剪专属最小 JRE

传统把整个 JDK（400+ MB）打进镜像极度浪费。利用 JDK 自带的 `jdeps` 与 `jlink` 只打包应用真正用到的 Java 模块，可将运行镜像压至 ~80–110 MB：

```dockerfile
# syntax=docker/dockerfile:1
FROM eclipse-temurin:21-jdk-jammy AS builder
WORKDIR /workspace

COPY pom.xml .
RUN --mount=type=cache,target=/root/.m2 \
    mvn -B -q dependency:go-offline

COPY src ./src
RUN --mount=type=cache,target=/root/.m2 \
    mvn -B -DskipTests package

# 按需裁剪最小化自定义运行时 JRE
RUN jlink \
    --add-modules java.base,java.logging,java.naming,java.sql,java.management,java.instrument,java.desktop,java.security.jgss,jdk.unsupported \
    --strip-debug --no-man-pages --no-header-files \
    --compress=zip-6 \
    --output /custom-jre

FROM debian:bookworm-slim AS runtime
RUN useradd --uid 10001 --no-create-home --shell /usr/sbin/nologin appuser
ENV JAVA_HOME=/opt/jre
ENV PATH="${JAVA_HOME}/bin:${PATH}"

COPY --from=builder /custom-jre /opt/jre
COPY --from=builder --chown=10001:10001 /workspace/target/app.jar /app/app.jar

USER 10001:10001
# 容器内存感知参数：避免 JVM 读到宿主机内存触发 OOMKilled
ENTRYPOINT ["java", "-XX:MaxRAMPercentage=75.0", "-XX:+ExitOnOutOfMemoryError", "-jar", "/app/app.jar"]
```

### 3. Node.js / TypeScript：开发依赖全剥离

```dockerfile
# syntax=docker/dockerfile:1
FROM node:22-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci

FROM deps AS builder
COPY tsconfig.json ./
COPY src ./src
RUN npm run build
# 仅保留生产依赖，剥离 TypeScript、ESLint、Jest 等数百 MB devDependencies
RUN npm prune --omit=dev

FROM node:22-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/dist ./dist
COPY --from=builder --chown=node:node /app/package.json ./
USER node
EXPOSE 3000
ENTRYPOINT ["node", "dist/server.js"]
```

### 4. Python：使用 `uv` 与独立 Virtualenv 剥离编译链

```dockerfile
# syntax=docker/dockerfile:1
FROM python:3.12-slim-bookworm AS builder
# 直接从官方外部镜像拷贝静态二进制工具，无需 curl | sh！
COPY --from=ghcr.io/astral-sh/uv:0.5.14 /uv /usr/local/bin/uv

WORKDIR /app
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy

COPY pyproject.toml uv.lock ./
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --frozen --no-install-project --no-dev

COPY src ./src
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --frozen --no-dev

FROM python:3.12-slim-bookworm AS runtime
RUN useradd --uid 10001 --no-create-home --shell /usr/sbin/nologin appuser
WORKDIR /app
COPY --from=builder --chown=10001:10001 /app/.venv /app/.venv
COPY --from=builder --chown=10001:10001 /app/src /app/src
ENV PATH="/app/.venv/bin:$PATH" PYTHONUNBUFFERED=1
USER 10001:10001
ENTRYPOINT ["uvicorn", "src.main:app", "--host", "0.0.0.0", "--port", "8000"]
```

## 高阶技巧：`--target`、外部镜像拷贝与 BuildKit 并行执行

1. **一套 Dockerfile 复用 Dev / Test / Prod**：在同一个文件中定义 `AS dev`（包含热重载和调试器）、`AS test`（运行单测与 Lint）以及 `AS runtime`（生产极简镜像）。BuildKit 会根据目标构建依赖图（DAG），**并行执行彼此无依赖的阶段，并自动跳过目标链路不需要的阶段**：
   ```bash
   # 本地开发仅构建到 dev 阶段（自动跳过生产裁剪与测试阶段）
   docker build --target dev -t orders-api:dev .

   # CI 流水线运行测试阶段
   docker build --target test -t orders-api:test .
   ```
2. <strong>直接从任意外部镜像抽取工具（`COPY --from=<image>`）</strong>：无需先在镜像里 `apt-get install curl` 再去下载二进制，如上面 Python 示例中 `COPY --from=ghcr.io/astral-sh/uv:0.5.14 /uv /usr/local/bin/uv`，既避免引入下载工具链，又能享受 OCI 摘要校验与本地层缓存。

## 跨平台构建与远程镜像缓存：`docker buildx` 实战

现代 CI 节点往往是无状态的临时 Runner（每次构建完销毁磁盘，导致本地 BuildKit 缓存清空），同时还需要一次性交付 `amd64` 和 `arm64` 双架构镜像。使用 `docker buildx` 配合<strong>镜像仓库级缓存（Registry Cache）</strong>即可同时解决两个难题：

```bash
# 1. 创建支持多平台构建与高级缓存导出的 docker-container 驱动构建器
docker buildx create --name multiarch-builder --driver docker-container --bootstrap --use

# 2. 一次性构建 amd64 + arm64 双架构镜像并推送，同时读写远端仓库缓存
docker buildx build \
  --platform linux/amd64,linux/arm64 \
  --cache-from type=registry,ref=registry.example.com/shop/orders-api:buildcache \
  --cache-to type=registry,ref=registry.example.com/shop/orders-api:buildcache,mode=max \
  --tag registry.example.com/shop/orders-api:2.4.1 \
  --push \
  .
```

其中 **`mode=max`** 会把多阶段构建中间层（如 `builder` 阶段）一并导出至缓存索引，确保下一次 CI 在全新无状态 Runner 上运行也能毫秒级命中依赖下载层，而非每次重头编译。
