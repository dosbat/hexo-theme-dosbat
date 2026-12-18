## 用 pathlib 统一跨平台路径操作

历史代码普遍混用 `os.path.join`、`os.path.dirname` 与字符串拼接，不仅冗长，而且在 Windows 反斜杠与 POSIX 斜杠之间极易出错。现代 Python（3.6+）应全面使用标准库 **`pathlib.Path`**，它将路径封装为不可变对象，提供 `/` 运算符拼接、属性拆解（`.stem`、`.suffix`、`.parent`）以及便捷的目录遍历与文件读写能力。

```python
from pathlib import Path

base_dir = Path("/var/log/app")
report_path = base_dir / "2026" / "summary.json"

print(report_path.name)     # summary.json
print(report_path.stem)     # summary
print(report_path.suffix)   # .json
print(report_path.parent)   # /var/log/app/2026

# 递归创建目录（已存在时不报错）
report_path.parent.mkdir(parents=True, exist_ok=True)

# 仅遍历常规 .log 文件
log_files = sorted(p for p in base_dir.rglob("*.log") if p.is_file())
```

## 显式编码规范与 Windows BOM 兼容

在 Python 中调用 `open()` 而不传 `encoding` 是跨平台部署的头号定时炸弹：Linux/macOS 默认多为 UTF-8，而中文 Windows 默认仍是 `cp936`（GBK），同一段代码在开发机正常、上线 Windows 或不同 `LANG` 环境变量的容器就会抛出 `UnicodeDecodeError`。Python 3.15 起已规划推进 UTF-8 默认模式，但在任何工程代码中都必须**显式传入 `encoding="utf-8"`**。

| 场景 | 推荐 `encoding` 参数 | 关键注意事项 |
| :--- | :--- | :--- |
| 常规读写 JSON / 日志 / 文本 | `encoding="utf-8"` | 永远显式声明，不依赖操作系统区域设置 |
| 读取 Excel 或 Windows 导出的带 BOM UTF-8 | `encoding="utf-8-sig"` | 读取时自动剥离首字符 `\ufeff`，避免首列键名变成 `"\ufeffid"` |
| 生成供 Windows Excel 直接双击打开的 CSV | `encoding="utf-8-sig"` | 写入 BOM 防止 Excel 误判为 ANSI 导致中文乱码 |
| 读取历史混合脏日志（不可中断） | `encoding="utf-8", errors="replace"` | 用 `\ufffd` 替换非法字节，同时统计替换次数告警 |

读写 CSV 文件时还有一条极易遗漏的硬性规定：使用标准库 `csv.reader` / `csv.writer` / `csv.DictWriter` 时，打开文件**必须传 `newline=""`**。原因在于 `csv` 模块内部自行处理 `\r\n` 换行符及字段内嵌换行；若省略 `newline=""`，在 Windows 上会触发双重换行转换，导致每两行之间多出一行空行。

```python
import csv
from pathlib import Path


def read_inventory_csv(csv_path: Path) -> list[dict[str, str]]:
    with csv_path.open("r", encoding="utf-8-sig", newline="") as fh:
        reader = csv.DictReader(fh)
        return [
            {k.strip(): (v.strip() if v is not None else "") for k, v in row.items() if k}
            for row in reader
        ]


def write_report_csv(csv_path: Path, rows: list[dict[str, object]], fieldnames: list[str]) -> None:
    with csv_path.open("w", encoding="utf-8-sig", newline="") as fh:
        writer = csv.DictWriter(fh, fieldnames=fieldnames, extrasaction="ignore")
        writer.writeheader()
        writer.writerows(rows)
```

## 流式 JSONL 与大文件内存控制

标准 JSON 数组（`[{...}, {...}]`）要求解析器读取完整结构后才能返回对象，当单个导出文件达到数百 MB 乃至数 GB 时，直接 `json.load()` 往往会消耗原始文件体积 5–10 倍的堆内存，迅速触发 OOM Killer。在日志、审计清单与离线数仓交换场景中，业界普遍采用 **JSON Lines（`.jsonl` / `.ndjson`）**——每行是一条独立合法的 JSON 对象，天然支持逐行流式解析与追加写入。

![Python 列表全量加载 vs 生成器流式管道内存对比](/manual-assets/diagrams/python-generator-memory.svg)

如上图所示，全量加载模式需要把整份数据集与中间转换结果同时常驻内存，内存曲线随文件规模线性攀升；而基于文件迭代器与生成器的流式管道每次仅在内存中保留单条记录，可将常驻内存稳定在常量级别。

