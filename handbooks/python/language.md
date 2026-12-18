## 核心容器的底层模型与复杂度权衡

Python 编写数据整理脚本时，性能瓶颈往往不来自解释器本身，而来自选错了容器结构——最典型的是把本该用 `set` 做的成员检测写成了 `list` 线性扫描，使 $O(N)$ 任务退化成 $O(N^2)$。理解四种内建容器在 CPython 中的内存模型，是写出清晰高效代码的前提：

- **`list`**：动态指针数组（contiguous array of `PyObject*`），尾部 `append`/`pop` 均摊 $O(1)$，但头部 `insert(0, x)` 或 `pop(0)` 需要整体搬移元素，代价为 $O(n)$。
- **`tuple`**：不可变定长指针数组，内存开销低于 `list`，且当所有元素均可哈希时自身可作为字典键或集合成员，适合表达固定结构的记录（如 `(host, port)`）。
- **`dict`**：基于开放寻址的紧凑哈希表（CPython 3.7+ 保证按插入顺序遍历），查找、写入、删除均摊 $O(1)$。
- **`set`**：仅存键的哈希表，专用于去重、成员判断以及交/并/差/对称差等集合运算。

| 容器 | 有序性（3.7+） | 可变性 | 索引访问 | 成员检测 `x in c` | 头部增删 | 尾部增删 | 典型工程用途 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `list` | 保持插入序 | 可变 | $O(1)$ | $O(n)$ | $O(n)$ | 均摊 $O(1)$ | 有序批处理记录、排序缓冲区 |
| `tuple` | 保持插入序 | 不可变 | $O(1)$ | $O(n)$ | 不支持 | 不支持 | 复合键、函数多返回值、不可变记录 |
| `dict` | 保持插入序 | 可变 | 键查找 $O(1)$ | 键检测 $O(1)$ | 删除均摊 $O(1)$ | 写入均摊 $O(1)$ | 主键索引、映射聚合、配置合并 |
| `set` | 无序 | 可变 | 不支持 | $O(1)$ | 删除均摊 $O(1)$ | 添加均摊 $O(1)$ | 白名单/黑名单去重、差异比对 |
| `collections.deque` | 保持插入序 | 可变 | 索引 $O(n)$ | $O(n)$ | $O(1)$ | $O(1)$ | 滑动窗口、FIFO 队列、日志尾部缓冲 |

需要频繁在两端入队/出队，或者只保留最近 $K$ 条记录时，应优先使用 `collections.deque(maxlen=K)`，避免反复切片 `list` 造成不必要的内存分配。

## 标准库高级容器与字典合并

在数据清洗与统计任务中，`collections` 模块能大幅消除样板代码并降低分支出错率：

- **`Counter`**：专门用于频次统计，支持 `.most_common(k)`、计数器加减以及直接接收迭代器；
- **`defaultdict`**：为缺失键提供工厂默认值，避免大量 `if k not in d: d[k] = []` 样板；注意读取不存在的键会自动插入默认值，因此在只读查询阶段应改用 `.get()` 或转回普通 `dict`；
- **字典合并运算符 `|` 与 `|=`**（PEP 584，Python 3.9+）：比 `{**a, **b}` 更直观，右侧键值覆盖左侧，且不修改原字典（`|=` 原地更新）。

```python
from collections import Counter, defaultdict, deque

events = [
    {"service": "auth", "status": 200, "latency_ms": 18},
    {"service": "order", "status": 502, "latency_ms": 420},
    {"service": "auth", "status": 401, "latency_ms": 12},
    {"service": "order", "status": 502, "latency_ms": 390},
    {"service": "pay", "status": 200, "latency_ms": 85},
]

# 1. Counter 快速统计异常状态码与服务分布
error_by_service = Counter(
    e["service"] for e in events if e["status"] >= 500
)
print(error_by_service.most_common(3))  # [('order', 2)]

# 2. defaultdict 按服务分组延迟数据
latencies: defaultdict[str, list[int]] = defaultdict(list)
for item in events:
    latencies[item["service"]].append(item["latency_ms"])

# 3. deque(maxlen=3) 维护固定长度的最近请求窗口
recent_window: deque[dict[str, object]] = deque(maxlen=3)
for item in events:
    recent_window.append(item)

# 4. 使用 | 合并默认配置与覆盖项（返回新字典，保留原对象不变）
base_cfg = {"timeout": 5.0, "retries": 2, "region": "cn-east"}
override_cfg = {"timeout": 10.0, "region": "cn-north"}
effective_cfg = base_cfg | override_cfg
```

## 推导式、生成器表达式与多维排序

推导式（list/dict/set comprehension）将“过滤 + 映射”收敛为声明式表达，通常比手工 `for` + `append` 更简洁且略快。但当数据规模很大或只需传递给聚合函数（`sum`、`any`、`all`、`max`、`min`）时，应优先使用**生成器表达式** `(expr for x in xs if cond)`，避免一次性在内存中构建中间列表。

