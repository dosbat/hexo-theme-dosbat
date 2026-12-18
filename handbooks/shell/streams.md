## 文件描述符与标准流机制

在 Unix/Linux 内核视角下，每个进程启动时默认打开三个标准文件描述符（File Descriptor，简称 FD），它们本质上是进程文件描述符表中的整型索引，指向内核打开文件表中的对应表项：

- **`0`（stdin）**：标准输入，默认连接终端键盘，常通过 `<` 或管道上游重定向。
- **`1`（stdout）**：标准输出，用于输出程序正常产出的结构化数据或结果流。
- **`2`（stderr）**：标准错误，用于输出告警、异常堆栈、进度提示和运维诊断日志。
- **`3` 及以上（自定义 FD）**：脚本可主动打开额外的文件描述符用于并发锁（如 `flock`）、双路日志输出、配置文件读取或网络套接字通信，避免占用 `0/1/2` 导致子命令输入输出互相干扰。

坚持“数据走 `1`，日志与错误走 `2`”是 Unix 管道可组合性的基石。当一个脚本被接入管道 `extract.sh | jq '.items[]'` 时，只要诊断日志全部通过 `>&2` 输出到 stderr，既能在终端或收集器中实时看到运行进度，又完全不会破坏传给 `jq` 的 JSON 数据流。

![Shell 文件描述符、重定向顺序与 pipefail 退出码传播](/manual-assets/diagrams/shell-streams-redirection.svg)

## 重定向顺序陷阱：`>file 2>&1` 与 `2>&1 >file` 的本质区别

Shell 按照**从左到右**的顺序逐一应用重定向操作符，而且 `m>&n` 的语义并不是“建立动态链接”，而是执行底层 `dup2(n, m)` 系统调用——**把 FD `n` 当前指向的目标文件表项复制一份给 FD `m`**。

这直接决定了下面两条看似相近的命令会产生截然不同的结果：

```bash
# 正确：合并 stdout 与 stderr 一并写入 app.log
# 步骤 1：>app.log 让 FD 1 指向 app.log
# 步骤 2：2>&1    让 FD 2 复制 FD 1 当前指向的目标，即 app.log
./run_job.sh >app.log 2>&1

# 经典错误：stderr 依然留在终端，只有 stdout 进入了 app.log！
# 步骤 1：2>&1    让 FD 2 复制 FD 1 当前指向的目标（仍是终端 tty）
# 步骤 2：>app.log 让 FD 1 改为指向 app.log，但 FD 2 不会跟着改变！
./run_job.sh 2>&1 >app.log

# 实用技巧：利用该特性仅捕获 stderr 到变量，同时丢弃 stdout
err_msg="$(./check_health.sh 2>&1 >/dev/null)" || true
```

下表汇总了生产脚本中最常用的重定向操作符及其兼容性：

| 操作符 | 作用说明 | 覆盖/追加 | 兼容性 |
| --- | --- | --- | --- |
| `> file` / `>> file` | 将 stdout（FD 1）重定向到文件 | 截断覆盖 / 末尾追加 | POSIX `sh` |
| `2> file` / `2>> file` | 将 stderr（FD 2）重定向到文件 | 截断覆盖 / 末尾追加 | POSIX `sh` |
| `> file 2>&1` | 将 stdout 和 stderr 合并写入同一文件 | 截断覆盖 | POSIX `sh`（最推荐） |
| `&> file` / `&>> file` | Bash 简写，等价于 `> file 2>&1` / `>> file 2>&1` | 截断覆盖 / 追加 | 仅 Bash 4+ / Zsh |
| `> /dev/null 2>&1` | 彻底静默丢弃全部标准输出与标准错误 | 丢弃 | POSIX `sh` |
| `exec 3> /tmp/audit.log` | 在当前 Shell 进程持久打开 FD 3 供后续写入 | 截断覆盖 | POSIX `sh` |
| `exec 3>&-` | 关闭已打开的自定义 FD 3，释放内核句柄 | 关闭 | POSIX `sh` |
| `cmd1 2>&1 \| cmd2` | 将 `cmd1` 的 stdout 与 stderr 一并送入管道（Bash 4+ 可简写 `\|&`） | 流式传递 | POSIX `sh` |

