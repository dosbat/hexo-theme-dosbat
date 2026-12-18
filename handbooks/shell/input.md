## 逐行读入的唯一标准范式：`IFS= read -r line`

在 Shell 中逐行读取文件或命令流时，看似简单的 `while read line` 实际上暗藏三处文本失真缺陷：

1. **首尾空白被静默裁掉**：默认情况下 `read` 会依据环境变量 `IFS`（空格、制表符、换行）剥离行首和行尾的空白字符，导致缩进敏感的 YAML/Python 片段或含空格的路径被破坏。在 `read` 前临时置空 `IFS=`（仅作用于当前 `read` 命令，不污染全局 `IFS`）可完整保留行首尾空白。
2. **反斜杠被当作转义符吞掉**：不加 `-r`（raw mode）时，`read` 会把 Windows 路径中的 `C:\new\data` 或 JSON 中的 `\"` 解析成转义序列，甚至把行尾的 `\` 当作续行符把两行拼成一行。永远加上 `-r`。
3. **文件最后一行缺少换行符时被整行丢弃**：当输入文件最后一行没有以 `\n` 结尾时，`read` 确实把内容读进了变量 `line`，但因为遇到 EOF 会返回非零退出码 `1`，导致 `while` 循环直接结束，最后一行记录悄无声息地丢失！在条件后追加 `|| [[ -n "$line" ]]` 即可彻底修补这一边界漏洞。

```bash
#!/usr/bin/env bash
set -Eeuo pipefail

config_file="${1:?请提供配置文件路径}"
line_no=0

