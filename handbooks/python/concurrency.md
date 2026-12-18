## CPython GIL 机制与三大并发模型选型

在标准 CPython 解释器中，**GIL（Global Interpreter Lock，全局解释器锁）** 保证同一时刻只有一个线程在执行 Python 字节码，用来保护对象引用计数与内部数据结构免受竞态破坏（Python 3.13 起提供了实验性的 `--disable-gil` 自由线程构建，但在主流生产版本中仍需按存在 GIL 设计架构）。

然而，“有 GIL 所以 Python 多线程没用”是流传最广的误区。绝大多数磁盘读写、网络 Socket、数据库查询、子进程等待以及 `zlib`/`hashlib`/`numpy` 等 C 扩展密集计算都会在底层**主动释放 GIL**。因此并发选型的核心在于准确判断瓶颈类型：

![Python 并发模型选型：asyncio、多线程与多进程](/manual-assets/diagrams/python-concurrency-model.svg)

对照上图，在工程中可以按任务画像快速决策：

| 并发模型 | 核心优势 | 核心短板 | 典型适用场景 |
| :--- | :--- | :--- | :--- |
| **`ThreadPoolExecutor`**（多线程） | 编程直观、兼容所有同步库（`requests`/`sqlite3`/磁盘读写） | 受限于线程栈内存与上下文切换，并发数通常控制在几十到百级；不加速纯 Python CPU 运算 | 批量文件哈希/读取、同步 HTTP 巡检、中小并发混合 I/O |
| **`asyncio`**（单线程协程） | 极低内存开销，轻松支撑数千至数万并发连接，显式 `await` 切换点减少锁竞争 | 需配套异步生态（`httpx`/`asyncpg`/`aiofiles`）；任何同步阻塞调用都会卡死整个事件循环 | 高并发网络代理、海量 HTTP/WebSocket 抓取、异步微服务网关 |
| **`ProcessPoolExecutor`**（多进程） | 每个进程独立解释器与独立 GIL，真正跑满多核 CPU | 进程启动慢、内存不共享、入参/返回值需 `pickle` 序列化传递 | 图像/音视频处理、大文本正则/解析、加密计算、数值模拟 |

## `ThreadPoolExecutor`：有界并发与逐项失败隔离

在批处理巡检或文件并发读取场景中，最常见也最致命的错误有两个：一是无界提交海量任务导致内存和文件句柄（`EMFILE`）耗尽；二是在收集结果时未隔离单个任务的异常，导致第 3 个文件报错直接打断其余 97 个正常文件的统计结果。

利用 `concurrent.futures.ThreadPoolExecutor` 固定工作线程数，配合 **`as_completed()`** 逐个捕获单项异常并封装为结构化结果对象，可以实现“单项失败有记录、整体任务不中断”的稳健批处理模型：

```python
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass
from pathlib import Path
import hashlib


@dataclass(frozen=True, slots=True)
class FileHashOutcome:
    path: Path
    ok: bool
    sha256: str | None = None
    size: int = 0
    error: str | None = None


def _hash_one_file(path: Path) -> FileHashOutcome:
    h = hashlib.sha256()
    size = 0
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            h.update(chunk)
            size += len(chunk)
    return FileHashOutcome(path=path, ok=True, sha256=h.hexdigest(), size=size)


def hash_files_concurrently(
    paths: list[Path],
    *,
    max_workers: int = 8,
) -> list[FileHashOutcome]:
    outcomes: list[FileHashOutcome] = []
    with ThreadPoolExecutor(max_workers=max_workers) as pool:
        future_to_path = {pool.submit(_hash_one_file, p): p for p in paths}
        for future in as_completed(future_to_path):
            path = future_to_path[future]
            try:
                outcomes.append(future.result())
            except Exception as exc:
                # 逐项隔离异常，确保其余任务结果完整产出
                outcomes.append(
                    FileHashOutcome(path=path, ok=False, error=f"{type(exc).__name__}: {exc}")
                )
    # as_completed 按完成顺序返回，最终按路径排序以保证输出确定性
    return sorted(outcomes, key=lambda o: str(o.path))
```

若待处理列表高达百万级，不要一次性把全部 `submit` 塞进 `future_to_path` 字典，而应维护一个固定大小的“在途窗口”（例如最多保持 `max_workers * 4` 个活跃 `Future`），每完成一个再补提交下一个，避免 Future 对象撑爆内存。

## `ProcessPoolExecutor`：多核计算的关键规则

