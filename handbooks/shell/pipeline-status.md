## 管道失败为什么最难定位？

单条命令失败时，`$?` 直接告诉你谁错了；但生产运维脚本的核心往往是 3 到 6 级串联的长管道（例如 `curl | gzip -dc | grep | awk | sort | tee`）。当整条管道在 `set -o pipefail` 下突然以退出码 `1`、`2` 或 `141` 崩溃时，排查常面临三大盲区：

1. **只知道“管道失败了”，不知道死在究竟哪一段**：`pipefail` 只把最右侧那个非零退出码汇总到 `$?`，如果管道里同时有 `grep`、`awk` 和 `gzip`，仅看 `$?` 无法判断究竟是网络断了、压缩包损坏了，还是仅仅没有匹配到任何日志行。
2. **语义正常但退出码非零的“伪失败”**：`grep` 没有匹配到目标行时返回 `1`（真正的 IO/正则错误才返回 `2`）；`diff` 发现文件有差异返回 `1`；在 `set -e` + `pipefail` 组合下，一次风平浪静的“今日零 5xx 报错”巡检反而会让脚本误报故障！
3. **短尾消费触发 `SIGPIPE`（141）风暴**：上游生产大量数据，下游 `head -n 10` 或 `grep -q` 读到想要的结果后立即关闭读端退出，内核随即向上游发送 `SIGPIPE` 信号。上游进程被杀死并返回 `141`（`128 + 13`），在 `pipefail` 下把原本完美的查询判为失败！

![Shell 文件描述符、重定向顺序与 pipefail 退出码传播](/manual-assets/diagrams/shell-streams-redirection.svg)

## 精准捕获全链路退出码：`PIPESTATUS` 实战模式

Bash 在每条前台管道执行完毕后，都会立即填充内置数组 **`PIPESTATUS`**，下标 `0, 1, 2, ...` 一一对应管道从左到右每个阶段的退出码。

使用 `PIPESTATUS` 有一条绝对不能违反的铁律：**必须在管道结束后的第一条语句里立刻完整拷贝到普通数组 `statuses=("${PIPESTATUS[@]}")`**！因为哪怕中间只插了一句 `echo` 或 `[[ ... ]]`，`PIPESTATUS` 都会被这条新命令覆盖成只剩 `[0]=0` 的单元素数组。

下面是一个兼顾 `set -e` 安全与分段诊断的通用管道检查模式：

```bash
#!/usr/bin/env bash
set -Eeuo pipefail

archive_log="${1:?请提供 .gz 日志路径}"
pattern="${2:-ERROR}"

# 定义可读的阶段名称，便于告警直接指出故障环节
stages=("gzip-decompress" "grep-filter" "awk-aggregate" "sort-top")

# 临时关闭 errexit，防止 grep 无匹配(1)或某段出错前就退出而丢失 PIPESTATUS
set +e
gzip -dc -- "$archive_log" \
  | LC_ALL=C grep -E -- "$pattern" \
  | awk '{ counts[$1]++ } END { for (k in counts) printf "%8d %s\n", counts[k], k }' \
  | LC_ALL=C sort -rn
statuses=("${PIPESTATUS[@]}")
set -e

# 逐阶段按业务契约校验退出码
rc_gzip="${statuses[0]}"
rc_grep="${statuses[1]}"
rc_awk="${statuses[2]}"
rc_sort="${statuses[3]}"

if (( rc_gzip != 0 )); then
  printf '[ERROR] 阶段 0 (%s) 失败，退出码=%d（归档可能损坏或不可读）\n' "${stages[0]}" "$rc_gzip" >&2
  exit 1
fi

# 精准区分 grep 的 0(命中) / 1(无命中，正常) / >=2(语法或读取异常)
if (( rc_grep > 1 )); then
  printf '[ERROR] 阶段 1 (%s) 发生运行异常，退出码=%d\n' "${stages[1]}" "$rc_grep" >&2
  exit 1
fi

if (( rc_awk != 0 || rc_sort != 0 )); then
  printf '[ERROR] 下游聚合阶段失败: awk=%d sort=%d\n' "$rc_awk" "$rc_sort" >&2
  exit 1
fi

if (( rc_grep == 1 )); then
  printf '[INFO] 扫描完成：未发现匹配模式 "%s" 的日志记录\n' "$pattern" >&2
fi
```

