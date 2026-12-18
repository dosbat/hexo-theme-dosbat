## 交互式断点调试：`breakpoint()` 与 `pdb` 高效工作流

临时插入十几行 `print()` 再逐个删掉，往往效率低下且容易遗漏调试输出到代码仓库。自 Python 3.7 起，内置函数 **`breakpoint()`**（PEP 553）成为标准调试入口：默认调用标准库 `pdb.set_trace()`，并且完全受环境变量 **`PYTHONBREAKPOINT`** 控制：

- 生产环境或 CI 中设置 `PYTHONBREAKPOINT=0`，即可让代码中任何误留的 `breakpoint()` 变成无害空操作，防止线上服务卡死在等待交互输入；
- 本地开发时可切换为更强交互体验的调试器，例如 `PYTHONBREAKPOINT=ipdb.set_trace` 或 `PYTHONBREAKPOINT=pudb.set_trace`；
- 结合条件判断使用（例如 `if row_id == 4821: breakpoint()`），可以直接停在触发坏数据的那一轮循环，无需手工单步跳过前几千条正常记录。

下表总结了在终端使用 `pdb` 时覆盖 95% 排障场景的核心命令：

| 命令 | 全称 / 用法 | 核心作用 |
| :--- | :--- | :--- |
| `n` | `next` | 执行当前行，遇到函数调用直接跨过（Step Over） |
| `s` | `step` | 单步步入当前行调用的函数内部（Step Into） |
| `r` | `return` | 持续执行直到当前函数即将返回（Step Out） |
| `c` | `continue` | 继续运行直到下一个断点或程序结束 |
| `l` / `ll` | `list` / `longlist` | 查看当前行附近源码 / 查看整个当前函数源码 |
| `p expr` / `pp expr` | `print` / `pretty-print` | 求值并打印表达式；`pp` 适合嵌套大字典/列表 |
| `w` | `where` | 打印完整调用栈（最底部 `>` 是当前栈帧） |
| `u` / `d` | `up` / `down` | 在调用栈中向上（调用方）或向下（被调方）切换栈帧 |
| `b file:line` | `break` | 动态添加断点；不带参数列出所有断点编号 |
| `condition num expr` | 条件断点 | 仅当 `expr` 为真时才在编号 `num` 处中断 |
| `interact` | 交互解释器 | 在当前帧命名空间启动完整 Python REPL 做多行实验 |

## 事后解剖调试（Post-Mortem）：直接定格异常现场

批处理脚本跑了三分钟在第 84,210 行突然抛出 `KeyError` 或 `ValueError`，此时完全不需要猜行号加断点重跑一遍。利用 `pdb` 的**事后解剖模式（Post-Mortem）**，可以在未捕获异常发生的瞬间自动冻结完整调用栈和所有局部变量：

```bash
# 方式一：命令行启动，正常运行直到未捕获异常发生才进入 pdb 现场
python3 -m pdb -c continue scripts/batch_import.py data/export.csv

# 方式二：运行 pytest 时遇到首个失败立即落入 pdb 检查变量
pytest -x --pdb tests/test_analyzer.py
```

在自定义调试脚本中，也可以通过 `pdb.post_mortem()` 在异常捕获块里拉起现场检查（仅限交互式本地排障，勿用于无人值守后台服务）：

```python
import pdb
import sys


def run_with_post_mortem(fn, *args, **kwargs):
    try:
        return fn(*args, **kwargs)
    except Exception:
        _, _, tb = sys.exc_info()
        pdb.post_mortem(tb)
        raise
```

## 定位假死、死锁与崩溃：`faulthandler`

当线上或测试进程既不报错也不退出（常见于线程死锁、无超时网络 I/O 挂起或 C 扩展阻塞），传统日志往往一片寂静。标准库 **`faulthandler`** 可以在不附加外部调试器的情况下，直接把**所有线程的当前 Python 调用栈**导出到 `stderr` 或指定日志文件：

```python
import faulthandler
import signal
import sys

# 1. 捕获段错误/总线错误（如 C 扩展内存越界）时打印 Python 栈
faulthandler.enable(file=sys.stderr, all_threads=True)

# 2. 如果任务超过 60 秒没有完成，自动转储所有线程堆栈（适合定位批处理卡死）
faulthandler.dump_traceback_later(timeout=60, repeat=True, file=sys.stderr)

# 3. Linux/macOS 下注册信号：向进程发送 kill -USR1 <pid> 即可随时查看实时线程栈，不中断服务
if hasattr(signal, "SIGUSR1"):
    faulthandler.register(signal.SIGUSR1, file=sys.stderr, all_threads=True)
```

也可以零改代码直接通过命令行开关激活：`python3 -X faulthandler worker.py`。

## 性能与内存剖析：`cProfile`、`pstats` 与 `tracemalloc`

“过早优化是万恶之源”，同样糟糕的是“凭直觉盲目优化”。在改动架构前，应先用标准库量化真正的 CPU 热点与内存增长点：

- **CPU 热点剖析（`cProfile` + `pstats`）**：找出累计耗时（`cumtime`）和自身耗时（`tottime`）排名前列的函数；
- **内存分配快照对比（`tracemalloc`）**：对比任务执行前后的堆内存快照，精确定位持续增长且未释放的代码行（内存泄漏排查利器）。

```bash
# 录制 CPU 性能剖析文件并用标准库 pstats 查看累计耗时 Top 20 函数
python3 -m cProfile -o profile.prof scripts/process_logs.py access.log
python3 -c "import pstats; p = pstats.Stats('profile.prof'); p.sort_stats('cumulative').print_stats(20)"
```

```python
import tracemalloc


def profile_memory_diff(work_fn) -> None:
    tracemalloc.start(10)  # 记录 10 层调用栈
    snap_before = tracemalloc.take_snapshot()

    work_fn()

    snap_after = tracemalloc.take_snapshot()
    top_diffs = snap_after.compare_to(snap_before, "lineno")
    print("Top 5 memory growth sites:")
    for stat in top_diffs[:5]:
        print(" ", stat)
    tracemalloc.stop()
```

对于生产环境需要低开销持续剖析（Continuous Profiling），可使用外部采样剖析器（如 `py-spy top --pid <pid>` 或 `py-spy record -o flame.svg --pid <pid>`），无需重启进程即可生成火焰图。

## 最小可复现用例（MRE）与回归固化流程

定位到线上数据 Bug 后，最高效且最负责任的闭环流程不是“直接在线改完完事”，而是遵循四步法：

1. **剥离外部依赖并缩小输入**：把几百 MB 的触发日志二分裁剪成 1–3 行最小坏样本，去除无关路径、时间和外部网络依赖；
2. **先写失败的自动化回归测试**：用这几行最小样本在 `tests/` 里新增一条测试，确认当前代码确实复现了同样的异常或错误结果（Red）；
3. **修复实现并验证测试转绿**：修改业务逻辑后重跑该用例及全量测试套件（Green）；
4. **补充边界防护**：检查同模块是否存在同类边界隐患（如空文件、非 UTF-8 字节、零值除数、缺失字段），一并纳入 `@pytest.mark.parametrize`。
