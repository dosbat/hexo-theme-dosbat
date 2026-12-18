## 用 `@dataclass` 建模领域记录

在 Python 工程中，类最常见也最健康的用途不是构造深层继承树，而是**清晰地表达数据结构与业务边界**。当一条巡检记录、任务配置或指标快照带有 3 个以上字段时，继续用裸 `dict` 会让拼写错误与字段缺失一路潜伏到运行时；而手工编写 `__init__`、`__repr__`、`__eq__` 又充满样板代码。

标准库 **`@dataclass`** 自动生成构造器、可读字符串表示和值比较，搭配 **`frozen=True`** 与 <strong>`slots=True`</strong>（Python 3.10+）还能同时收获三项关键工程收益：

1. <strong>不可变性（`frozen=True`）</strong>：防止记录在传递链路中被下游意外篡改，且天然可哈希（可放入 `set` 或用作 `dict` 键）；
2. <strong>内存与属性访问优化（`slots=True`）</strong>：取消每个实例独立的 `__dict__` 哈希表，百万级记录场景下内存占用通常可下降 40%–60%，同时彻底杜绝拼错属性名动态挂属性的 Bug；
3. <strong>构造期自校验（`__post_init__`）</strong>：确保任何非法对象在创建瞬间就快速失败（Fail Fast），系统内部不再流传“半合法对象”。

```python
from __future__ import annotations

from dataclasses import dataclass, field
from enum import StrEnum


class Severity(StrEnum):
    OK = "ok"
    WARN = "warn"
    CRITICAL = "critical"


@dataclass(frozen=True, slots=True)
class CheckRecord:
    host: str
    service: str
    latency_ms: int
    severity: Severity
    # 关键：可变默认值必须使用 default_factory，绝不能写 tags: tuple[str, ...] = []
    tags: tuple[str, ...] = field(default_factory=tuple)

    def __post_init__(self) -> None:
        if not self.host.strip():
            raise ValueError("host must be non-empty")
        if self.latency_ms < 0:
            raise ValueError(f"latency_ms must be >= 0, got {self.latency_ms}")
```

`StrEnum`（Python 3.11+）同时继承 `str` 和 `Enum`，既具备枚举的类型安全与穷举清晰度，又可以直接参与 JSON 序列化与日志字符串输出，无需到处写 `.value`。

## 数据容器选型对比

Python 提供了多种建模数据结构的方式，选型应依据校验复杂度、性能开销和外部依赖策略决定：

| 方案 | 可变性 | 内存开销 | 运行时校验 | 典型适用场景 |
| :--- | :--- | :--- | :--- | :--- |
| `@dataclass(frozen=True, slots=True)` | 不可变 | 低 | `__post_init__` 手工校验 | 内部领域模型、巡检记录、零第三方依赖项目 |
| `typing.NamedTuple` | 不可变 | 极低 | 弱（需重写 `__new__`） | 轻量元组解包、兼容旧元组接口、高频小对象 |
| `typing.TypedDict` | 可变（本质为 `dict`） | 中 | 无（仅静态检查） | 直接操作外部 JSON 字典且不想做对象转换 |
| `pydantic.BaseModel` | 默认可变（可 `frozen=True`） | 较高 | 极强（自动类型转换与嵌套校验） | Web API 入参、外部不可信 JSON/配置反序列化边界 |

## 组合优于继承与 `Protocol` 鸭子类型

深层继承链（例如 `BaseExporter -> JsonExporter -> GzippedJsonExporter -> EncryptedGzippedJsonExporter`）会导致子类与父类内部实现高度耦合，修改父类一个辅助方法就可能破坏多个远程子类。现代面向对象设计推崇<strong>组合（Composition）+ 小接口协议（`Protocol`）</strong>：将变化点拆成独立协作者注入到主服务类中，在运行时自由拼装。

