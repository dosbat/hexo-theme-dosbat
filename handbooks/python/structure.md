## 纯逻辑与 I/O 边界拆分

可维护的 Python 工程通常遵循“核心纯净、边缘交互”（Functional Core, Imperative Shell）原则：将解析、聚合、校验、计费、告警判定等业务规则封装为**纯函数**（输入明确、输出确定、无隐藏全局状态、不直接读写文件或网络），而把 CLI 参数解析、磁盘读写、HTTP 请求、数据库访问收拢到外层适配器模块中。

这种拆分带来的直接工程收益是极低的测试与重构成本：业务规则无需启动测试数据库或搭建假服务器即可在毫秒级完成数百个边界用例测试；当数据源从本地 CSV 切换到对象存储或 Kafka 时，核心模块甚至不需要修改一行代码。

```python
from dataclasses import dataclass
from typing import Iterable


@dataclass(frozen=True, slots=True)
class MetricRow:
    service: str
    status: int
    latency_ms: int


def summarize_service_health(
    rows: Iterable[MetricRow],
    *,
    slow_threshold_ms: int = 200,
) -> dict[str, dict[str, int | float]]:
    """纯函数：接收结构化指标流，返回各服务错误率与慢请求统计。"""
    totals: dict[str, int] = {}
    errors: dict[str, int] = {}
    slows: dict[str, int] = {}

    for row in rows:
        name = row.service
        totals[name] = totals.get(name, 0) + 1
        if row.status >= 500:
            errors[name] = errors.get(name, 0) + 1
        if row.latency_ms >= slow_threshold_ms:
            slows[name] = slows.get(name, 0) + 1

    report: dict[str, dict[str, int | float]] = {}
    for name, count in sorted(totals.items()):
        err_count = errors.get(name, 0)
        slow_count = slows.get(name, 0)
        error_rate = round(err_count / count, 4) if count > 0 else 0.0
        report[name] = {
            "total": count,
            "errors": err_count,
            "slow_requests": slow_count,
            "error_rate": error_rate,
        }
    return report
```

上述函数不关心 `rows` 来自文件流、内存列表还是数据库游标；通过 `Iterable[MetricRow]` 接收输入，即可无缝衔接流式读取与单元测试。

## 函数签名设计：位置参数、仅关键字参数与解包

糟糕的函数签名往往表现为一长串布尔标志与位置参数，例如 `fetch(url, True, False, 3, 10)`，调用者完全无法从字面判断每个参数的含义。Python 提供 `/`（仅位置参数，PEP 570）和 `*`（仅关键字参数，PEP 3102）来在接口层强制清晰度：

- 核心主对象保留为位置参数，提升高频调用流畅度；
- 所有可选配置、超时、阈值、开关标志放在 `*` 之后，强制调用方写出参数名，防止未来新增参数时破坏位置顺序；
- `*args` 与 `**kwargs` 主要用于装饰器、转发包装器或可扩展钩子，普通业务函数应避免滥用 `**kwargs`，否则静态类型检查器和 IDE 自动补全都会失效。

```python
from collections.abc import Callable


def retry_call[T](
    fn: Callable[[], T],
    /,
    *,
    max_attempts: int = 3,
    backoff_base: float = 0.5,
    on_retry: Callable[[int, Exception], None] | None = None,
) -> T:
    """位置限定被调函数，所有策略参数强制使用关键字传入。"""
    if max_attempts < 1:
        raise ValueError("max_attempts must be >= 1")

    last_exc: Exception | None = None
    for attempt in range(1, max_attempts + 1):
        try:
            return fn()
        except Exception as exc:
            last_exc = exc
            if attempt >= max_attempts:
                break
            if on_retry is not None:
                on_retry(attempt, exc)
    assert last_exc is not None
    raise last_exc
```

## 项目目录布局：`src/` 布局与模块导入陷阱

中小型项目常见“根目录平铺布局”（直接把包放在仓库根目录），这会埋下一个隐蔽隐患：在仓库根目录运行 `pytest` 时，Python 默认把当前工作目录（`""`）插入 `sys.path[0]`，导致测试代码直接导入了未打包的源码目录，而非安装在虚拟环境中的包。结果就是漏配 `package-data`、忘记声明依赖或缺失 `__init__.py` 等打包错误在本地全部“测试通过”，直到发布或容器构建时才暴露。

采用 **`src/` 布局**可以彻底消除这种本地幻觉：源码位于 `src/<package_name>/`，根目录不再存在同名包，测试必须通过可编辑安装（`pip install -e .`）或构建产物来导入模块，确保测试环境与真实安装态一致。

![Python 虚拟环境隔离、pyproject.toml 与模块导入链路](/manual-assets/diagrams/python-env-packaging.svg)

