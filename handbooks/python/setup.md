## 解释器版本选择与运行环境边界

工程实践中，Python 项目的“在我机器上能跑”问题绝大多数源于解释器路径混乱和全局包污染。当前生产环境建议优先选择 **Python 3.11、3.12 或 3.13**：3.11 引入了自适应特化解释器（PEP 659）与内置 `tomllib`，性能较 3.10 显著提升；3.12 优化了子解释器与类型参数语法（PEP 695）并移除大量过时标准库依赖；3.13 提供改进的交互式 REPL 与实验性自由线程构建（free-threaded）。如果项目没有历史 C 扩展兼容性包袱，建议以 Python 3.12 为主力基线，并在 CI 中覆盖最低支持版本与最新稳定版。

在安装依赖或执行脚本前，务必确认终端调用的解释器与 `pip` 属于同一套环境。系统自带的 `/usr/bin/python3` 通常承担着操作系统包管理器（如 `apt`、`dnf`）的底层脚本职责，直接向系统目录写入第三方包极易破坏系统工具链。自 Debian 12、Ubuntu 23.04 与较新 macOS Homebrew 起，发行版普遍落实了 **PEP 668（Externally Managed Environments）**，通过在系统标准库目录下放置 `EXTERNALLY-MANAGED` 标记文件阻止全局 `pip install`，并报出 `error: externally-managed-environment`。遇到该提示时，绝不要轻易添加 `--break-system-packages` 绕过保护，正确做法是创建项目级虚拟环境，或用 `pipx`/`uv tool` 安装全局命令行工具。

```bash
# 检查当前 shell 解析到的 Python 路径、版本以及模块搜索目录
python3 -c "import sys; print(sys.executable); print(sys.version); print(sys.prefix)"

# 始终通过 python -m pip 调用，避免 pip 命令指向另一套解释器
python3 -m pip --version

# 在 Windows 上可用 py 启动器显式指定版本
py -0p
py -3.12 -m venv .venv
```

## 虚拟环境隔离原理与工具选型

Python 虚拟环境（`venv`）并不复制完整的标准库，而是构建一个轻量目录结构：在 `.venv/bin`（Windows 为 `.venv\Scripts`）放置指向基础解释器的符号链接或启动器，并在根目录写入 `pyvenv.cfg`。当解释器启动并检测到上级目录存在 `pyvenv.cfg` 时，会在初始化 `site` 模块阶段重写 `sys.prefix` 与 `sys.path`，将当前项目的 `site-packages` 置于搜索链前端，同时屏蔽系统级第三方包（除非配置 `include-system-site-packages = true`）。

![Python 虚拟环境隔离、pyproject.toml 与模块导入链路](/manual-assets/diagrams/python-env-packaging.svg)

图中展示了从 `.venv` 解释器启动、`pyproject.toml` 元数据解析到 `sys.path` 模块查找的完整隔离链路：虚拟环境确保每个项目拥有独立的依赖树，而 `pyproject.toml` 则作为声明式入口统一约束构建后端、版本范围与脚本入口。

在现代 Python 工具链中，不同隔离工具各司其职，应按场景选型而非混用：

| 工具 | 典型定位 | 隔离粒度 | 锁文件支持 | 适用场景与优势 |
| :--- | :--- | :--- | :--- | :--- |
| `venv` + `pip` | 标准库内置方案 | 项目级目录 | 需配合 `pip-compile` 或 `pip freeze` | 零外部依赖、CI/容器环境通用、学习成本最低 |
| `uv` | Rust 编写的一体化包与环境管理器 | 项目级 + 工具级 + 解释器管理 | 原生 `uv.lock`（跨平台） | 极速解析与安装（比 pip 快 10–100 倍），可替代 `venv`/`pip`/`pipx`/`pyenv` |
| `pipx` | CLI 应用隔离安装器 | 按工具独立虚拟环境 | 不负责项目依赖锁定 | 安装 `ruff`、`black`、`ansible` 等全局命令行工具，不污染系统或项目环境 |
| `conda` / `mamba` | 跨语言二进制包管理器 | 独立环境含非 Python 库 | `conda-lock` / `environment.yml` | 强依赖 CUDA、GDAL、Fortran 等底层 C/C++ 系统库的科学计算场景 |

使用内置 `venv` 或 `uv` 建立隔离环境并验证解释器归属的标准流程如下：

```bash
# 方式一：标准库 venv（Linux / macOS）
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install --upgrade pip

# 方式二：使用 uv 初始化项目并自动创建 .venv 与 uv.lock
uv init --python 3.12
uv add httpx pydantic
uv add --dev pytest ruff mypy
uv run pytest

# 使用 pipx 安装不进入项目依赖树的全局开发工具
pipx install ruff
pipx install pre-commit
```

## pyproject.toml 规范与可复现依赖锁定

自 PEP 518 与 PEP 621 成为社区事实标准后，`pyproject.toml` 已经取代零散的 `setup.py`、`setup.cfg` 和纯手工维护的 `requirements.txt`。核心原则是区分**抽象依赖（Abstract Dependencies）**与**具体锁定依赖（Locked Dependencies）**：

- `pyproject.toml` 只声明项目直接依赖的包及合理的兼容版本范围（例如 `httpx>=0.27,<1.0`），确保库或应用具备升级弹性；
- 锁文件（`requirements.lock` 或 `uv.lock`）记录完整的传递依赖图、精确版本号以及每个发布包（wheel/sdist）的 SHA-256 哈希，保障开发、测试与生产环境逐字节一致。

