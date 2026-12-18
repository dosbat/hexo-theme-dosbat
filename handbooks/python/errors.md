## 异常处理哲学：EAFP 与 LBYL 的工程取舍

Python 社区推崇 **EAFP（Easier to Ask for Forgiveness than Permission，先做再捕获异常）**，而不是 C/Java 风格常见的 **LBYL（Look Before You Leap，先检查再操作）**。这不只是编码品味，更关乎并发安全与原子性：例如在多进程环境下先执行 `if path.exists():` 再 `open(path)`，两个操作之间存在典型的 **TOCTOU（Time-of-Check to Time-of-Use）竞态窗口**——文件可能在检查后瞬间被删除或替换。直接 `open(path)` 并捕获 `FileNotFoundError` 既消除竞态，又省去一次额外系统调用。

不过 EAFP 并非万能：在**高频热点循环中预期绝大多数都会失败**的场景（例如解析大批可空字段），反复抛接异常的开销高于 `if` 判断；此时对明确可预测的业务前置条件采用 LBYL（如 `value.isdigit()` 或 `dict.get()`）更合理。

## 自定义异常层次与异常链（Exception Chaining）

生产系统必须清晰区分两类错误：**可预期的外部/业务错误**（如配置缺失、上游 503、输入格式非法）与**代码逻辑缺陷**（`KeyError`、`TypeError`、`ZeroDivisionError`）。最糟糕的写法是 `except Exception: return None`，它把真正的代码 Bug 静默吞掉，让排障陷入黑盒。

推荐为每个独立应用或库定义一个根异常类，再按语义派生子类，方便调用方按需精确捕获：

```python
from pathlib import Path
import json


class InspectorError(Exception):
    """当前应用所有可预期异常的统一基类。"""


class ConfigLoadError(InspectorError):
    """配置文件缺失、不可读或格式非法。"""


class SchemaValidationError(InspectorError):
    """配置结构或字段取值不符合契约。"""


def load_service_config(path: Path) -> dict[str, object]:
    try:
        raw = path.read_text(encoding="utf-8")
    except OSError as exc:
        # 使用 raise ... from exc 保留底层异常栈，便于根因追踪
        raise ConfigLoadError(f"无法读取配置文件: {path}") from exc

    try:
        data = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise ConfigLoadError(f"配置文件 JSON 语法错误 ({path}:{exc.lineno})") from exc

    if not isinstance(data, dict) or "endpoint" not in data:
        raise SchemaValidationError(f"缺少必填字段 'endpoint': {path}")
    return data
```

关于异常链的三个关键规则：

- 转换底层异常为领域异常时，必须使用 `raise DomainError(...) from exc`，让堆栈完整显示 `The above exception was the direct cause of the following exception`；
- 若故意向外部隐藏敏感内部堆栈细节，可使用 `raise PublicError("invalid token") from None` 显式截断链条；
- 在需要记录日志并原样重抛时，使用不带参数的 `raise`（不要写 `raise exc`），以保留原始 traceback 行号。

## 上下文管理器：确保资源确定性释放

凡涉及文件句柄、数据库连接、临时锁、指标计时器或工作目录切换的操作，都应封装为上下文管理器，保证无论正常返回还是中途抛异常都会执行清理逻辑。除了实现 `__enter__`/`__exit__`，标准库 **`contextlib.contextmanager`** 能用几行生成器代码构造简洁可靠的管理器：

```python
from collections.abc import Iterator
from contextlib import contextmanager
import logging
import time

logger = logging.getLogger(__name__)


@contextmanager
def track_stage(stage_name: str) -> Iterator[None]:
    start = time.perf_counter()
    logger.info("stage_start stage=%s", stage_name)
    try:
        yield
    except Exception:
        elapsed_ms = (time.perf_counter() - start) * 1000
        logger.exception("stage_failed stage=%s elapsed_ms=%.2f", stage_name, elapsed_ms)
        raise
    else:
        elapsed_ms = (time.perf_counter() - start) * 1000
        logger.info("stage_ok stage=%s elapsed_ms=%.2f", stage_name, elapsed_ms)
```

注意：`try ... finally` 必须包裹 `yield`，否则当 `with` 代码块内部抛出异常时，`yield` 之后的清理语句根本不会执行。

## 生产级 logging 配置：轮转、结构化 JSON 与惰性格式化

切勿在服务端或批处理脚本中滥用 `print()` 充当日志：它缺乏级别过滤、时间戳、模块来源和文件轮转机制。使用标准库 `logging` 时应遵循以下工程规范：

1. **按模块命名 Logger**：每个文件顶部写 `logger = logging.getLogger(__name__)`，禁止在库代码里调用 `logging.basicConfig()` 劫持全局根日志器；
2. **始终使用惰性 `%s` 格式化**：写 `logger.debug("parsed %d rows from %s", count, path)`，而不是 `logger.debug(f"parsed {count} rows")`——后者即使 DEBUG 级别被禁用也会白白执行字符串拼接与对象 `__str__`；
3. **集中通过 `logging.config.dictConfig` 配置**：在程序入口处一次性配置控制台输出、按大小/时间轮转文件处理器（`RotatingFileHandler` / `TimedRotatingFileHandler`），以及面向 ELK/Loki 采集的 JSON 格式器。

