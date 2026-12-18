## 配置来源与不可动摇的覆盖优先级

云原生与多环境交付（开发、测试、预发、生产）要求同一份代码制品不经修改即可在不同环境中运行，差异完全由外部配置驱动。缺乏清晰优先级的项目往往出现“改了配置文件却没生效”或“线上环境变量被本地 `.env` 意外覆盖”的事故。

业界通用的配置分层覆盖顺序（从高到低，后者仅在前者未显式提供时生效）如下：

| 优先级 | 配置来源 | 典型用途 | 是否纳入 Git |
| :--- | :--- | :--- | :--- |
| 1（最高） | **CLI 命令行参数**（`--timeout 15`） | 临时覆写、一次性排障或 Cron 作业定制 | 否 |
| 2 | **进程环境变量**（`os.environ`） | 容器/K8s Secret 注入、CI/CD 动态开关 | 否 |
| 3 | **本地 `.env` / `local.toml`** | 开发者本机快捷配置，绝不覆盖真实进程环境变量 | **严禁入库** |
| 4 | **主配置文件**（`config.toml` / `settings.ini`） | 团队共享的非敏感结构化配置 | 可入库（不含密钥） |
| 5（最低） | **代码内建默认值** | 安全保守的兜底参数（仅适用于非密钥项） | 是 |

## 解析配置文件：`tomllib` 与 `configparser`

Python 3.11 起标准库内置了 **`tomllib`**（只读 TOML 解析器），相比传统 INI 拥有原生整数、布尔、数组和嵌套表类型，推荐作为新项目的首选配置格式；而需要兼容既有运维脚本或 `.ini`/`.cfg` 资产时，标准库 **`configparser`** 依然是最稳妥的零依赖选择。

需要注意的是：
- `tomllib.load(fh)` 必须以**二进制模式 `"rb"`** 打开文件，因为 TOML 规范强制 UTF-8 编码；
- `configparser` 读取出的所有值本质上都是字符串，且默认会对 `%` 执行插值替换（密码或 URL 里带 `%` 会报错），生产代码建议使用 `configparser.ConfigParser(interpolation=None)` 关闭隐式插值。

```toml
# config.toml 示例
[service]
host = "127.0.0.1"
port = 8080
debug = false
timeout_sec = 10.0

[storage]
db_path = "/var/lib/ops/state.db"
```

```ini
# settings.ini 等价示例
[service]
host = 127.0.0.1
port = 8080
debug = false
timeout_sec = 10.0

[storage]
db_path = /var/lib/ops/state.db
```

## 严格解析、启动期 Fail-Fast 与密钥脱敏

环境变量里的一切值都是 `str`，最经典的坑莫过于直接写 `bool(os.environ.get("DEBUG", False))`——在 Python 中 `bool("false")`、`bool("0")` 和 `bool("no")` **全部为 `True`**！把 `DEBUG=false` 误判为开启调试模式曾在无数线上系统中引发敏感信息泄漏事故。

稳健的配置加载器必须做到三点：
1. **严格解析布尔与数值**：仅认可明确白名单（如 `true/1/yes/on` 与 `false/0/no/off`），遇到 `DEBUG=flase` 这类拼写错误直接报错，绝不静默回退；
2. **启动期快速失败（Fail-Fast）**：在 `main()` 最开始一次性加载、合并并校验全部配置项，把字段错误和端口范围越界在进程启动 10 毫秒内暴露出来，而不是运行到凌晨三点触发某个分支才崩溃；
3. **日志与 `repr` 自动脱敏**：对 API Token、数据库密码等敏感字段设置 `field(repr=False)` 并提供统一的脱敏视图，防止调试日志或异常堆栈将密钥明文写入磁盘与 ELK。