## 破解 `SIGPIPE`（141）与 `pipefail` 的经典冲突

在开启 `set -o pipefail` 后，下面这行极其常见的写法会随输入体积大小呈现“时好时坏”的幽灵故障：

```bash
# 当 access.log 小于 64KB（管道内核缓冲区）时：cat 写完退出返回 0，整条管道成功；
# 当 access.log 大于 64KB 时：head 读完 5 行退出，cat 收到 SIGPIPE 返回 141，整条管道失败！
set -o pipefail
cat /var/log/nginx/access.log | head -n 5
```

面对 `SIGPIPE`（141）引发的误报，生产上有四种清晰的对策，按推荐优先级排列：

| 场景 | 推荐解法 | 示例写法 |
| --- | --- | --- |
| 只是检查是否存在某内容 | 避免 `cmd \| grep -q`，改用单命令或让 `awk` 消费/精准退出 | `grep -q 'READY' "$file"`（不经管道）；必须用管道时检查 `PIPESTATUS` |
| 只需要前 N 条结果 | 用 `awk` 内置计数替代上游无界输出，或让下游排空流 | `awk 'NR<=5 { print }'`（若文件不大）或直接把文件传给 `head -n 5 "$file"` |
| 上游本身是大流（如 `zcat`/`tar -t`） | 用 `PIPESTATUS` 显式允许上游退出码为 `0` 或 `141` | `(( st[0] == 0 || st[0] == 141 ))` |
| 仅需获取首行/首个匹配且源命令受控 | 在局部关闭 `pipefail` 或用 `\|\| [[ $? -eq 141 ]]` 包装上游 | `{ zcat "$f" \|\| [[ $? -eq 141 ]]; } \| head -n 5` |

注意最后一个写法：`{ zcat "$f" || [[ $? -eq 141 ]]; } | head -n 5` 的精妙之处在于——**只豁免上游的 `141`（`SIGPIPE`），如果 `zcat` 因为压缩包损坏返回 `1` 或 `2`，依然会如实向 `pipefail` 报错**，绝不会像盲目写 `|| true` 那样把真正的 I/O 故障也一并吞掉！

## `set -x` 增强追踪（`PS4`）与 `tee` 中间快照留档

当一条复杂管道产生的数据结果不对（例如行数突然归零或字段错位），肉眼盯代码往往效率很低。Bash 提供了两个低成本、零代码侵入的高阶诊断手段：

### 1. 定制 `PS4` 与独立追踪 FD（`BASH_XTRACEFD`）

普通的 `set -x` 只打印 `+ cmd`，既看不到行号和函数名，还会把调试追踪直接混入 stderr 污染正常错误流。从 Bash 4.1 起，可以通过 `PS4` 注入时间戳、文件名、行号与函数名，并通过 `BASH_XTRACEFD` 把追踪日志定向到独立文件：

```bash
#!/usr/bin/env bash
set -Eeuo pipefail

# 开启可选调试模式：运行时传入 TRACE=1 ./pipeline.sh 即可自动记录完整执行轨迹
if [[ "${TRACE:-0}" == "1" ]]; then
  exec 4>/tmp/pipeline-trace.$$.log
  export BASH_XTRACEFD=4
  # 注意用单引号延迟求值，确保每执行一行命令都动态读取当前行号与函数名
  export PS4='+ [$(date "+%H:%M:%S")] [${BASH_SOURCE[0]##*/}:${LINENO}:${FUNCNAME[0]:-main}] '
  set -x
fi
```

