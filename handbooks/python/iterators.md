## 迭代器协议与惰性求值机制

处理几十万行日志、数百万条导出记录或超大数据库游标时，决定脚本能否稳定跑完的往往不是算法复杂度，而是**峰值内存占用**。Python 的惰性迭代体系建立在两个极简但强大的协议之上：

- **可迭代对象（Iterable）**：实现 `__iter__()` 并返回一个迭代器（如 `list`、`dict`、`str`、文件对象）；
- **迭代器（Iterator）**：同时实现 `__iter__()`（返回 `self`）与 `__next__()`（每次返回下一个元素，耗尽时抛出 `StopIteration`）。

当函数体内包含 `yield` 关键字时，Python 会自动把它编译成**生成器函数**：调用它并不会立刻执行函数体，而是返回一个生成器对象；每次 `next()` 推进到下一个 `yield` 挂起当前栈帧状态并交出单个值，直到函数结束自动抛出 `StopIteration`。

![Python 列表全量加载 vs 生成器流式管道内存对比](/manual-assets/diagrams/python-generator-memory.svg)

如上图所示，用列表串联“读取 → 清洗 → 过滤 → 转换”会在每个阶段都分配一份完整的新列表，内存随输入规模线性膨胀；而用生成器串联成流式管道（拉取驱动，pull-based），数据逐条穿过整条流水线，常驻内存始终保持在 $O(1)$ 常量级。

## 多阶段流式管道与 `yield from` 委派

工程实践中，可以将数据处理拆解为多个职责单一的生成器阶段，通过组合构建清晰、可复用的流式流水线。当某个生成器需要递归展开子目录、合并多个分片文件或把内部子迭代器的产出直接转发给外部时，使用 **`yield from`** 不仅省去一层手工 `for` 循环，还能在 CPython 解释器层减少字节码调度开销并正确转发异常与返回值。

```python
from __future__ import annotations

from collections.abc import Iterable, Iterator
import json
from pathlib import Path
from typing import Any


def iter_files(root: Path, pattern: str = "*.jsonl") -> Iterator[Path]:
    """按确定顺序惰性产出匹配文件。"""
    for path in sorted(root.rglob(pattern)):
        if path.is_file():
            yield path


def iter_raw_lines(paths: Iterable[Path]) -> Iterator[tuple[Path, int, str]]:
    """使用 yield from 扁平化多个文件的行流。"""
    for path in paths:
        with path.open("r", encoding="utf-8") as fh:
            yield from ((path, lineno, line) for lineno, line in enumerate(fh, start=1))


def parse_valid_events(
    lines: Iterable[tuple[Path, int, str]],
    *,
    min_status: int = 500,
) -> Iterator[dict[str, Any]]:
    for path, lineno, raw in lines:
        text = raw.strip()
        if not text:
            continue
        try:
            obj = json.loads(text)
        except json.JSONDecodeError:
            continue
        if isinstance(obj, dict) and int(obj.get("status", 0)) >= min_status:
            obj["_source"] = f"{path.name}:{lineno}"
            yield obj
```

整条流水线只有在末端被真正消费（例如写入输出文件、入库批次或统计计数）时才会启动磁盘读取；如果在第 100 条满足条件后 `break`，剩余数百万行根本不会被读取和解析。

## 标准库 `itertools` 核心工具速查

`itertools` 由 C 语言实现，既节省内存又拥有极高的执行速度。以下是日常数据管道最常用的核心函数：

| 函数 | 功能说明 | 典型工程场景 | 关键注意事项 |
| :--- | :--- | :--- | :--- |
| `itertools.islice(it, n)` | 对任意迭代器按起止步长惰性切片 | 取前 N 条样本、跳过表头 | 不可使用负索引 |
| `itertools.batched(it, n)` | 按固定批大小切分（Python 3.12+） | 批量 SQL `executemany`、批量 HTTP 推送 | 末批长度可能小于 `n` |
| `itertools.chain.from_iterable(its)` | 惰性拼接多个可迭代对象 | 合并多份日志/多个生成器流 | 避免使用 `sum(lists, [])`（$O(N^2)$） |
| `itertools.groupby(it, key=...)` | 按**连续相同键**分组 | 对已排序日志按小时/主机流式汇总 | **输入必须先按同一 key 排序** |
| `itertools.tee(it, n=2)` | 复制迭代器供多路消费 | 同时统计总数与导出明细 | 消费进度相差大时会缓存大量元素 |

