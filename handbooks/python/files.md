## 从 CSV 生成 JSON 摘要

先创建 checks.csv。首行为 service,status，下一行写 web,200，再添加 db,503。打开 CSV 时使用 newline=""，让 csv 模块处理记录换行。

~~~python
import csv
import json
from pathlib import Path

with Path("checks.csv").open(encoding="utf-8", newline="") as stream:
    rows = csv.DictReader(stream)
    if not {"service", "status"} <= set(rows.fieldnames or []):
        raise ValueError("CSV requires service and status")
    failures = [row["service"] for row in rows if int(row["status"]) >= 500]

print(json.dumps({"failed": failures}, ensure_ascii=False))
~~~

示例输出包含 db。遇到 UnicodeDecodeError，先确认文件编码，带 UTF-8 BOM 的输入可使用 utf-8-sig。处理大文件时逐行读写或累加统计，避免一次读入全部内容。
