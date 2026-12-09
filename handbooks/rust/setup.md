## Rustup 工具链与目标平台管理

在团队协作与 CI/CD 环境中，编译器版本漂移往往导致 Clippy 规则变化或 MSRV（最低支持 Rust 版本）被无意破坏。`rustup` 负责统一管理多套工具链（`stable`、`beta`、`nightly` 或固定版本号）、组件（`clippy`、`rustfmt`、`rust-src`）以及交叉编译目标（target triple）。

```bash
# 安装指定稳定版并设为默认，避免跟随滚动更新引入意外 lint 变更
rustup toolchain install 1.84.1 --component rustfmt,clippy,rust-src
rustup default 1.84.1

# 为静态链接容器镜像添加 musl 目标，为前端/插件场景添加 wasm32 目标
rustup target add x86_64-unknown-linux-musl
rustup target add wasm32-unknown-unknown

# 查看当前激活的工具链、组件与目标列表
rustup show
```

为了保证开发者本机与 CI 使用完全一致的编译器版本，建议在仓库根目录提交 `rust-toolchain.toml`：

```toml
[toolchain]
channel = "1.84.1"
components = ["rustfmt", "clippy"]
targets = ["x86_64-unknown-linux-musl"]
profile = "minimal"
```

## Cargo.toml、Cargo.lock 与国内镜像加速

`Cargo.toml` 声明包元数据、特性开关（`features`）与语义化版本约束；`Cargo.lock` 记录精确解析后的依赖树和校验和。工程界的基本约定如下：

| 项目类型 | 是否提交 `Cargo.lock` | 原因与工程考量 |
| --- | --- | --- |
| 二进制服务 / CLI 应用 | **必须提交** | 保证开发、测试与线上构建复现完全一致的依赖版本 |
| 供外部复用的 Library crate | 通常忽略（或按团队规范在 CI 验证） | 下游应用最终决定依赖解析，避免锁死版本掩盖兼容问题 |
| 混合型 Workspace（含 bin 与 lib） | **必须提交** | Workspace 根目录共享单一 `Cargo.lock`，确保服务产物可复现 |

国内网络环境下直接拉取 `crates.io` 常出现超时，可在 `~/.cargo/config.toml` 中配置稀疏索引协议（`sparse`），大幅缩短索引更新时间：

```toml
[source.crates-io]
replace-with = "rsproxy-sparse"

[source.rsproxy-sparse]
registry = "sparse+https://rsproxy.cn/index/"

[net]
git-fetch-with-cli = true
retry = 3
```

> 生产构建建议使用 `cargo build --release --locked`（或 `--frozen` 配合 `cargo vendor`），强制校验 `Cargo.lock` 未发生漂移，防止 CI 静默升级次版本引入回归。

## Workspace 多 Crate 架构组织

中大型 Rust 项目应避免将所有模块堆砌在单个 crate 中，否则微小改动会触发全量重编。使用 Cargo Workspace 可按领域拆分为多个子 crate，共享 `target/` 编译缓存、`Cargo.lock` 以及统一依赖版本。

```toml
# 根目录 Cargo.toml（虚拟工作空间）
[workspace]
resolver = "2"
members = [
    "crates/domain",
    "crates/storage",
    "crates/api-server",
    "crates/admin-cli",
]

[workspace.package]
edition = "2021"
rust-version = "1.80"
license = "MIT OR Apache-2.0"

[workspace.dependencies]
tokio = { version = "1.43", features = ["full"] }
serde = { version = "1.0", features = ["derive"] }
thiserror = "2.0"
anyhow = "1.0"
tracing = "0.1"

[workspace.lints.clippy]
unwrap_used = "deny"
expect_used = "warn"
dbg_macro = "deny"
```

子 crate（例如 `crates/api-server/Cargo.toml`）通过 `.workspace = true` 继承版本号与统一 lint 策略，彻底消除多 crate 间的依赖版本分裂：

```toml
[package]
name = "api-server"
version = "0.3.0"
edition.workspace = true
rust-version.workspace = true

[dependencies]
domain = { path = "../domain" }
tokio.workspace = true
serde.workspace = true
tracing.workspace = true

[lints]
workspace = true
```

## 日常开发流水线：check、fmt 与 clippy

`cargo build` 会执行完整的 LLVM 代码生成与链接，日常编辑期应优先使用 `cargo check` 只跑类型检查与借用检查，反馈速度通常快 3～5 倍。在提交代码与 CI 门禁中推荐固化以下检查序列：

```bash
# 1. 快速检查整个工作空间（含测试与示例目标）
cargo check --workspace --all-targets

# 2. 校验代码格式（CI 中使用 --check，只报错不修改文件）
cargo fmt --all -- --check

# 3. 严格静态分析：将所有警告视为错误，开启 pedantic 关键约束
cargo clippy --workspace --all-targets --all-features -- -D warnings

# 4. 校验第三方依赖许可证与安全漏洞（需安装 cargo-audit / cargo-deny）
cargo audit
```

## 常用构建 Profile 与编译加速实践

合理配置开发与发布 Profile 可以在不牺牲线上性能的前提下显著缩短本地编译等待时间：

```toml
# 根目录 Cargo.toml
[profile.dev.package."*"]
# 第三方依赖启用轻量优化，解决加密/压缩/序列化库在 debug 模式下过慢的问题
opt-level = 2

[profile.release]
opt-level = 3
lto = "thin"
codegen-units = 1
strip = "symbols"
panic = "abort"

[profile.profiling]
inherits = "release"
debug = true
strip = "none"
```

此外，Linux 环境可在 `~/.cargo/config.toml` 中切换 `mold` 或 `lld` 链接器并结合 `sccache`，将大型 Workspace 的增量链接耗时从数秒降至数百毫秒。

## 常见踩坑与排查清单

- **特性（Feature）污染**：Workspace 内若某个测试 crate 启用了依赖的额外 feature，Cargo 的特征合并机制会导致同构建图中的其他 crate 一并启用；务必使用 `resolver = "2"` 隔离 `build-dependencies` 与 `dev-dependencies` 的特征。
- **未清理的过期产物**：`target/` 目录随时间推移极易膨胀至数十 GB，建议定期执行 `cargo clean` 或使用 `cargo-sweep` 按天清理陈旧构建缓存。
- **CI 忘记加 `--all-targets`**：仅运行 `cargo clippy` 不会检查 `tests/`、基准测试与示例代码中的编译错误，门禁命令必须显式带上 `--workspace --all-targets`。
- **忽略 MSRV 验证**：声明了 `rust-version` 后，应在 CI 中额外配置一台对应旧版本工具链的检查任务，防止团队成员无意引入高版本标准库 API。
