## Naive 与 Aware `datetime` 的本质边界

跨地域部署、日志聚合与定时任务中，时间处理 Bug 往往潜伏数月，直到夏令时切换（DST）或跨机房迁移时才集中爆发。Python 标准库 `datetime` 将时间对象明确分为两类：

- **Naive（朴素时间）**：`dt.tzinfo is None`，只记录“墙上挂钟显示的数字”（例如 `2026-12-18 09:00:00`），完全不知道它属于北京、伦敦还是 UTC。比较或相减两个不同隐含时区的 naive 时间会产生完全错误的结果。
- **Aware（感知时区时间）**：携带确定的 `tzinfo` 偏移信息，唯一指向物理世界中的一个绝对瞬间（Epoch instant），可以安全地跨时区比较、排序与转换。

Python 严格禁止直接比较一个 naive 和一个 aware 的 `datetime`，会立刻抛出 `TypeError: can't compare offset-naive and offset-aware datetimes`。工程上应立下一条铁律：**进程内部、数据库存储、API 传输与日志落盘一律使用 Aware UTC 时间；仅在面向人类展示的最外层边缘转换为本地时区**。

| API 写法 | 状态 | 返回类型 | 工程建议 |
| :--- | :--- | :--- | :--- |
| `datetime.now(timezone.utc)` | **推荐** | Aware UTC | 获取当前绝对时间（Python 3.11+ 也可用 `datetime.UTC` 别名） |
| `datetime.utcnow()` | **已弃用（3.12 告警）** | Naive（无 tzinfo） | 严禁使用！虽然数字是 UTC 却丢失了时区标记 |
| `datetime.now()` | 谨慎使用 | Naive 本地时间 | 易受容器默认 `TZ=UTC` 与开发机 `Asia/Shanghai` 差异影响 |
| `datetime.now(ZoneInfo("Asia/Shanghai"))` | 推荐（展示层） | Aware 本地时间 | 明确指定 IANA 时区名，不依赖宿主机全局环境变量 |

## 使用 `zoneinfo` 进行标准 IANA 时区转换

Python 3.9 引入标准库 **`zoneinfo.ZoneInfo`**，直接基于 IANA 时区数据库（如 `"Asia/Shanghai"`、`"America/New_York"`、`"Europe/London"`）工作，彻底取代了容易误用的第三方旧库 `pytz`（不再需要容易遗忘的 `localize()` 与 `normalize()` 调用）。

> **Windows 与精简容器的关键依赖**：Linux/macOS 系统通常自带 `/usr/share/zoneinfo` 数据库，但 **Windows 和极简容器镜像（如 `distroless` / 未装 `tzdata` 的 Debian slim）并不自带 IANA 时区数据**。如果在这些环境中直接调用 `ZoneInfo("Asia/Shanghai")`，会抛出 `ZoneInfoNotFoundError`。跨平台项目必须在 `pyproject.toml` 依赖中声明 **`tzdata`**（或使用环境标记 `tzdata; sys_platform == 'win32'`，容器镜像里则安装系统包 `tzdata` 或直接带上 Python `tzdata` 包）。

```python
from __future__ import annotations

from datetime import datetime, timezone
from zoneinfo import ZoneInfo

SHANGHAI_TZ = ZoneInfo("Asia/Shanghai")
NEW_YORK_TZ = ZoneInfo("America/New_York")


def parse_log_timestamp_to_utc(raw: str) -> datetime:
    """解析 ISO-8601 或带 Z/+08:00 偏移的日志时间，并统一归一化为 Aware UTC。"""
    # Python 3.11+ 的 fromisoformat 原生支持末尾 'Z' 和更完整的 ISO-8601 变体
    dt = datetime.fromisoformat(raw.strip())
    if dt.tzinfo is None:
        raise ValueError(f"Timestamp missing timezone offset: {raw!r}")
    return dt.astimezone(timezone.utc)


def format_for_display(utc_dt: datetime, tz_name: str = "Asia/Shanghai") -> str:
    if utc_dt.tzinfo is None:
        raise ValueError("Expected timezone-aware datetime")
    local_dt = utc_dt.astimezone(ZoneInfo(tz_name))
    return local_dt.isoformat(timespec="seconds")


# 示例：把来自不同机房偏移量的日志时间归一化到 UTC 排序与汇总
samples = [
    "2026-12-18T09:05:12+08:00",
    "2026-12-18T01:05:10Z",
    "2026-12-17T20:05:15-05:00",
]
utc_events = sorted(parse_log_timestamp_to_utc(ts) for ts in samples)
for ev in utc_events:
    print(f"UTC={ev.isoformat()}  CN={format_for_display(ev, 'Asia/Shanghai')}")
```