```python
import json
import logging
import logging.config
from datetime import datetime, timezone


class JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        payload: dict[str, object] = {
            "ts": datetime.fromtimestamp(record.created, tz=timezone.utc).isoformat(),
            "level": record.levelname,
            "logger": record.name,
            "message": record.getMessage(),
        }
        if record.exc_info:
            payload["exception"] = self.formatException(record.exc_info)
        return json.dumps(payload, ensure_ascii=False)


def setup_logging(log_file: str = "app.log", level: str = "INFO") -> None:
    logging.config.dictConfig(
        {
            "version": 1,
            "disable_existing_loggers": False,
            "formatters": {
                "json": {"()": JsonFormatter},
                "console": {
                    "format": "%(asctime)s %(levelname)-7s [%(name)s] %(message)s",
                },
            },
            "handlers": {
                "stderr": {
                    "class": "logging.StreamHandler",
                    "formatter": "console",
                    "level": level,
                },
                "file": {
                    "class": "logging.handlers.RotatingFileHandler",
                    "filename": log_file,
                    "maxBytes": 10 * 1024 * 1024,
                    "backupCount": 5,
                    "encoding": "utf-8",
                    "formatter": "json",
                    "level": level,
                },
            },
            "root": {"handlers": ["stderr", "file"], "level": level},
        }
    )
```

## 单元测试：unittest 与 pytest 实战对比

测试的价值在于固定边界条件和异常路径，防止后续重构把修好的 Bug 重新带回来。标准库 `unittest` 与社区事实标准 `pytest` 的核心差异如下：

| 维度 | `unittest`（标准库） | `pytest`（第三方主流） |
| :--- | :--- | :--- |
| 外部依赖 | 零依赖，任意 Python 环境直接运行 | 需安装 `pytest`，生态插件极其丰富 |
| 用例写法 | 继承 `unittest.TestCase` + `self.assertEqual` | 普通函数 + 原生 `assert`（自动展开详细 diff） |
| 夹具复用 | `setUp` / `tearDown` / `setUpClass` | 声明式 `@pytest.fixture`，支持作用域与依赖注入 |
| 参数化测试 | `self.subTest()` | `@pytest.mark.parametrize`（报告粒度清晰） |
| 隔离与替身 | `unittest.mock.patch` / `MagicMock` | 兼容 `unittest.mock`，额外内置 `monkeypatch`、`tmp_path`、`caplog` |

下面展示用 `pytest` 结合 `tmp_path`、`parametrize` 与 `unittest.mock.patch` 覆盖正常路径、坏数据路径与外部调用隔离的完整范式：

```python
from pathlib import Path
from unittest.mock import patch
import pytest

from ops_inspector.config import ConfigLoadError, SchemaValidationError, load_service_config


@pytest.mark.parametrize(
    ("raw_content", "expected_exc"),
    [
        ("{bad json", ConfigLoadError),
        ('{"timeout": 5}', SchemaValidationError),
        ("[]", SchemaValidationError),
    ],
)
def test_load_service_config_invalid_cases(
    tmp_path: Path, raw_content: str, expected_exc: type[Exception]
) -> None:
    cfg_file = tmp_path / "service.json"
    cfg_file.write_text(raw_content, encoding="utf-8")

    with pytest.raises(expected_exc):
        load_service_config(cfg_file)


def test_fetch_with_mocked_http() -> None:
    # 关键规则：patch 目标必须写“被测模块中引用该名称的位置”，而非定义处
    with patch("ops_inspector.client.urlopen") as mock_open:
        mock_open.return_value.__enter__.return_value.read.return_value = b'{"ok": true}'
        from ops_inspector.client import check_health

        assert check_health("https://example.internal/health") is True
        mock_open.assert_called_once()
```

```bash
# 运行标准库 unittest 发现测试
python -m unittest discover -s tests -p "test_*.py" -v

# 运行 pytest 并输出覆盖率与慢用例耗时
pytest -v --durations=10 --cov=ops_inspector --cov-report=term-missing
```

## 常见误区与排查要点

- **裸 `except:` 捕获了 `KeyboardInterrupt` 和 `SystemExit`**：导致 `Ctrl+C` 无法终止程序，必须至少收窄为 `except Exception:`，更佳做法是只捕获明确预期的异常类型。
- **`mock.patch` 路径写错导致未生效**：如果 `a.py` 写了 `from b import fetch`，测试 `a.py` 时必须 `patch("a.fetch")` 而不是 `patch("b.fetch")`；更根本的解耦方案是通过参数依赖注入（如传入 `Protocol` 客户端），减少对 `patch` 的依赖。
- **多进程下共享同一个 `RotatingFileHandler` 导致日志错乱或 Windows 轮转报错**：多进程架构应改用 `QueueHandler` + `QueueListener` 集中写盘，或者直接输出 JSON 到 `stdout/stderr` 由容器运行时或 `systemd-journald` 统一采集与轮转。