```python
from __future__ import annotations

import configparser
from collections.abc import Mapping
from dataclasses import dataclass, field
import os
from pathlib import Path
import tomllib
from typing import Any


class ConfigError(ValueError):
    """配置解析或校验失败。"""


def parse_strict_bool(value: object, *, key: str) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        normalized = value.strip().lower()
        if normalized in {"1", "true", "yes", "on"}:
            return True
        if normalized in {"0", "false", "no", "off"}:
            return False
    raise ConfigError(f"Invalid boolean for {key}: {value!r}")


def parse_int_range(value: object, *, key: str, min_val: int, max_val: int) -> int:
    if isinstance(value, bool):
        raise ConfigError(f"Expected integer for {key}, got bool {value!r}")
    try:
        parsed = int(str(value).strip())
    except ValueError as exc:
        raise ConfigError(f"Invalid integer for {key}: {value!r}") from exc
    if not (min_val <= parsed <= max_val):
        raise ConfigError(f"{key}={parsed} out of range [{min_val}, {max_val}]")
    return parsed


@dataclass(frozen=True, slots=True)
class AppConfig:
    host: str
    port: int
    debug: bool
    timeout_sec: float
    api_token: str = field(repr=False)  # 防止 repr/日志意外打印明文密钥

    def __post_init__(self) -> None:
        if not self.host.strip():
            raise ConfigError("service.host must not be empty")
        if self.timeout_sec <= 0:
            raise ConfigError(f"service.timeout_sec must be > 0, got {self.timeout_sec}")
        if not self.api_token:
            raise ConfigError("APP_API_TOKEN is required")

    def safe_summary(self) -> dict[str, object]:
        masked = f"{self.api_token[:3]}***" if len(self.api_token) >= 6 else "***"
        return {
            "host": self.host,
            "port": self.port,
            "debug": self.debug,
            "timeout_sec": self.timeout_sec,
            "api_token": masked,
        }


def _load_file_section(path: Path | None) -> dict[str, Any]:
    if path is None:
        return {}
    if not path.is_file():
        raise ConfigError(f"Config file not found: {path}")
    if path.suffix.lower() == ".toml":
        with path.open("rb") as fh:
            data = tomllib.load(fh)
        section = data.get("service", {})
        if not isinstance(section, dict):
            raise ConfigError("[service] section must be a table")
        return dict(section)
    if path.suffix.lower() in {".ini", ".cfg"}:
        parser = configparser.ConfigParser(interpolation=None)
        with path.open("r", encoding="utf-8") as fh:
            parser.read_file(fh)
        return dict(parser["service"]) if parser.has_section("service") else {}
    raise ConfigError(f"Unsupported config format: {path.suffix}")


def load_config(
    *,
    config_path: Path | None = None,
    cli_overrides: Mapping[str, object] | None = None,
    env: Mapping[str, str] | None = None,
) -> AppConfig:
    """按 CLI > 环境变量 > 配置文件 > 默认值 顺序合并并严格校验。"""
    environ = os.environ if env is None else env
    file_cfg = _load_file_section(config_path)
    cli = dict(cli_overrides or {})

    def pick(name: str, env_key: str, default: object) -> object:
        if name in cli and cli[name] is not None:
            return cli[name]
        if env_key in environ and environ[env_key] != "":
            return environ[env_key]
        if name in file_cfg:
            return file_cfg[name]
        return default

    return AppConfig(
        host=str(pick("host", "APP_HOST", "127.0.0.1")),
        port=parse_int_range(pick("port", "APP_PORT", 8080), key="port", min_val=1, max_val=65535),
        debug=parse_strict_bool(pick("debug", "APP_DEBUG", False), key="debug"),
        timeout_sec=float(pick("timeout_sec", "APP_TIMEOUT_SEC", 10.0)),
        api_token=str(pick("api_token", "APP_API_TOKEN", "")),
    )
```

上述 `load_config` 将 `env` 声明为可选映射参数（默认 `os.environ`），使单元测试可以直接传入纯字典验证全部优先级组合，而无需污染全局进程环境变量。

## 安全与运维排查清单

- **启动时打印生效配置摘要（脱敏后）**：服务初始化完成后记录一条 `INFO` 日志输出 `config.safe_summary()` 以及实际加载的配置文件绝对路径，能把“以为读了 `/etc/app/config.toml` 实际读了 `./config.toml`”这类故障缩短到 5 秒内定位。
- **区分空字符串与未设置**：在 Shell 或 Docker Compose 中 `APP_PORT=""` 会向进程注入空字符串；若不区分未设置与空串，容易把原本配置文件里有效的端口覆盖成非法空值。
- **严禁将 `.env` 或包含凭证的配置文件提交到 Git**：在 `.gitignore` 中加入 `.env`、`.env.*`（仅保留不含真实密钥的 `.env.example` 模板），并配置 pre-commit 密钥扫描（如 `gitleaks` / `detect-secrets`）。
- **命令行检查配置解析结果**：为工具提供一个 `--check-config` 或 `config show` 子命令，在发版脚本或 Kubernetes `initContainer` 中先做离线配置自检再启动主进程。
