## 安全底线：用参数列表替代 `shell=True`

在自动化运维、构建流水线和胶水脚本中，Python 常需要调用 `git`、`rsync`、`ffmpeg`、`tar`、`openssl` 或系统诊断工具。调用外部命令的第一条不可妥协的安全铁律是：**始终使用 `subprocess.run([...], shell=False)`（默认值），把可执行文件和每个参数作为独立列表元素传入，绝不将不可信变量拼接到 `shell=True` 的命令字符串中**。

当 `shell=False` 时，Python 直接通过 `execve`（Linux/macOS）或 `CreateProcess`（Windows）启动目标进程，不经过 `/bin/sh` 或 `cmd.exe` 解析。即便参数里包含 `; rm -rf /`、`$(whoami)`、反引号或空格，它们也只会被原样当作普通字面参数传递给目标程序，从根源消灭<strong>命令注入（OS Command Injection）</strong>漏洞，同时避免各种跨平台引号转义噩梦。

| 参数 / 方式 | 推荐做法 | 风险或常见误区 |
| :--- | :--- | :--- |
| `args` 传参 | `["git", "log", "-n", str(limit)]` | 切勿传拼接字符串配合 `shell=True` |
| `check=True` | 强制非零退出码抛 `CalledProcessError` | 默认 `check=False` 容易静默忽略命令失败 |
| `timeout=30` | 为任何外部命令设置超时上限 | 省略超时会导致卡死的子进程永久阻塞调度器 |
| `capture_output=True` | 同时捕获 `stdout`/`stderr`（适合中小输出） | 输出达数百 MB 时会把内存撑爆，应改用流式或文件重定向 |
| `text=True, encoding="utf-8"` | 显式声明解码编码 | 省略 `encoding` 在 Windows 下会回退本地代码页触发解码异常 |

## 标准封装：精确区分三类失败模式

执行外部命令时，调用方必须区分三种完全不同的故障原因，以便给出准确告警与重试策略：

1. <strong>命令不存在（`FileNotFoundError`）</strong>：镜像缺少依赖工具或 `PATH` 配置错误；
2. <strong>执行超时（`subprocess.TimeoutExpired`）</strong>：远端网络挂起、锁等待或子进程陷入死循环；
3. <strong>非零退出码（`subprocess.CalledProcessError`）</strong>：命令已运行但业务或校验失败，此时必须提取 `exc.returncode`、`exc.stderr` 与 `exc.stdout` 辅助定位。

```python
from __future__ import annotations

from dataclasses import dataclass
import os
from pathlib import Path
import shutil
import subprocess


@dataclass(frozen=True, slots=True)
class CommandResult:
    argv: tuple[str, ...]
    returncode: int
    stdout: str
    stderr: str


class CommandError(RuntimeError):
    """封装外部命令失败的统一异常。"""


def run_command(
    argv: list[str],
    *,
    cwd: Path | None = None,
    timeout: float = 30.0,
    extra_env: dict[str, str] | None = None,
    allowed_env_keys: tuple[str, ...] = ("PATH", "HOME", "LANG", "LC_ALL", "SYSTEMROOT"),
) -> CommandResult:
    if not argv:
        raise ValueError("argv must not be empty")

    # 预先确认可执行文件位置，提供清晰诊断信息
    executable = shutil.which(argv[0])
    if executable is None:
        raise CommandError(f"command not found in PATH: {argv[0]!r}")

    # 构造最小化环境变量，防止父进程密钥（如 AWS_SECRET_ACCESS_KEY）意外泄漏给子进程
    sanitized_env = {k: os.environ[k] for k in allowed_env_keys if k in os.environ}
    if extra_env:
        sanitized_env.update(extra_env)

    try:
        completed = subprocess.run(
            [executable, *argv[1:]],
            cwd=cwd,
            env=sanitized_env,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
            check=True,
        )
    except subprocess.TimeoutExpired as exc:
        raise CommandError(
            f"command timed out after {timeout}s: {' '.join(argv)}"
        ) from exc
    except subprocess.CalledProcessError as exc:
        stderr_snippet = (exc.stderr or "").strip()[:500]
        raise CommandError(
            f"command failed (exit={exc.returncode}): {' '.join(argv)}\n{stderr_snippet}"
        ) from exc

    return CommandResult(
        argv=tuple(argv),
        returncode=completed.returncode,
        stdout=completed.stdout,
        stderr=completed.stderr,
    )
```