# 标准逐行读入范式：保留首尾空白、不解释反斜杠、不丢弃无换行结尾的末行
while IFS= read -r line || [[ -n "$line" ]]; do
  (( ++line_no ))
  # 跳过空行与注释行（仅用于业务过滤，原始 line 未被破坏）
  [[ -z "$line" || "$line" =~ ^[[:space:]]*# ]] && continue
  printf '%4d | %s\n' "$line_no" "$line"
done < "$config_file"
```

如果需要按特定分隔符切分固定列数的 CSV/TSV 或 `/etc/passwd` 记录，则将 `IFS` 设为目标分隔符并传入多个变量名（例如 `IFS=':' read -r user _ uid gid _ home shell`）。注意当列数少于实际字段数时，最后一个变量会接收整行剩余内容，因此解析 `/etc/passwd` 或冒号分隔配置时应确保变量数与字段数一致。

## 管道子 Shell 陷阱：为什么循环里的计数器归零了？

Shell 编程中最著名的“灵异事件”之一就是下面的代码——循环内部明明每次都把 `count` 加了 1，循环一结束打印出来的 `count` 却依然是 `0`：

```bash
count=0
# 经典 Bug：管道右侧的 while 循环运行在独立的子 Shell 进程中！
grep -E 'ERROR' /var/log/app.log | while IFS= read -r line; do
  (( ++count ))
done
printf '匹配到的错误行数: %d\n' "$count"  # 永远输出 0！
```

根本原因在于 **Unix 进程模型中的地址空间隔离**：在 Bash 默认行为下，管道 `cmd1 | cmd2` 会为左右两端分别 `fork` 子进程（子 Shell）。右侧的 `while` 循环虽然继承了父 Shell 变量 `count=0` 的副本，但所有修改都只发生在子进程的内存空间里；一旦循环结束、子进程退出，子进程对 `count`、数组或 `cd` 所做的全部变更随之销毁，父 Shell 的变量毫发无损。

![Shell 子进程作用域隔离与 Cron 运行环境对照](/manual-assets/diagrams/shell-subshell-cron.svg)

除了管道，触发子 Shell 作用域隔离的常见语法还包括圆括号分组 `( cd /tmp && cmd )`、命令替换 `$( ... )` 以及后台任务 `cmd &`。与之相对，花括号分组 `{ cmd1; cmd2; }`（注意花括号内侧必须有空格且末尾需分号）始终在**当前 Shell 进程**中执行。

### 修复子 Shell 状态丢失的四种工程方案对比

| 修复方案 | 是否在当前进程执行 | 兼容性 | 核心优缺点与适用场景 |
| --- | --- | --- | --- |
| 文件重定向 `done < "$file"` | 是 | POSIX `sh` / Bash | **最优先**：输入源是磁盘文件时零额外进程、最快最稳 |
| 进程替换 `done < <(cmd)` | 是 | Bash / Zsh / Ksh | **最常用**：输入源是动态命令（`find`、`grep`、`curl`）时优雅保留状态；需注意无法直接用 `$?` 捕获 `cmd` 失败（Bash 4.4+ 可用 `wait "$!"`） |
| `shopt -s lastpipe`（配 `set +m`） | 是（仅管道末段） | Bash 4.2+（非交互脚本） | 让管道最后一个命令在当前 Shell 运行；在交互式终端开启作业控制时会失效 |
| `mapfile -t arr < <(cmd)` | 是 | Bash 4.0+ | 先读入内存数组再 `for` 遍历，适合中小型数据（十万行以内），大文件应坚持流式 `while` |

使用进程替换 `< <(cmd)` 并同时严格检查上游命令退出码的生产范式（Bash 4.4+）：

```bash
#!/usr/bin/env bash
set -Eeuo pipefail

error_count=0
declare -a failed_hosts=()

# 进程替换让 while 运行在当前 Shell 中，error_count 和 failed_hosts 变更完整保留
while IFS= read -r line; do
  (( ++error_count ))
  host="${line%% *}"
  failed_hosts+=("$host")
done < <(grep -E 'TIMEOUT|REFUSED' /var/log/probe.log || true)

# 如需严格感知上游命令失败（Bash 4.4+），$! 会保存最后一个进程替换的子进程 PID
# wait "$!" || { printf '上游探测命令失败\n' >&2; exit 1; }

printf '共发现 %d 条异常，涉及主机数: %d\n' "$error_count" "${#failed_hosts[@]}"
```

## 循环内 stdin 耗尽事故（`ssh` / `ffmpeg` 吞掉剩余行）

另一个线上高频“只执行了第一行就莫名其妙正常结束”的故障，发生在 `while read` 循环体内调用了默认会读取标准输入的命令——最典型的“吞输入大户”是 **`ssh`、`ffmpeg`、`mplayer`、`read` 和部分 `psql`/`mysql` 客户端**。

原理解析：`while` 循环将输入文件重定向到了整个循环块的标准输入（FD `0`）。当第一轮迭代进入循环体执行 `ssh "$host" "uptime"` 时，`ssh` 进程继承了循环的 FD `0`，并在建立会话期间把文件里剩下的第 2 行到第 N 行全部读走并丢弃！第二轮迭代执行 `read` 时立刻遇到 EOF，循环于是“正常退出”，只处理了清单里的第一台服务器。

防御该问题有两套标准解法：**给循环内的外部命令显式关闭或重定向 stdin（`ssh -n` 或 `< /dev/null`）**，以及**将 `while read` 绑定到自定义文件描述符（如 FD `3`）**，从架构上把循环读取流与命令默认标准输入彻底隔离：

```bash
#!/usr/bin/env bash
set -Eeuo pipefail

host_file="${1:?请提供主机清单文件}"

# 解法 A（最彻底）：使用自定义文件描述符 FD 3 读取清单，FD 0 完全不受影响
while IFS= read -r host <&3 || [[ -n "$host" ]]; do
  [[ -z "$host" || "$host" == \#* ]] && continue

  # 双重保险：仍显式传递 -n（等价于重定向 stdin 到 /dev/null）并设置连接超时
  if uptime_out="$(ssh -n -o BatchMode=yes -o ConnectTimeout=5 -- "$host" 'uptime' </dev/null)"; then
    printf '[OK]   %-20s %s\n' "$host" "$uptime_out"
  else
    printf '[FAIL] %-20s 无法连接或执行失败\n' "$host" >&2
  fi
done 3< "$host_file"
```

使用 `3< "$host_file"` + `read -r host <&3` 不仅能彻底免疫 `ssh`/`ffmpeg` 偷吃标准输入，还允许你在循环体内自由使用交互式确认（从 FD `0` 读取终端输入）或向其他子命令传入独立管道。在编写任何批量巡检、批量远程执行或批量转码脚本时，都应将“自定义 FD 读取循环”列为默认编码规范。

## `shopt -s lastpipe` 与 Windows CRLF 脏行清洗实战

在 Bash 4.2 及以上版本的非交互脚本中，还可以启用 `shopt -s lastpipe` 让管道最右侧的命令运行在**当前 Shell 进程**中，从而无需改写成进程替换也能保留变量状态。但必须牢记两个边界条件：第一，在交互式终端中（开启作业控制 `set -m` 时）`lastpipe` 不会生效，调试时需显式先执行 `set +m`；第二，若输入文件来自 Windows 导出的 CSV 或资产清单，每行末尾隐藏的 `\r`（CR）字符会粘在最后一个字段末尾，导致 `ssh "$host"` 报莫名其妙的 `Could not resolve hostname server01\r`。

下面演示一套兼顾 `lastpipe`、CRLF 自动剥离与多字段 TSV 解析的生产级读入模板：

```bash
#!/usr/bin/env bash
set -Eeuo pipefail

# 非交互脚本中启用 lastpipe（若在交互式环境调试需额外关闭作业控制 set +m）
shopt -s lastpipe

inventory_tsv="${1:?请提供主机资产 TSV 文件}"
active_count=0
declare -A host_roles=()

# 读取可能含 Windows CRLF 换行的制表符分隔清单，字段：hostname<TAB>role<TAB>status
cat -- "$inventory_tsv" | while IFS=$'\t' read -r host role status || [[ -n "${host:-}" ]]; do
  # 剥离 Windows 行尾的 \r 字符，避免污染最后一个字段值
  status="${status%$'\r'}"
  host="${host%$'\r'}"

  [[ -z "$host" || "$host" == \#* ]] && continue
  if [[ "$status" == "active" ]]; then
    (( ++active_count ))
    host_roles["$host"]="$role"
  fi
done

printf '有效节点总数: %d\n' "$active_count"
for h in "${!host_roles[@]}"; do
  printf '  %-24s role=%s\n' "$h" "${host_roles[$h]}"
done | LC_ALL=C sort
```

当需要排查输入流中是否混入了不可见的 `\r`、零宽空格或 UTF-8 BOM（`\xEF\xBB\xBF`）时，在 `while` 循环里临时用 `printf 'DEBUG: %q\n' "$line" >&2` 或对源文件执行 `head -n 3 "$file" | cat -A`（看到 `^M$` 即命中 CRLF），可以在几秒钟内定位这类隐形字符故障。