在脚本中开启全局日志落盘时，可以利用 `exec` 搭配进程替换与 `tee`，同时把脚本的完整输出保留在控制台和日志文件中：

```bash
#!/usr/bin/env bash
set -Eeuo pipefail

log_file="/var/log/deploy-$(date +%Y%m%d-%H%M%S).log"

# 将后续所有 stdout 和 stderr 同时复制到终端与日志文件
exec > >(tee -a "$log_file") 2>&1

printf '开始执行部署任务，日志文件: %s\n' "$log_file"
```

使用自定义 FD 时，如果需要在脚本中同时保留原始 stdout 并把诊断流重定向，常用模式是 `exec 3>&1` 先备份原始终端句柄，需要时向 `>&3` 写入。

## Heredoc 与 Here-string 的精确控制

当需要在脚本中生成多行配置文件（如 Nginx 配置、Kubernetes YAML、SQL 语句）或向标准输入传递单行变量时，应优先使用 Heredoc（`<<`）和 Here-string（`<<<`），而非拼接一长串带 `\n` 的 `echo`。

Heredoc 最容易出错的地方在于**定界符是否加引号**：

- **`<<'EOF'`（单引号包裹定界符）**：彻底禁用内部的变量展开、命令替换和反斜杠转义，内容原封不动按字面输出。生成包含 `$host`、`$remote_addr` 的 Nginx 配置或嵌入式 Python/awk 脚本时**必须**加单引号。
- **`<<EOF`（未加引号）**：启用变量展开与命令替换，适合填充动态参数模板。
- **`<<-'EOF'`（带短横线）**：剥离每行行首的**制表符（Tab，不含空格）**，便于在缩进的函数体内保持代码对齐。注意如果编辑器自动把 Tab 转成了空格，缩进剥离将不会生效，导致结束标记 `EOF` 无法匹配。

```bash
#!/usr/bin/env bash
set -Eeuo pipefail

app_port="8080"
server_name="api.example.com"

# 混合场景：仅需替换特定变量时，使用未引号 Heredoc 并转义 Nginx 内置变量 \$
cat <<EOF > /tmp/nginx-site.conf
server {
    listen 80;
    server_name ${server_name};

    location / {
        proxy_pass http://127.0.0.1:${app_port};
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
    }
}
EOF

# 纯静态片段或包含大量 $ 符号：必须用 <<'EOF' 防止意外展开
python3 - <<'PYEOF'
import json, sys
print(json.dumps({"status": "ok", "python": sys.version.split()[0]}))
PYEOF

# Here-string（Bash 特性）：将单个字符串直接作为命令的 stdin，省去 echo | 管道的子进程
read -r proto host path <<< "https api.example.com /v1/health"
printf 'proto=%s host=%s path=%s\n' "$proto" "$host" "$path"
```

## 管道日志过滤实战与 `tee` 分流

Unix 管道的核心威力在于将小而专的工具串联成流式数据处理线，无需将数 GB 日志一次性读入内存。面向 Nginx/Gateway 访问日志的排障场景，一套典型的 `grep` + `awk` + `sort` + `uniq` 组合可以在秒级完成 Top-N 异常分析：

```bash
#!/usr/bin/env bash
set -Eeuo pipefail

access_log="${1:?请提供访问日志路径}"
error_snapshot="/tmp/http-5xx-snapshot.log"

# 使用 LC_ALL=C 让 grep/sort 按字节序处理，在大文件上通常提速 3-10 倍
# 通过 tee 将中间匹配到的 5xx 明细旁路留档，同时继续向下游统计 Top 10 故障接口
LC_ALL=C grep -E '" 5[0-9]{2} ' -- "$access_log" \
  | tee "$error_snapshot" \
  | awk '{
      # 常见 Combined 日志格式：$7 为请求路径，去掉 query string 聚合
      path = $7
      sub(/\?.*$/, "", path)
      status = $9
      counts[status " " path]++
    }
    END {
      for (k in counts) {
        printf "%8d  %s\n", counts[k], k
      }
    }' \
  | LC_ALL=C sort -rn \
  | head -n 10
```