## 大输出流式读取与管道死锁防范

初学者使用底层 `subprocess.Popen(..., stdout=subprocess.PIPE, stderr=subprocess.PIPE)` 时，常直接调用 `proc.wait()` 然后再读 `proc.stdout.read()`——这是典型的<strong>管道死锁（Pipe Deadlock）</strong>。操作系统的管道缓冲区容量有限（Linux 默认通常 64 KB，Windows 更小）：当子进程写满缓冲区后会被内核阻塞等待父进程读取，而父进程正死等 `proc.wait()` 返回，双方永久互锁。

解决大输出场景的两种可靠模式：

- <strong>需要同时捕获中等输出并喂入 `stdin`</strong>：永远使用 `proc.communicate(input=..., timeout=...)`，内部会自动并行排空 `stdout` 与 `stderr`；
- <strong>需要实时逐行消费超大输出（如构建日志、`tar -v`、`rsync`）</strong>：将 `stderr=subprocess.STDOUT` 合并到单一管道后逐行迭代，或直接把输出重定向到磁盘文件句柄，彻底消除双管道竞争与内存积压。

```python
from collections.abc import Callable
import subprocess


def stream_command(
    argv: list[str],
    on_line: Callable[[str], None],
    *,
    timeout: float = 300.0,
) -> int:
    """实时流式消费子进程合并输出，避免大输出撑爆内存或触发管道死锁。"""
    with subprocess.Popen(
        argv,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        encoding="utf-8",
        errors="replace",
        bufsize=1,
    ) as proc:
        assert proc.stdout is not None
        try:
            for line in proc.stdout:
                on_line(line.rstrip("\r\n"))
            return proc.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()
            raise
```

## 关键安全与排错清单

1. <strong>防御选项注入（Argument Injection）</strong>：即使禁用 `shell=True`，如果把用户传入的文件名直接放在命令尾部（例如 `["rm", user_name]` 或 `["git", "diff", user_ref]`），而 `user_name` 以 `-` 开头（如 `--force`），目标工具仍会把它当成命令行选项解析。对支持 POSIX 约定的工具，务必在可变参数前插入 `--` 分隔符，如 `["grep", "-F", "--", pattern, str(file_path)]`。
2. **禁止在子进程仍运行时遗留孤儿进程组**：如果被调命令内部又派生成组孙进程（如 `bash -c` 或构建脚本），仅对直接子进程调用 `proc.kill()` 可能只杀掉壳进程而留下孤儿后台进程。在 Linux/macOS 上可传 `start_new_session=True`，超时后用 `os.killpg(proc.pid, signal.SIGKILL)` 清理整个进程组。
3. **环境变量与编码差异**：在非英文环境或精简容器里运行 `git`、`df`、`ls` 并解析其输出时，建议在 `env` 中注入 `LC_ALL=C` 或 `LANG=C.UTF-8`，防止本地化翻译文本破坏解析正则；若目标命令支持 `--porcelain` 或 `--json` 机器可读格式，应优先选用而非解析人类表格输出。
4. **验证命令可重现性**：调试子进程失败时，可用 `shlex.join(argv)`（Python 3.8+）把参数列表安全格式化为可直接粘贴到终端复现的命令字符串写入日志。

```bash
# 快速排查当前环境 PATH 与子进程实际解析路径
python3 -c "import shutil, os; print('PATH=', os.environ.get('PATH')); print('git=', shutil.which('git'))"
```