```python
import json
from collections.abc import Iterator
from pathlib import Path
from typing import Any


def iter_jsonl(path: Path) -> Iterator[tuple[int, dict[str, Any]]]:
    """逐行流式解析 JSONL，附带行号便于精确定位坏数据。"""
    with path.open("r", encoding="utf-8") as fh:
        for lineno, raw_line in enumerate(fh, start=1):
            line = raw_line.strip()
            if not line:
                continue
            try:
                record = json.loads(line)
            except json.JSONDecodeError as exc:
                raise ValueError(f"{path}:{lineno}: invalid JSON: {exc.msg}") from exc
            if not isinstance(record, dict):
                raise ValueError(f"{path}:{lineno}: expected JSON object")
            yield lineno, record
```

## 原子写入与临时目录管理

直接 `path.write_text(...)` 或 `open(target, "w")` 写入关键配置文件、状态快照或清单文件非常危险：一旦进程在写到一半时崩溃、断电或磁盘满，目标文件就会变成截断的半成品，其他并发读取进程也可能读到残缺 JSON。

工业级落盘必须采用**同目录临时文件 + `fsync` + `os.replace()` 原子替换**模式：

1. 在**与目标文件相同的目录**创建临时文件（确保两者位于同一文件系统/挂载点，避免跨分区 `EXDEV` 失败）；
2. 写入完整内容并调用 `flush()` + `os.fsync(fd)` 刷盘；
3. 关闭文件后调用 `os.replace(tmp_path, target_path)`——在 POSIX 和 Windows 上均能原子覆盖已存在的目标文件；
4. 若中途抛异常，在 `except` 分支清理残留临时文件，绝不污染目标。

```python
import json
import os
import tempfile
from pathlib import Path
from typing import Any


def atomic_write_json(target: Path, payload: Any) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp_path: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w",
            encoding="utf-8",
            dir=target.parent,
            prefix=f".{target.name}.",
            suffix=".tmp",
            delete=False,
        ) as tmp:
            tmp_path = Path(tmp.name)
            json.dump(payload, tmp, ensure_ascii=False, indent=2, sort_keys=True)
            tmp.write("\n")
            tmp.flush()
            os.fsync(tmp.fileno())
        os.replace(tmp_path, target)
    except Exception:
        if tmp_path is not None and tmp_path.exists():
            tmp_path.unlink(missing_ok=True)
        raise
```

对于需要批量生成中间产物的任务（如解压归档、图片转码），推荐使用 `with tempfile.TemporaryDirectory() as tmp_dir:`，退出上下文时自动递归清理目录；跨文件系统搬运大文件则使用 `shutil.move()` 或 `shutil.copy2()`（保留修改时间等元数据）。

## 路径穿越校验与安全边界

当文件路径包含来自用户请求、压缩包条目或外部配置的字符串（如 `../../etc/passwd` 或符号链接指向根目录）时，直接拼接会引发**路径穿越漏洞（Path Traversal）**。正确的防御做法是将根目录与目标路径都通过 `.resolve()` 规范化为真实绝对路径，再用 `Path.is_relative_to()`（Python 3.9+）严格断言归属关系：

```python
from pathlib import Path


def safe_resolve_under(root_dir: Path, untrusted_rel_path: str) -> Path:
    root = root_dir.resolve()
    candidate = (root / untrusted_rel_path).resolve()
    if not candidate.is_relative_to(root):
        raise ValueError(f"Path traversal detected: {untrusted_rel_path!r}")
    return candidate
```

## 常见故障排查与校验命令

- **JSON 序列化中文被转义成 `\u4e2d\u6587`**：`json.dumps` / `json.dump` 默认 `ensure_ascii=True`，人类可读的输出需显式传 `ensure_ascii=False`。
- **浮点数精度与不可序列化对象**：`json` 默认不支持 `Decimal`、`datetime`、`Path`、`set`，强行序列化会报 `TypeError: Object of type ... is not JSON serializable`。金额与财务数据应以字符串或整数分存储，或传入自定义 `default` 序列化函数。
- **Windows 上 `os.replace` 报 `PermissionError`**：常见原因是另一个句柄尚未关闭临时文件（Windows 禁止替换被打开的文件），务必在 `with` 块结束关闭句柄后再执行 `os.replace`。
- **快速验证生成文件是否为合法 JSON 与 UTF-8**：

```bash
# 使用标准库 json.tool 校验 JSON 语法并格式化检查
python3 -m json.tool summary.json > /dev/null && echo "valid json"

# 检测文件是否含 UTF-8 BOM (EF BB BF)
python3 -c "from pathlib import Path; b=Path('data.csv').read_bytes()[:3]; print(b == b'\xef\xbb\xbf', b)"
```
