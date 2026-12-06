## 启动同一个 Python 解释器

参数按列表传递，默认直接运行程序。即使参数里有空格，也仍然是一个参数。

~~~python
import os
import subprocess
import sys

def probe(label: str) -> str:
    result = subprocess.run(
        [sys.executable, "-c", "import sys; print(sys.argv[1])", label],
        capture_output=True,
        text=True,
        encoding="utf-8",
        env={**os.environ, "PYTHONIOENCODING": "utf-8"},
        timeout=5,
        check=True,
    )
    return result.stdout.strip()

assert probe("daily report") == "daily report"
print(probe("巡检成功"))
~~~

## 如何诊断

执行外部命令时，FileNotFoundError 通常说明程序不存在或 PATH 不同；TimeoutExpired 表示超过等待期限；CalledProcessError 可读取 returncode 和 stderr。确认子程序的输出编码后再选择 encoding。日志可能很长时，将 stdout 重定向到文件，避免 capture_output 将输出集中保存在内存中。