如上图所示，解释器导入模块时会依次查询内置模块（`sys.builtin_module_names`）、已缓存模块（`sys.modules`）以及 `sys.path` 列表中的各个目录。理解这一链路有助于避开三类高频导入故障：

1. **标准库遮蔽（Shadowing）**：切勿把脚本命名为 `json.py`、`logging.py`、`http.py`、`email.py`、`typing.py` 或 `test.py`，否则同目录运行脚本时会优先导入本地文件而非标准库，引发难以理解的 `AttributeError`。
2. **相对导入与脚本直跑冲突**：不要直接执行包内子文件 `python src/my_pkg/worker.py`，这会导致包上下文丢失且引发双份模块加载；始终使用模块方式启动 `python -m my_pkg.worker`。
3. **循环导入**：当模块 A 与 B 互相引用顶层符号时，优先将共享数据模型抽离到独立的 `models.py` 或 `types.py`；仅用于类型标注的互相引用可放入 `if TYPE_CHECKING:` 块中，运行时零开销。

## 现代类型提示体系（Python 3.10+）

Python 类型提示在运行时默认不做强制校验，但其核心价值在于：**作为机器可验证的接口契约**，配合 `mypy` 或 `pyright` 在代码运行前拦截空值解引用、字段拼写错误、不兼容容器类型等缺陷。

从 Python 3.10 起，无需再从 `typing` 导入老旧的 `List`、`Dict`、`Tuple`、`Optional`、`Union`，应优先采用原生泛型与联合语法：

| 场景 | 现代写法（3.10+） | 过时写法（不推荐） | 工程说明 |
| :--- | :--- | :--- | :--- |
| 泛型容器 | `list[str]`、`dict[str, int]` | `List[str]`、`Dict[str, int]` | PEP 585，直接支持内置类型下标 |
| 联合与可空 | `str \| None`、`int \| float` | `Optional[str]`、`Union[int, float]` | PEP 604，简洁直观 |
| 抽象集合参数 | `collections.abc.Sequence[str]` / `Mapping[str, Any]` | `list[str]` / `dict[str, Any]` | 函数入参遵循“宽进严出”，接受只读抽象协议 |
| 结构化子类型 | `typing.Protocol` | 强制继承抽象基类 `ABC` | 静态鸭子类型，天然利于解耦与测试替身 |
| 固定键字典 | `typing.TypedDict` | `dict[str, Any]` | 为 JSON/API 字典提供键名与值类型静态校验 |
| 可调用对象 | `collections.abc.Callable[[int, str], bool]` | `typing.Callable` | 明确回调函数签名 |

下面是一个综合使用 `Protocol`、`TypedDict` 与 `Callable` 解耦数据源与业务处理器的完整示例：

```python
from __future__ import annotations

from collections.abc import Callable, Sequence
from typing import Protocol, TypedDict


class RawAlertPayload(TypedDict):
    id: str
    severity: str
    retries: int


class AlertSink(Protocol):
    """结构化协议：任何实现 send 方法的对象都满足该接口，无需显式继承。"""

    def send(self, alert_id: str, message: str) -> bool: ...


def dispatch_alerts(
    payloads: Sequence[RawAlertPayload],
    sink: AlertSink,
    *,
    formatter: Callable[[RawAlertPayload], str],
    max_retries: int = 3,
) -> int:
    sent_count = 0
    for item in payloads:
        if item["retries"] > max_retries:
            continue
        message = formatter(item)
        if sink.send(item["id"], message):
            sent_count += 1
    return sent_count
```

## 用 ruff 与 mypy 建立自动化质量门禁

仅写类型标注却不运行检查工具，注释很快就会与真实实现脱节。推荐在 `pyproject.toml` 中统一配置 **`ruff`**（集 lint、import 排序、代码格式化于一体）与 **`mypy`**（静态类型检查），并接入 pre-commit 和 CI：

```toml
[tool.ruff]
target-version = "py312"
line-length = 100
src = ["src", "tests"]

[tool.ruff.lint]
select = ["E", "F", "I", "UP", "B", "SIM", "RUF"]
ignore = ["E501"]

[tool.mypy]
python_version = "3.12"
strict = true
warn_unused_ignores = true
warn_redundant_casts = true
disallow_untyped_defs = true
mypy_path = "src"
```

```bash
# 本地与 CI 标准检查流水线
ruff check .
ruff format --check .
mypy src tests
pytest -q
```

排查静态检查告警时，切忌大面积添加 `# type: ignore` 静音报错。如果确实遇到第三方库缺少类型桩（stubs），应优先安装 `types-*` 补丁包（如 `types-requests`、`types-PyYAML`），或精确标注错误码 `# type: ignore[import-untyped]` 以便后续升级时清理。