### 2. 用 `tee` 旁路截取管道任意中间阶段的数据

怀疑管道第 2 段和第 3 段之间数据被滤空时，无需拆散整条管道，直接在两段之间插入 `tee /tmp/stage-N.out`（或输出到 stderr `tee /dev/stderr`）即可无损“搭桥抓包”：

```bash
#!/usr/bin/env bash
set -Eeuo pipefail

debug_dir="$(mktemp -d "${TMPDIR:-/tmp}/pipe-diag.XXXXXX")"
printf '[DIAG] 中间阶段快照目录: %s\n' "$debug_dir" >&2

# 在关键节点插入 tee 捕获原始中间流，同时不中断后续处理
gzip -dc /var/log/nginx/access.log.1.gz \
  | tee "${debug_dir}/01-raw.log" \
  | LC_ALL=C grep -E '" 5[0-9]{2} ' \
  | tee "${debug_dir}/02-5xx.log" \
  | awk '{ print $7 }' \
  | tee "${debug_dir}/03-paths.log" \
  | LC_ALL=C sort \
  | uniq -c \
  | LC_ALL=C sort -rn \
  | head -n 10

# 迅速统计每个阶段的行数衰减，一眼定位数据在哪一段被误过滤
wc -l "${debug_dir}"/0*.log >&2
```

这套“阶段快照 + `wc -l` 漏斗统计”方法在处理复杂日志清洗、ETL 脚本和配置文件转换管道时极为高效：哪个阶段行数从几万突然跌成 0，问题就精准锁定在紧邻其前的那一个过滤步骤。

## 封装可复用的管道断言函数与进程替换状态校验

在包含多条关键数据管道的大型运维脚本中，反复手写 `if (( statuses[0] != 0 )) ...` 容易遗漏或写错下标。可以抽象一个轻量级的 `assert_pipeline` 辅助函数，统一输出每个阶段的退出码向量，方便日志检索与监控告警接入：

```bash
#!/usr/bin/env bash
set -Eeuo pipefail

# 用法: assert_pipeline "管道名称" "允许退出码规则(如 0,0|1,0)" "${statuses[@]}"
assert_pipeline() {
  local label="$1"
  local rules_csv="$2"
  shift 2
  local actual=("$@")
  local IFS=','
  read -r -a rules <<< "$rules_csv"

  local i allowed matched code
  for (( i = 0; i < ${#actual[@]}; i++ )); do
    local rule="${rules[$i]:-0}"
    matched=0
    local IFS='|'
    for allowed in $rule; do
      if (( actual[i] == allowed )); then
        matched=1
        break
      fi
    done
    if (( matched == 0 )); then
      printf '[ERROR] 管道 "%s" 失败: 阶段[%d] 退出码=%d (允许: %s) 全链路=[%s]\n' \
        "$label" "$i" "${actual[$i]}" "$rule" "${actual[*]}" >&2
      return 1
    fi
  done
}

set +e
gzip -dc -- /var/log/nginx/access.log.1.gz \
  | LC_ALL=C grep -E '" 5[0-9]{2} ' \
  | head -n 20
st=("${PIPESTATUS[@]}")
set -e

# 阶段 0(gzip) 允许 0 或 141(SIGPIPE)；阶段 1(grep) 允许 0/1/141；阶段 2(head) 必须为 0
assert_pipeline "top-5xx-sample" "0|141,0|1|141,0" "${st[@]}"
```

最后需要注意一个常被忽视的盲区：**进程替换 `< <(upstream_cmd)` 不会写入 `PIPESTATUS`，也不会自动触发 `set -o pipefail`**！在 Bash 4.4+ 中，每次启动进程替换后，该子进程的 PID 会立即被记录在 `$!` 中，因此对关键数据源应先保存 `upstream_pid=$!`，待循环结束后再调用 `wait "$upstream_pid"` 核验上游是否真正成功退出，做到全链路无盲区。
