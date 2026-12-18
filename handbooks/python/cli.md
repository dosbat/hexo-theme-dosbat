## 生产级 CLI 工具的设计契约

日常运维和研发团队里，大量“临时脚本”最终都会沉淀成高频命令。一个真正可复用的命令行工具与一次性脚本的分水岭，在于它是否遵守 POSIX 与 Unix 管道的工程契约：

1. **数据走 `stdout`，诊断与错误走 `stderr`**：只有这样，用户才能安全地执行 `logstat summary access.log --format json | jq '.top_paths'`，而不会因为警告信息混入标准输出导致下游 JSON 解析崩溃。
2. **支持文件路径与 `stdin` 双输入**：省略文件参数或传入 `-` 时自动从标准输入流式读取，无缝融入 `zcat access.log.gz | logstat summary -` 管道。
3. **退出码语义清晰且可编程**：让 CI、监控告警与 Cron 调度器能可靠判断执行结果。
4. **优雅响应 `SIGINT`（Ctrl+C）与 `BrokenPipeError`**：当下游管道（如 `| head -n 5`）提前关闭时静默退出，不向终端喷出满屏 Python traceback。

| 退出码 | 约定语义 | 典型触发场景 |
| :--- | :--- | :--- |
| `0` | 成功完成 | 统计成功且未触发业务阈值告警 |
| `1` | 运行时错误或业务校验失败 | 文件不存在、无权限读取、错误率超过 `--fail-on-5xx-rate` |
| `2` | 命令行参数非法 | 未知选项、缺失必填子命令参数（`argparse` 默认行为） |
| `130` | 用户通过 `SIGINT`（Ctrl+C）中断 | `128 + signal.SIGINT(2)`，符合 POSIX 习惯 |

## 核心架构：正则解析器与纯聚合逻辑

将解析与聚合逻辑独立于 `argparse` 之外，是保障 CLI 工具可测试的关键。下面以 Nginx 常见访问日志为例（`10.0.0.12 - - [18/Dec/2026:01:02:03 +0000] "GET /api/orders?id=42 HTTP/1.1" 502 552 0.412`），预编译正则表达式并采用流式迭代聚合，即使扫描数 GB 日志也只占用常量级内存。

```python
# src/logstat/analyzer.py
from __future__ import annotations

from collections import Counter
from collections.abc import Iterable
from dataclasses import dataclass
import re

# 预编译正则，支持标准 Combined 日志以及可选末尾耗时字段
LOG_PATTERN = re.compile(
    r'^(?P<ip>\S+)\s+\S+\s+\S+\s+\[(?P<ts>[^\]]+)\]\s+'
    r'"(?P<method>[A-Z]+)\s+(?P<target>\S+)\s+HTTP/[0-9.]+"\s+'
    r'(?P<status>\d{3})\s+(?P<bytes>\d+|-)'
    r'(?:\s+(?P<rt>[0-9.]+))?'
)


@dataclass(frozen=True, slots=True)
class LogSummary:
    total_lines: int
    parsed_lines: int
    malformed_lines: int
    status_buckets: dict[str, int]
    top_paths: list[tuple[str, int]]
    top_ips: list[tuple[str, int]]
    server_error_count: int

    @property
    def server_error_rate(self) -> float:
        if self.parsed_lines == 0:
            return 0.0
        return round(self.server_error_count / self.parsed_lines, 4)

    def to_dict(self) -> dict[str, object]:
        return {
            "total_lines": self.total_lines,
            "parsed_lines": self.parsed_lines,
            "malformed_lines": self.malformed_lines,
            "server_error_count": self.server_error_count,
            "server_error_rate": self.server_error_rate,
            "status_buckets": self.status_buckets,
            "top_paths": [{"path": p, "count": c} for p, c in self.top_paths],
            "top_ips": [{"ip": ip, "count": c} for ip, c in self.top_ips],
        }


def analyze_lines(
    lines: Iterable[str],
    *,
    top_n: int = 5,
    strip_query: bool = True,
) -> LogSummary:
    total = 0
    parsed = 0
    malformed = 0
    server_errors = 0
    buckets: Counter[str] = Counter()
    paths: Counter[str] = Counter()
    ips: Counter[str] = Counter()

    for raw in lines:
        line = raw.strip()
        if not line:
            continue
        total += 1
        match = LOG_PATTERN.match(line)
        if not match:
            malformed += 1
            continue

        parsed += 1
        status = int(match.group("status"))
        buckets[f"{status // 100}xx"] += 1
        if status >= 500:
            server_errors += 1

        target = match.group("target")
        path = target.split("?", 1)[0] if strip_query else target
        paths[path] += 1
        ips[match.group("ip")] += 1

    return LogSummary(
        total_lines=total,
        parsed_lines=parsed,
        malformed_lines=malformed,
        status_buckets=dict(sorted(buckets.items())),
        top_paths=paths.most_common(top_n),
        top_ips=ips.most_common(top_n),
        server_error_count=server_errors,
    )
```

## CLI 入口：子命令、双格式渲染与信号处理

使用标准库 `argparse` 的子命令（`add_subparsers`）组织接口，未来扩展 `filter`、`tail` 等子命令时无需破坏旧参数兼容性。通过将 `main(argv: Sequence[str] | None = None) -> int` 设计为接收参数列表并返回整数退出码，单元测试无需启动真实子进程即可完整验证 CLI 行为。