```python
from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass
from typing import Protocol


class RecordSource(Protocol):
    def fetch(self) -> Iterable[CheckRecord]: ...


class AlertNotifier(Protocol):
    def notify(self, title: str, body: str) -> None: ...


@dataclass(slots=True)
class InspectionRunner:
    """通过组合而非继承拼装数据拉取、统计与告警通知。"""

    source: RecordSource
    notifier: AlertNotifier
    latency_budget_ms: int = 300

    def run(self) -> dict[str, int]:
        counts = {"total": 0, "critical": 0, "slow": 0}
        critical_hosts: list[str] = []

        for rec in self.source.fetch():
            counts["total"] += 1
            if rec.severity is Severity.CRITICAL:
                counts["critical"] += 1
                critical_hosts.append(f"{rec.host}/{rec.service}")
            if rec.latency_ms > self.latency_budget_ms:
                counts["slow"] += 1

        if critical_hosts:
            self.notifier.notify(
                title=f"Inspection Critical ({len(critical_hosts)})",
                body=", ".join(sorted(critical_hosts)),
            )
        return counts
```

由于 `RecordSource` 与 `AlertNotifier` 是结构化协议（`Protocol`），测试代码只需传入一个轻量 `FakeSource` 或 `ListNotifier`（无需继承任何基类），就能完整覆盖告警分支和边界统计。

## `@property` 与描述符的克制使用

`@property` 适合表达**轻量派生只读属性**（如根据 `start`/`end` 计算 `duration_ms`）或在保持字段访问语法的同时加入赋值校验。但必须遵守一条底线：<strong>不要在 `@property` 里隐藏耗时 I/O（网络请求、磁盘读、数据库查询）</strong>，因为调用方看到 `obj.status` 会默认它是 $O(1)$ 内存读取，隐藏 I/O 会导致难以察觉的性能雪崩。

对于需要跨多个类复用的字段约束逻辑（例如非空字符串、正整数范围），可以使用 Python 的<strong>描述符协议（Descriptor，`__set_name__`、`__get__`、`__set__`）</strong>封装一次、多处复用：

```python
class PositiveInt:
    """描述符：保证绑定属性始终为正整数。"""

    def __set_name__(self, owner: type, name: str) -> None:
        self._private_name = f"_{name}"

    def __get__(self, instance: object, owner: type | None = None) -> object:
        if instance is None:
            return self
        return getattr(instance, self._private_name)

    def __set__(self, instance: object, value: int) -> None:
        if not isinstance(value, int) or isinstance(value, bool) or value <= 0:
            raise ValueError(f"{self._private_name[1:]} must be a positive int, got {value!r}")
        setattr(instance, self._private_name, value)


class WorkerConfig:
    concurrency = PositiveInt()
    timeout_sec = PositiveInt()

    def __init__(self, concurrency: int, timeout_sec: int) -> None:
        self.concurrency = concurrency
        self.timeout_sec = timeout_sec
```

注意上述 `isinstance(value, bool)` 检查：在 Python 中 `bool` 是 `int` 的子类（`isinstance(True, int)` 为 `True`），编写严格数值校验时必须显式排除布尔值。

## 相等性、哈希与数据类常见陷阱

1. **在 `frozen=True` 数据类中需要修改字段**：无法直接 `self.x = ...`（会抛 `FrozenInstanceError`），更新规范化字段应在 `__post_init__` 中使用 `object.__setattr__(self, "host", self.host.strip())`，而基于旧实例派生新实例则使用 `dataclasses.replace(record, latency_ms=120)`。
2. **可变对象强行 `unsafe_hash=True` 导致字典丢键**：如果一个类是可变的却强行开启哈希，放入 `set` 或 `dict` 后一旦修改参与哈希的字段，对象在哈希表中的桶位就再也找不到了，出现 `obj in my_set` 返回 `False` 但遍历却能看到它的诡异现象。只有**不可变对象**才应可哈希。
3. <strong>`__eq__` 重写后 `__hash__` 自动变为 `None`</strong>：自定义类只要覆盖了 `__eq__` 而未定义 `__hash__`，Python 会将其标记为不可哈希，避免违反“相等对象必须具有相同哈希值”的契约。
4. **`slots=True` 与多继承冲突**：两个都定义了非空 `__slots__` 的父类无法被同一个子类同时继承（会报 `TypeError: multiple bases have instance lay-out conflict`）。采用组合替代多继承可从根源绕开此问题。
5. **在冻结数据类中包含可变容器字段**：即使外层 `@dataclass(frozen=True)`，如果某个字段类型是 `list[str]`，调用 `hash(record)` 依然会报 `TypeError: unhashable type: 'list'`，且外部仍能 `.append()` 破坏不可变性。冻结记录里的集合字段应使用 `tuple` 或 `frozenset`。