在排序方面，Python 的 Timsort 是**稳定排序**（相等键保持原有相对顺序），且 `sorted()` 与 `list.sort()` 的 `key` 函数对每个元素仅调用一次（DSU 模式）。对于大批量字典或元组列表，使用 `operator.itemgetter` 或 `operator.attrgetter` 在 C 层提取键比 `lambda` 更快、更清晰。若需要对不同字段分别升序和降序排列，可利用 Timsort 的稳定性分两轮排序，或对数值字段取负值。

```python
from operator import itemgetter

records = [
    {"host": "web-02", "errors": 12, "p99_ms": 180},
    {"host": "web-01", "errors": 12, "p99_ms": 240},
    {"host": "api-01", "errors": 35, "p99_ms": 95},
    {"host": "web-03", "errors": 0, "p99_ms": 45},
]

# 使用生成器表达式做短路检测，命中即停，不构造完整列表
has_critical_latency = any(r["p99_ms"] > 200 for r in records)

# itemgetter 提取单键或多键，C 层实现效率高于 lambda
by_host = sorted(records, key=itemgetter("host"))

# 多字段混合升降序：先按 errors 降序，再按 p99_ms 降序，最后按 host 升序
# 利用 Timsort 稳定性：先排次要键，再排主要键
ordered = sorted(records, key=itemgetter("host"))
ordered.sort(key=lambda r: (r["errors"], r["p99_ms"]), reverse=True)

# 字典推导式建立按 host 索引的 O(1) 查找表
index_by_host = {r["host"]: r for r in records}
```

## 结构化模式匹配（match / case）

Python 3.10 引入的结构化模式匹配（PEP 634）并非简单的 C 风格 `switch`，它能够同时校验数据结构、提取嵌套字段并附带守卫条件（guard `if`）。在处理异构事件消息、API 载荷或 AST 节点时，`match / case` 比层层嵌套的 `isinstance` 与字典键检查更具可读性。

```python
def normalize_alert(payload: dict[str, object]) -> str:
    match payload:
        case {"type": "disk", "host": str(host), "usage": float(u) | int(u)} if u >= 90:
            return f"CRITICAL disk on {host}: {u}%"
        case {"type": "disk", "host": str(host), "usage": float(u) | int(u)}:
            return f"OK disk on {host}: {u}%"
        case {"type": "http", "status": 500 | 502 | 503 | 504 as code, "path": str(path)}:
            return f"UPSTREAM_ERROR {code} at {path}"
        case {"type": str(kind), **rest}:
            return f"UNKNOWN_EVENT kind={kind} keys={sorted(rest)}"
        case _:
            return "MALFORMED_PAYLOAD"
```

注意模式匹配中的常见陷阱：**裸名称是捕获变量而非值比较**。例如 `case HTTP_OK:` 会把任意值绑定到局部变量 `HTTP_OK`，而不会与常量比较；若要匹配常量，必须使用带点号的属性形式（如 `case Status.OK:`）。

## 高频工程陷阱与排错要点

### 1. 可变默认参数陷阱

函数默认值在**函数定义时（`def` 执行瞬间）仅求值一次**，而非每次调用重新创建。将 `[]`、`{}` 或 `set()` 用作默认参数，会导致所有未显式传参的调用共享同一个底层对象，引发隐蔽的跨请求串数据故障。

```python
# 错误示例：多次调用共享同一个 list 实例
def append_tag_bad(tag: str, tags: list[str] = []) -> list[str]:
    tags.append(tag)
    return tags

# 正确写法：以 None 作为哨兵值，在函数体内按需创建新容器
def append_tag(tag: str, tags: list[str] | None = None) -> list[str]:
    result = list(tags) if tags is not None else []
    result.append(tag)
    return result
```

### 2. 浅拷贝与深拷贝的引用共享

`list.copy()`、切片 `xs[:]`、`dict.copy()` 以及 `copy.copy()` 都只复制最外层容器，嵌套的子列表或子字典仍然指向同一块内存。修改副本的嵌套字段会意外篡改原始配置或缓存模板。需要彻底隔离嵌套可变结构时，应使用 `copy.deepcopy()`，或在设计阶段改用不可变类型（`tuple`、`frozenset`、`@dataclass(frozen=True)`）。

### 3. 遍历过程中原地修改容器

在 `for item in items:` 循环中直接调用 `items.remove(item)` 会导致索引错位漏删元素；在遍历 `dict` 或 `set` 时增删键更会直接抛出 `RuntimeError: dictionary changed size during iteration`。安全做法是构造新列表（列表推导式）或遍历键快照 `for k in list(d):`。

### 4. `is` 与 `==` 混淆

`is` 比较对象身份（内存地址），`==` 比较值相等。由于 CPython 对小整数（`-5` 到 `256`）和部分短字符串做了驻留优化，`a is 100` 看似成立但 `a is 1000` 就会翻车。工程上除 `x is None`、`x is not None` 以及单例哨兵对象外，一律使用 `==` 做值比较。

### 5. 列表乘法的嵌套引用复制

`matrix = [[0] * 3] * 3` 实际创建的是 3 个指向同一内层列表的引用，修改 `matrix[0][0] = 1` 会让所有行的第 0 列同时变成 `1`。初始化二维结构必须写成 `[[0] * 3 for _ in range(3)]`。
