## 安全文件通配：为什么严禁解析 `ls` 的输出

在 Unix/Linux 文件系统中，合法的文件名几乎可以包含除 `/` 和空字节 `\0` 以外的**任意字符**——包括空格、制表符、星号、引号、以 `-` 开头的前缀，甚至**换行符**。很多初学者习惯写 `for f in $(ls *.log)`，这在生产环境里埋下了三重隐患：

1. **分词与二次通配破坏文件名**：`$(ls *.log)` 的输出经过 `IFS` 拆分后，名为 `app 2026.log` 的文件会被拆成 `app` 和 `2026.log` 两个不存在的路径；若文件名含 `*` 或 `?`，还会被再次展开成其他文件。
2. **换行符与非打印字符失真**：`ls` 在不同终端或版本下可能对特殊字符加引号或替换为 `?`，且一旦文件名包含换行符，按行解析就会彻底错位。
3. **空目录或无匹配时的字面量陷阱**：在默认 Bash 行为下，如果当前目录没有任何 `.log` 文件，写 `for f in *.log` 时，循环仍然会执行一次，且 `f` 的值为字面字符串 `*.log`！

正确遍历当前目录文件的方式是**直接使用 Shell 原生通配（Globbing）配合 `shopt -s nullglob`**：

```bash
#!/usr/bin/env bash
set -Eeuo pipefail

# nullglob：通配无匹配时展开为空列表，而非保留字面量 "*.log"
# dotglob ：让通配包含以 "." 开头的隐藏文件（但不包含 "." 和 ".."）
shopt -s nullglob dotglob

log_dir="${1:?请提供日志目录}"
matched_files=("$log_dir"/*.log)

if (( ${#matched_files[@]} == 0 )); then
  printf '[INFO] 目录 %s 中未找到 .log 文件\n' "$log_dir" >&2
  exit 0
fi

for f in "${matched_files[@]}"; do
  # 跳过同名目录或损坏的符号链接，只处理普通文件
  [[ -f "$f" ]] || continue
  printf '处理文件: %s (大小: %s 字节)\n' "$f" "$(wc -c < "$f")"
done
```

如果只需要开启一次性的 `nullglob` 而不影响脚本其余部分，可以在局部函数或子 Shell 中启用，或在循环结束后用 `shopt -u nullglob` 恢复。此外，使用 Bash 4+ 的 `shopt -s globstar` 还可以启用 `**` 递归通配（例如 `"$log_dir"/**/*.log`），但在目录层级极深、文件数达到十万级时，`globstar` 会将全部路径一次性加载进内存且不支持按时间/大小过滤，此时应改用流式的 `find`。

## 递归遍历：`find -print0`、`-exec +` 与 `xargs -0 -P`

当需要递归扫描目录树、按修改时间（`-mtime`）、大小（`-size`）或权限筛选，并对结果批量执行命令时，唯一能百分百抵抗任意合法文件名（含换行符、空格、引号、`-` 开头）的传输协议是以 **NUL 字节（`\0`）** 作为分隔符，因为 `\0` 是 Linux 内核绝对禁止出现在路径中的字节。

| 遍历方案 | 抗空格/换行符 | 子进程派生开销 | 是否支持并发 | 能否修改主 Shell 变量 | 典型适用场景 |
| --- | --- | --- | --- | --- | --- |
| `for f in "$dir"/*.log`（配 `nullglob`） | 极高 | 最低（零 `find` 进程） | 否 | 可以 | 单层或少量目录的文件遍历 |
| `find ... -exec cmd -- {} +` | 极高 | 极低（打包成尽量少的调用） | 否 | 否（外部命令） | 批量删除、修改权限、批量校验哈希 |
| `find ... -exec cmd -- {} \;` | 极高 | 高（每个文件启动一次进程） | 否 | 否 | 目标命令每次只接受单个文件参数 |
| `find ... -print0 \| xargs -0 -P N` | 极高 | 低（按批打包 + 多核并发） | **是**（`-P`） | 否 | 图片压缩、日志 gzip、大规模并发校验 |
| `while IFS= read -r -d '' f; do ... done < <(find ... -print0)` | 极高 | 中等（循环在当前进程） | 否 | **可以**（进程替换） | 需要复杂条件判断、聚合统计或调用 Shell 函数 |

下面给出三种生产级递归处理范式：

```bash
#!/usr/bin/env bash
set -Eeuo pipefail

target_dir="${1:?请提供目标目录}"

# 范式 1：安全批量删除 14 天前的 .tmp 文件（使用 + 批量传参，避免每文件一次 fork）
find "$target_dir" -type f -name '*.tmp' -mtime +14 -exec rm -f -- {} +

# 范式 2：需要调用 Bash 函数或累加计数器时，使用进程替换 + NUL 分隔符
total_bytes=0
file_count=0
while IFS= read -r -d '' path; do
  size="$(wc -c < "$path")"
  (( total_bytes += size ))
  (( ++file_count ))
done < <(find "$target_dir" -type f -name '*.log' -print0)

printf '共扫描 %d 个日志文件，总大小 %d 字节\n' "$file_count" "$total_bytes"

# 范式 3：利用 xargs -0 -P 4 并发压缩大于 10MB 的历史日志
# 注意 GNU xargs 支持 -r（--no-run-if-empty），无输入时不执行目标命令
find "$target_dir" -type f -name '*.log.1' -size +10M -print0 \
  | xargs -0 -r -n 1 -P 4 gzip -6 --
```

### 防御 `-` 开头文件名与相对路径前缀

