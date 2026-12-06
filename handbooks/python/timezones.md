## 分开处理事件时间和显示时间

日志入库时，优先使用带偏移量的时间戳。下例将事件统一到 UTC，再按上海和纽约的时区规则展示。

~~~python
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

def normalize(value: str) -> datetime:
    event = datetime.fromisoformat(value)
    if event.utcoffset() is None:
        raise ValueError("timestamp needs an explicit UTC offset")
    return event.astimezone(timezone.utc)

utc = normalize("2025-07-01T12:30:00+08:00")
assert utc.isoformat() == "2025-07-01T04:30:00+00:00"
print(utc.astimezone(ZoneInfo("Asia/Shanghai")).isoformat())
print(utc.astimezone(ZoneInfo("America/New_York")).isoformat())
~~~

## 部署和排错

示例使用 Python 3.9 及以上。Windows 或精简容器可能缺少 IANA 时区数据库，此时在虚拟环境安装 tzdata。纽约示例应显示 00:30 与 -04:00。去掉输入偏移量时应报错。处理夏令时切换附近的历史日志时，优先让生产端提供明确偏移量；单独给本地时间补时区可能遇到重复或不存在的时刻。