```python
from collections.abc import Iterable, Iterator
import itertools
from typing import TypeVar

T = TypeVar("T")


def chunked(iterable: Iterable[T], size: int) -> Iterator[tuple[T, ...]]:
    """兼容 Python 3.11 及以下的通用分批函数；3.12+ 可直接用 itertools.batched。"""
    if size < 1:
        raise ValueError("size must be >= 1")
    if hasattr(itertools, "batched"):
        yield from itertools.batched(iterable, size)
        return
    iterator = iter(iterable)
    while batch := tuple(itertools.islice(iterator, size)):
        yield batch


# 演示：将流式错误日志按每 500 条一批推送到下游写入函数
def flush_errors_in_batches(root: Path, batch_size: int = 500) -> int:
    stream = parse_valid_events(iter_raw_lines(iter_files(root)))
    total_written = 0
    for batch in chunked(stream, batch_size):
        # 例如执行数据库批量写入：repo.insert_many(batch)
        total_written += len(batch)
    return total_written
```

## 用 `tracemalloc` 量化对比峰值内存

性能优化不能凭感觉，标准库 **`tracemalloc`** 可以直接在进程内精确测量列表全量加载与生成器流式处理的峰值堆内存差异：

```python
import tracemalloc


def measure_peak_kb(fn) -> tuple[int, float]:
    tracemalloc.start()
    try:
        result = fn()
        _, peak = tracemalloc.get_traced_memory()
        return result, peak / 1024
    finally:
        tracemalloc.stop()


# 对比：处理 200,000 条记录的过滤求和
n = 200_000
_, list_peak_kb = measure_peak_kb(lambda: sum([x * x for x in range(n) if x % 3 == 0]))
_, gen_peak_kb = measure_peak_kb(lambda: sum(x * x for x in range(n) if x % 3 == 0))
print(f"list_peak={list_peak_kb:.1f} KB, generator_peak={gen_peak_kb:.1f} KB")
```

在 20 万条整数规模下，列表推导式往往消耗数 MB 峰值内存，而生成器表达式仅需不足 1 KB；换成包含字典和字符串的日志记录后，差距会迅速扩大到数百 MB 乃至数 GB。

## 生产常见陷阱与规避策略

1. **单次消费耗尽陷阱（Single-Pass Exhaustion）**：生成器遍历一次后即告耗尽，第二次遍历会悄无声息地得到空结果。如果一个公共函数需要多次遍历入参（例如先计算总数再算百分比），函数签名应显式声明 `Sequence[T]` 而不是 `Iterable[T]`，或在入口处显式物化为 `items = tuple(rows)`。
2. **`itertools.groupby` 未预排序导致分组碎片化**：`groupby` 只合并相邻的相同键，类似 Unix 的 `uniq` 而非 SQL `GROUP BY`。对无序流做全局分组时，要么先外部排序，要么直接用 `collections.defaultdict` / `Counter` 聚合。
3. **生成器提前退出导致资源延迟释放**：如果生成器内部打开了文件或数据库连接，但调用方在循环中 `break` 且生成器引用仍存活，文件句柄不会立刻关闭直到被垃圾回收。对持有外部资源的生成器，应配合 `contextlib.closing(gen)` 使用，或在调用侧把 `with open(...)` 放在生成器外部传入文件对象。
4. **不要把 `list(gen)` 无意写进日志或断言**：例如 `logger.debug("items=%s", list(stream))` 不仅会在调试阶段一次性耗尽整个生成器导致后续业务拿到空流，还会瞬间撑爆内存。