使用多进程并行处理 CPU 密集任务时，必须牢记三条跨平台硬性规则：

1. **必须用 `if __name__ == "__main__":` 保护入口**：Windows 和 macOS 默认采用 `spawn` 启动方式，子进程会重新导入主模块；缺少该守卫会引发无限递归派生进程炸毁宿主机。
2. **任务函数与参数必须位于模块顶层且可被 `pickle` 序列化**：不能提交 `lambda`、嵌套局部函数或打开的文件句柄/数据库连接。
3. **细粒度任务必须设置合理的 `chunksize`**：调用 `pool.map(fn, items, chunksize=64)` 可以把多个小任务打包一次 IPC 传输，否则进程间序列化和管道通信的开销会彻底抵消多核收益。

```python
from concurrent.futures import ProcessPoolExecutor
import os


def count_primes_in_range(bounds: tuple[int, int]) -> int:
    start, end = bounds
    total = 0
    for n in range(max(2, start), end):
        if all(n % d != 0 for d in range(2, int(n**0.5) + 1)):
            total += 1
    return total


if __name__ == "__main__":
    ranges = [(i, i + 25_000) for i in range(0, 200_000, 25_000)]
    workers = os.cpu_count() or 4
    with ProcessPoolExecutor(max_workers=workers) as pool:
        counts = list(pool.map(count_primes_in_range, ranges, chunksize=2))
    print(f"workers={workers}, total_primes={sum(counts)}")
```

## `asyncio`：有界信号量、结构化并发与防阻塞

面对高并发网络 I/O，`asyncio` 能以极少内存承载上千并发请求，但同样需要用 **`asyncio.Semaphore`** 限制最大并发度（保护下游 API 和本地端口/文件描述符）。Python 3.11 引入的 **`asyncio.TaskGroup`** 实现了结构化并发（Structured Concurrency）：块内派生的所有子任务在退出 `async with` 时保证全部结束；若任一子任务抛出未捕获异常，其余任务会自动被取消，避免产生孤儿任务。

若需要在协程内隔离单项失败而不取消整组任务，可在每个协程内部捕获业务异常并写入结果列表；若必须调用老旧的同步阻塞函数（如磁盘读写、CPU 压缩、同步 SDK），务必通过 **`await asyncio.to_thread(sync_fn, ...)`** 卸载到后台线程池，严禁在事件循环里直接调用 `time.sleep()` 或 `requests.get()`。

```python
from __future__ import annotations

import asyncio
from dataclasses import dataclass
import httpx


@dataclass(frozen=True, slots=True)
class ProbeResult:
    url: str
    status: int | None
    error: str | None = None


async def probe_all(urls: list[str], *, concurrency: int = 20) -> list[ProbeResult]:
    sem = asyncio.Semaphore(concurrency)
    results: list[ProbeResult] = []

    async with httpx.AsyncClient(timeout=httpx.Timeout(3.0, read=5.0)) as client:

        async def _probe_one(url: str) -> None:
            async with sem:
                try:
                    resp = await client.get(url)
                    results.append(ProbeResult(url=url, status=resp.status_code))
                except httpx.HTTPError as exc:
                    results.append(ProbeResult(url=url, status=None, error=str(exc)))

        async with asyncio.TaskGroup() as tg:
            for url in urls:
                tg.create_task(_probe_one(url))

    return sorted(results, key=lambda r: r.url)
```

## 优雅取消与排查死锁要点

- **切勿吞掉 `asyncio.CancelledError`**：在 Python 3.8+ 中 `CancelledError` 继承自 `BaseException`（不再是 `Exception`），但若写了裸 `except:` 或显式捕获 `CancelledError` 做清理，完成后**必须重新 `raise`**，否则任务将无法响应超时取消（`asyncio.timeout()`）与优雅停机。
- **排查事件循环卡顿**：开发与压测阶段可开启 `PYTHONASYNCIODEBUG=1` 或 `asyncio.run(main(), debug=True)`，当任何回调或协程独占事件循环超过 100ms 时会自动打印精确警告堆栈。
- **避免 `fork` 与多线程混用**：在 Linux 上，若父进程已经创建了多线程（如日志线程、监控 SDK 线程），再以默认 `fork` 启动多进程极易发生子进程死锁。Python 3.12 已开始弃用多线程环境下的 `fork`，建议显式传入 `mp_context=multiprocessing.get_context("spawn")` 或 `forkserver`。