这段管道中有三个容易在实战中被忽略的细节：

1. **避免无意义的 `cat file | grep ...`（Useless Use of Cat）**：直接把文件作为参数传给 `grep` 或使用 `< "$file"` 重定向，少派生一个进程且能利用 `grep` 自身的内存映射优化。
2. **用 `awk` 内置哈希表替代 `awk | sort | uniq -c | sort -rn`**：当原始日志高达千万行时，先在 `awk` 中按接口维度聚合成几百条统计记录，再交给 `sort -rn` 排序，内存占用和 CPU 耗时都会大幅下降。
3. **警惕 `pipefail` 与 `head -n 10` 组合引发的 141 退出码**：如果 `sort` 输出超过管道缓冲区大小（Linux 上通常为 64 KB）且 `head -n 10` 提前关闭读端，内核会向 `sort` 发送 `SIGPIPE` 信号使其以退出码 `141`（`128 + 13`）终止。在开启 `set -o pipefail` 的脚本中，这会导致整条管道被判定为失败！若只需截取 Top-N，可在 `awk` 侧或配合 `PIPESTATUS` 显式区分 141，也可以直接检查前序命令的退出码数组。

## 管道失败传播：`pipefail` 与 `PIPESTATUS`

默认情况下，`cmd1 | cmd2 | cmd3` 的 `$?` 只反映 `cmd3` 的退出状态。如果上游 `mysqldump` 因为密码错误或磁盘满而崩溃，下游 `gzip` 依然会顺利压缩一段空流并返回 `0`，导致备份系统误以为“备份成功”，直到真正需要恢复数据时才发现归档包只有 20 字节。

开启 `set -o pipefail` 后，只要管道中任意阶段非零退出，整条管道就会返回最右侧那个失败命令的退出码。当需要精确定位究竟是哪个阶段失败、以及失败原因是不是可接受的退出码（例如 `grep` 未匹配到任何行返回 `1`，而真正的文件读取错误返回 `2`）时，可以立即捕获 Bash 内置数组 `PIPESTATUS`：

```bash
#!/usr/bin/env bash
set -Eeuo pipefail

# 临时关闭 errexit 以便自行检查各阶段状态码，注意 PIPESTATUS 必须在下一条命令前立即复制
set +e
gzip -dc /var/log/nginx/access.log.1.gz \
  | grep -E '" 50[0-9] ' \
  | wc -l
pipe_rc=("${PIPESTATUS[@]}")
set -e

decompress_rc="${pipe_rc[0]}"
grep_rc="${pipe_rc[1]}"
wc_rc="${pipe_rc[2]}"

if (( decompress_rc != 0 )); then
  printf '日志解压失败，退出码=%d\n' "$decompress_rc" >&2
  exit 1
fi

if (( grep_rc > 1 )); then
  printf 'grep 执行发生语法或 IO 错误，退出码=%d\n' "$grep_rc" >&2
  exit 1
fi

if (( wc_rc != 0 )); then
  printf '计数阶段失败，退出码=%d\n' "$wc_rc" >&2
  exit 1
fi
```

切记 `PIPESTATUS` 是易失变量，任何紧随其后的命令（甚至 `echo` 或 `if` 判断）都会立刻覆盖它，因此捕获模式必须固定为 `statuses=("${PIPESTATUS[@]}")`。另一个常见重定向错误是在同一条命令里同时读写同一个文件，例如 `sort data.txt > data.txt`——因为 Shell 在启动 `sort` 之前就会先打开并截断 `data.txt` 为 0 字节，最终把原始数据彻底清空！原地修改必须写入临时文件再原子替换，或使用工具自身的 `-o` 选项（如 `sort -o data.txt data.txt`）。