对于 Nginx/Apache 传统日志（如 `18/Dec/2026:01:02:03 +0800`），可用 `datetime.strptime(s, "%d/%b/%Y:%H:%M:%S %z").astimezone(timezone.utc)` 解析；注意 `%b` 英文月份缩写在非英文 `LC_TIME` 环境下可能受 locale 影响，生产解析高频日志时更推荐固定映射表或纯数字 ISO-8601 格式。

## 夏令时（DST）陷阱：歧义时间（`fold`）与不存在时间（Gap）

尽管中国大陆（`Asia/Shanghai`）目前不实行夏令时，但只要你的服务面向欧美用户、调度跨国定时任务或处理 `America/New_York` / `Europe/London` 日志，就会直面两类经典的夏令时奇异点：

1. **秋季回拨——歧义时间（Ambiguous Time）**：时钟从 02:00 拨回 01:00，于是 `01:30` 在同一天出现两次。Python 用 PEP 495 的 **`fold`** 属性区分：`fold=0` 表示第一次出现（回拨前，夏令时），`fold=1` 表示第二次出现（回拨后，标准时间）。
2. **春季跳进——不存在时间（Non-existent / Gap Time）**：时钟从 01:59:59 直接跳到 03:00:00，`02:30` 在本地墙钟上根本不存在。

```python
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

ny = ZoneInfo("America/New_York")

# 2026-11-01 美国纽约结束夏令时，01:30 出现两次
first_0130 = datetime(2026, 11, 1, 1, 30, tzinfo=ny, fold=0)
second_0130 = datetime(2026, 11, 1, 1, 30, tzinfo=ny, fold=1)

print("fold=0 UTC:", first_0130.astimezone(timezone.utc).isoformat())   # 05:30+00:00 (EDT -04:00)
print("fold=1 UTC:", second_0130.astimezone(timezone.utc).isoformat())  # 06:30+00:00 (EST -05:00)

# 重要细节：在本地时区直接加 timedelta 是“墙钟算术”，跨 DST 边界可能并非真实经过的绝对秒数；
# 若要计算严格物理间隔（如“恰好 3 小时后”），必须先转 UTC 再做加减！
real_plus_3h = (first_0130.astimezone(timezone.utc) + timedelta(hours=3)).astimezone(ny)
```

上面提到的物理时间算术应始终按如下范式编写：

```python
from datetime import datetime, timedelta, timezone


def add_elapsed_seconds(dt: datetime, seconds: int) -> datetime:
    """在 UTC 坐标系执行绝对时间加减，再还原到原时区，避免跨 DST 偏差 1 小时。"""
    if dt.tzinfo is None:
        raise ValueError("dt must be timezone-aware")
    utc_result = dt.astimezone(timezone.utc) + timedelta(seconds=seconds)
    return utc_result.astimezone(dt.tzinfo)
```

## 工程最佳实践与排错要点

1. **计量耗时用单调时钟，绝不用 `datetime.now()`**：计算接口耗时或超时判断必须使用 `time.perf_counter()` 或 `time.monotonic()`。系统时间受 NTP 校时或人工调整影响可能向前或向后跳变，用 `datetime.now()` 相减甚至会算出负数耗时。
2. **数据库与 JSON 字段命名显式带时区语义**：例如字段命名为 `created_at_utc` 并始终写入带 `Z` 或 `+00:00` 的 ISO-8601 字符串（如 `2026-12-18T01:05:10+00:00`），使字符串字典序与时间先后序严格一致，天然支持 SQL 范围索引查询。
3. **未来预约时间不要提前转成固定 UTC 存死**：如果用户预约的是“纽约时间 2027-06-01 09:00 开会”，应保存本地时间字符串 + IANA 时区名 `"America/New_York"`，因为各国政府可能修改未来夏令时政策；而已经发生的**历史日志与审计事件**则应固化为 UTC 时间戳。
4. **快速排查运行环境时区库是否完整**：

```bash
python3 -c "from zoneinfo import ZoneInfo, available_timezones; print(len(available_timezones()), ZoneInfo('Asia/Shanghai'))"
```