```toml
[build-system]
requires = ["hatchling>=1.25"]
build-backend = "hatchling.build"

[project]
name = "ops-inspector"
version = "0.4.0"
description = "Production host and log inspection toolkit"
requires-python = ">=3.11"
dependencies = [
    "httpx>=0.27.0,<0.29.0",
    "pydantic>=2.9.0,<3.0.0",
]

[project.optional-dependencies]
dev = [
    "pytest>=8.3.0",
    "ruff>=0.7.0",
    "mypy>=1.11.0",
]

[project.scripts]
ops-inspect = "ops_inspector.cli:main"

[tool.hatch.build.targets.wheel]
packages = ["src/ops_inspector"]
```

在安全要求较高的交付流水线中，建议启用 `--require-hashes` 安装锁文件，防止镜像源被投毒或构建过程中发生静默版本漂移：

```bash
# 使用 uv 从 pyproject.toml 编译带 SHA-256 校验和的跨平台/指定平台锁文件
uv pip compile pyproject.toml --generate-hashes -o requirements.lock

# 在生产镜像或离线构建机上严格校验哈希并禁止隐式解析传递依赖
python -m pip install --no-deps --require-hashes -r requirements.lock

# 可编辑模式安装本地项目（配合 src/ 布局进行开发调试）
python -m pip install --no-build-isolation -e ".[dev]"
```

## 镜像源配置、版本控制与容器层缓存

国内服务器或企业内网直接访问 `pypi.org` 常出现超时或连接重置。不建议把 `-i https://...` 硬编码到公共仓库脚本里，而是通过用户级配置文件或环境变量注入，这样既能加速本地与内网构建，又不会影响外部协作者或私有制品库（如 Nexus、Harbor、Artifactory）的切换。

```ini
# Linux/macOS: ~/.config/pip/pip.conf
# Windows: %APPDATA%\pip\pip.ini
[global]
index-url = https://pypi.tuna.tsinghua.edu.cn/simple
extra-index-url = https://mirrors.aliyun.com/pypi/simple/
timeout = 30
retries = 3

[install]
prefer-binary = true
```

> **安全警示**：当同时配置私有源和公网源时，务必小心 **Dependency Confusion（依赖混淆）** 攻击。`pip` 会比较 `index-url` 与 `extra-index-url` 中所有同名包的最高版本号，攻击者若在公网注册同名高版本包就可能被错误拉取。企业私有源应配置上游代理缓存，客户端仅设置单一 `index-url` 指向内网聚合源。

版本控制仓库中必须严格排除虚拟环境与字节码产物，避免平台相关的二进制文件污染 Git 历史：

```gitignore
# .gitignore 关键条目
.venv/
venv/
__pycache__/
*.py[cod]
*.egg-info/
dist/
build/
.pytest_cache/
.mypy_cache/
.ruff_cache/
.env
```

在容器化部署时，为了最大化利用 Docker 构建层缓存并减小镜像体积，应将依赖清单与业务源码分开拷贝，并配合多阶段构建和 BuildKit 缓存挂载：

```dockerfile
# syntax=docker/dockerfile:1.7
FROM python:3.12-slim AS builder

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

WORKDIR /app
RUN python -m venv /opt/venv
ENV PATH="/opt/venv/bin:$PATH"

# 先仅复制锁定依赖文件，源码变动时不会使依赖安装层失效
COPY requirements.lock .
RUN --mount=type=cache,target=/root/.cache/pip \
    python -m pip install --no-deps --require-hashes -r requirements.lock

COPY pyproject.toml .
COPY src ./src
RUN python -m pip install --no-deps --no-build-isolation .

FROM python:3.12-slim AS runtime
WORKDIR /app
COPY --from=builder /opt/venv /opt/venv
ENV PATH="/opt/venv/bin:$PATH" \
    PYTHONUNBUFFERED=1

USER 65532:65532
ENTRYPOINT ["ops-inspect"]
```

## 常见故障与排查清单

1. **安装了包却提示 `ModuleNotFoundError`**：多半是 `pip` 与 `python` 分属不同解释器，或 IDE 未切换到 `.venv/bin/python`。执行 `python -c "import sys; print(sys.executable)"` 与 `python -m pip list` 对齐环境，并用 `python -m pytest` 替代裸 `pytest`。
2. **`pip freeze > requirements.txt` 混入不可移植路径**：本地 editable 安装或 Git 依赖会生成 `pkg @ file:///Users/...` 条目，导致 CI 失败。改用 `pyproject.toml` 配合 `uv pip compile` 生成干净锁文件。
3. **无 wheel 导致编译 C 扩展失败**：在 Alpine Linux（musl libc）上安装 `psycopg`、`cryptography`、`numpy` 时极易触发源码编译失败。优先选用基于 glibc 的 `python:3.12-slim`（Debian）基础镜像，它能直接复用 PyPI 提供的 `manylinux` 预编译 wheel。
4. **激活虚拟环境后仍读到旧脚本**：部分系统工具会缓存 shell 的命令哈希表，激活或重建 `.venv` 后可执行 `hash -r`（bash/zsh）或确认 `which python` 指向 `.venv` 内部。
