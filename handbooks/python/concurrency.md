## 并发读取多份日志

在练习目录准备一个 UTF-8 文件 app.log。例子同时读取存在的文件和一个不存在的文件。结果按完成顺序输出，顺序可能变化。

~~~python
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

def count_lines(path: Path) -> int:
    with path.open(encoding="utf-8") as stream:
        return sum(1 for _ in stream)

paths = [Path("app.log"), Path("missing.log")]
with ThreadPoolExecutor(max_workers=4) as pool:
    tasks = {pool.submit(count_lines, path): path for path in paths}
    for task in as_completed(tasks):
        path = tasks[task]
        try:
            print(path, task.result())
        except (OSError, UnicodeError) as exc:
            print(f"{path}: {exc}")
~~~

线程池适用于等待文件或网络的任务。CPU 密集工作可评估进程池，需考虑序列化、启动和跨平台入口。大量输入应分批提交。Future.result 的超时只限制等待，已经运行的函数需要自行处理终止和资源释放。