```python
# src/logstat/cli.py
from __future__ import annotations

import argparse
from collections.abc import Iterator, Sequence
import json
from pathlib import Path
import sys

from logstat.analyzer import LogSummary, analyze_lines


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="logstat",
        description="Nginx/Web 访问日志流式统计工具",
    )
    subparsers = parser.add_subparsers(dest="command", required=True)

    summary_cmd = subparsers.add_parser("summary", help="汇总状态码、热门路径与来源 IP")
    summary_cmd.add_argument(
        "inputs",
        nargs="*",
        default=["-"],
        help="日志文件路径，省略或传入 '-' 表示从 stdin 读取",
    )
    summary_cmd.add_argument("--top", type=int, default=5, help="展示前 N 个路径与 IP（默认 5）")
    summary_cmd.add_argument(
        "--format",
        choices=("table", "json"),
        default="table",
        help="输出格式：table（默认）或 json",
    )
    summary_cmd.add_argument(
        "--fail-on-5xx-rate",
        type=float,
        default=None,
        help="当 5xx 比例超过该阈值（如 0.05）时返回退出码 1",
    )
    return parser


def iter_input_lines(inputs: Sequence[str]) -> Iterator[str]:
    for item in inputs:
        if item == "-":
            yield from sys.stdin
        else:
            path = Path(item)
            with path.open("r", encoding="utf-8", errors="replace") as fh:
                yield from fh


def render_table(summary: LogSummary) -> str:
    lines = [
        f"Lines: total={summary.total_lines} parsed={summary.parsed_lines} "
        f"malformed={summary.malformed_lines}",
        f"5xx  : count={summary.server_error_count} rate={summary.server_error_rate:.2%}",
        "",
        "Status Buckets:",
    ]
    for bucket, count in summary.status_buckets.items():
        lines.append(f"  {bucket:<6} {count:>8}")
    lines.append("\nTop Paths:")
    for path, count in summary.top_paths:
        lines.append(f"  {count:>8}  {path}")
    return "\n".join(lines)


def main(argv: Sequence[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)

    if args.command == "summary":
        if args.top < 1:
            parser.error("--top must be >= 1")
        try:
            summary = analyze_lines(iter_input_lines(args.inputs), top_n=args.top)
        except OSError as exc:
            print(f"logstat: error reading input: {exc}", file=sys.stderr)
            return 1
        except KeyboardInterrupt:
            print("\nlogstat: interrupted by user", file=sys.stderr)
            return 130

        output = (
            json.dumps(summary.to_dict(), ensure_ascii=False, indent=2)
            if args.format == "json"
            else render_table(summary)
        )
        try:
            print(output)
        except BrokenPipeError:
            return 0

        if args.fail_on_5xx_rate is not None and summary.server_error_rate > args.fail_on_5xx_rate:
            print(
                f"logstat: 5xx rate {summary.server_error_rate:.2%} exceeded "
                f"threshold {args.fail_on_5xx_rate:.2%}",
                file=sys.stderr,
            )
            return 1
        return 0
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
```

## 通过 pyproject.toml 打包为系统命令并编写测试

配置 `[project.scripts]` 后，`pip install -e .` 或 `uv tool install .` 会自动在虚拟环境的 `bin/`（Windows 为 `Scripts/`）生成跨平台可执行包装脚本 `logstat`：

```toml
[build-system]
requires = ["hatchling>=1.25"]
build-backend = "hatchling.build"

[project]
name = "logstat"
version = "0.1.0"
requires-python = ">=3.11"

[project.scripts]
logstat = "logstat.cli:main"

[tool.hatch.build.targets.wheel]
packages = ["src/logstat"]
```

为解析器与 CLI 入口编写端到端单元测试，固定正则边界、JSON 输出契约和阈值退出码：

```python
# tests/test_cli.py
import json
from pathlib import Path
from logstat.cli import main


SAMPLE_LOG = """\
10.0.0.1 - - [18/Dec/2026:01:00:01 +0000] "GET /api/items?page=1 HTTP/1.1" 200 128 0.012
10.0.0.2 - - [18/Dec/2026:01:00:02 +0000] "POST /api/orders HTTP/1.1" 502 512 0.890
corrupted line without valid format
"""


def test_summary_json_and_threshold(tmp_path: Path, capsys) -> None:
    log_file = tmp_path / "access.log"
    log_file.write_text(SAMPLE_LOG, encoding="utf-8")

    code = main(["summary", str(log_file), "--format", "json", "--fail-on-5xx-rate", "0.2"])
    captured = capsys.readouterr()

    assert code == 1
    payload = json.loads(captured.out)
    assert payload["parsed_lines"] == 2
    assert payload["malformed_lines"] == 1
    assert payload["server_error_count"] == 1
    assert "exceeded threshold" in captured.err
```

```bash
# 安装并直接以管道或文件模式验证
python -m pip install -e .
logstat summary /var/log/nginx/access.log --top 10 --format table
zcat /var/log/nginx/access.log.1.gz | logstat summary - --format json --fail-on-5xx-rate 0.05
```

## 实战排错与性能注意

- **正则回溯风险（ReDoS）**：写日志解析正则时避免嵌套量词（如 `(a+)+`）和滥用贪婪 `.*`，优先使用明确字符集 `\S+`、`[^\]]+`、`[A-Z]+`，既保证匹配速度又防止恶意日志行拖死 CPU。
- **注意 `entry_points` 返回值行为**：`console_scripts` 生成的启动脚本会直接把 `main()` 的返回值交给 `sys.exit(...)`，因此 `main()` 必须返回 `int`（或 `None` 表示 0）；如果意外返回非空字符串，`sys.exit("msg")` 会把它打印到 `stderr` 并以退出码 `1` 终止。
- **批量处理多文件时保留文件名上下文**：若线上需要排查哪份切片日志包含异常行，可在 `iter_input_lines` 中改用 `yield (source_name, lineno, line)`，将坏行样本输出到 `stderr`（限制最多打印前 5 条，避免刷屏）。
