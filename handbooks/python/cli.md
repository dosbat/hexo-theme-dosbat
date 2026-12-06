## 为脚本提供稳定入口

把下面内容保存为 count_errors.py。程序按行统计独立的 ERROR 字段，输出结果到标准输出，文件错误由 argparse 报告到标准错误并返回非零状态。

~~~python
import argparse
import re
from pathlib import Path

def main():
    parser = argparse.ArgumentParser(description="Count ERROR log records")
    parser.add_argument("logfile", type=Path)
    args = parser.parse_args()
    try:
        with args.logfile.open(encoding="utf-8") as stream:
            total = sum(bool(re.search(r"\bERROR\b", line)) for line in stream)
    except (OSError, UnicodeError) as exc:
        parser.error(str(exc))
    print(total)

if __name__ == "__main__":
    main()
~~~

创建含 INFO start 与 ERROR disk 两行的日志后，执行 `python count_errors.py app.log`，预期输出 1。再用不存在的路径运行，确认错误路径可诊断。正式日志若为 JSON Lines，可解析 level 字段来避免消息正文出现 ERROR 时被误计。