当文件名为 `-v` 或 `--help` 时，不仅需要在命令中加 `--`（如 `rm -f -- "$f"`、`grep -F -- "$pattern" "$f"`），在通配当前目录时还可以采用 `./*` 前缀替代 `*`。因为每个展开结果都会变成 `./-v`、`./--help`，不再以 `-` 开头，即使遇到不支持 `--` 的老旧工具也能安全隔离。

## 临时资源管理：`mktemp` 与 `trap` 原子清理

很多脚本喜欢硬编码临时路径 `/tmp/myjob.tmp` 或拼接进程号 `/tmp/myjob.$$`，这在多实例并发或共享 `/tmp` 目录的宿主机上会引发严重的数据竞争和符号链接劫持（Symlink Attack）漏洞。

生产标准做法是：统一使用 `mktemp -d` 创建权限为 `0700`（仅属主可读写进入）的专属临时目录，并第一时间通过 `trap` 注册清理函数，确保无论是正常退出、触发 `set -e` 异常退出，还是收到 `Ctrl+C`（`SIGINT`）或调度器终止信号（`SIGTERM`），都能自动回收临时目录与后台资源。

```bash
#!/usr/bin/env bash
set -Eeuo pipefail

# 预先初始化为空，防止在 mktemp 之前发生中断导致 set -u 报错
WORK_DIR=""

cleanup() {
  local exit_code=$?
  # 临时关闭 errexit，防止清理阶段某一步失败阻断后续资源释放
  set +e
  if [[ -n "$WORK_DIR" && -d "$WORK_DIR" ]]; then
    rm -rf -- "$WORK_DIR"
  fi
  exit "$exit_code"
}

on_error() {
  local exit_code=$?
  local line_no="${1:-unknown}"
  local cmd="${2:-unknown}"
  printf '[FATAL] 脚本 %s 第 %s 行执行失败 (exit=%d): %s\n' \
    "$0" "$line_no" "$exit_code" "$cmd" >&2
}

# EXIT 捕获正常/异常退出；INT/TERM 捕获中断信号（触发后仍会走 EXIT，因此分开处理避免重复执行）
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# 配合 set -E，在任何函数或顶层命令失败时自动打印精确行号和失败命令
trap 'on_error "$LINENO" "$BASH_COMMAND"' ERR

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/report-job.XXXXXX")"
printf '[INFO] 已创建隔离工作目录: %s\n' "$WORK_DIR" >&2

# 业务代码：所有中间产物仅落在 WORK_DIR 内
printf 'sample payload\n' > "$WORK_DIR/stage.txt"
```

这段骨架里有四个值得深究的细节：

1. **为什么 `INT`/`TERM` 只写 `exit 130` / `exit 143` 而不直接调用 `cleanup`？** 在 Bash 中，收到信号后调用 `exit` 会顺带触发 `EXIT` trap；如果把 `cleanup` 同时绑定在 `EXIT INT TERM` 上，收到 `SIGTERM` 时 `cleanup` 会被执行两次！通过让 `INT`/`TERM` 仅以规范信号退出码 `128 + signum` 退出，既保证了 `cleanup` 恰好执行一次，又向调用方保留了真实的“被信号终止”退出状态。
2. **在 `cleanup` 第一行保存 `local exit_code=$?`**：避免 `cleanup` 内部的 `rm` 命令返回 `0` 覆盖掉脚本原本失败的退出码，确保 CI 或 Cron 能够准确感知任务失败。
3. **利用 `BASH_COMMAND` 与 `LINENO` 定位故障**：线上巡检脚本动辄数百行，仅开启 `set -e` 时脚本经常悄无声息地退出而不知道死在哪一行。注册 `ERR` trap 并结合 `set -E`（`errtrace`）与 `FUNCNAME` 调用栈，可以秒级打印出类似堆栈跟踪的精准诊断信息。
4. **不要把 `WORK_DIR` 设成空字符串后直接 `rm -rf "$WORK_DIR"`**：始终用 `[[ -n "$WORK_DIR" && -d "$WORK_DIR" ]]` 双重守卫，并检查 `mktemp` 的模板是否携带 6 个 `X`（兼容 macOS BSD `mktemp` 与 GNU `mktemp`）。

## 故障验证：构造“地狱文件名”测试脚本健壮性

在把文件处理脚本投入生产前，推荐在临时沙箱目录里主动制造一批包含空格、换行符、星号、单双引号和短横线开头的极端文件名进行压力测试：

```bash
#!/usr/bin/env bash
set -Eeuo pipefail

sandbox="$(mktemp -d)"
trap 'rm -rf -- "$sandbox"' EXIT

touch -- \
  "$sandbox/normal.log" \
  "$sandbox/file with spaces.log" \
  "$sandbox/-rf-leading-dash.log" \
  "$sandbox/star*glob?.log" \
  "$sandbox/quote'and\"double.log" \
  "$sandbox/line1"$'\n'"line2.log"

# 验证你的脚本能否完整无损地数出全部 6 个文件，且不报错、不误删
count=0
while IFS= read -r -d '' f; do
  (( ++count ))
  printf '安全读取 [%d]: %q\n' "$count" "$f"
done < <(find "$sandbox" -type f -name '*.log' -print0)

printf '验证通过，共识别 %d 个极端文件名\n' "$count"
```

注意这里用到了 `printf '%q'`，它会自动把换行符、空格、引号按 Shell 可复用转义格式打印出来，是排查不可见字符文件名（如末尾隐藏空格或 `\r`）的利器。
