## 命令行接口设计原则与退出码规范

当一个 Shell 脚本从“自己跑一次的临时工具”演变为团队共用的 CLI 命令时，最影响使用体验与自动化集成可靠性的往往不是核心业务逻辑，而是参数解析的健壮性：

- 必须支持 `-h` / `--help` 并以退出码 `0` 输出清晰的用法说明到 stdout（注意：主动请求帮助是正常成功执行，返回 `0`；参数错误触发用法提示时则应输出到 stderr 并返回 `2`）。
- 必须严格区分**开关型选项**（如 `-v`、`--dry-run`）、**带值选项**（如 `-o file`、`--output=file`）以及**位置参数**，并支持 `--` 显式终结选项解析。
- 必须在执行任何破坏性变更之前完成所有参数合法性检查（必需参数、互斥选项、取值枚举、文件存在性），避免做到一半才因为参数错误中断留下脏状态。

## POSIX `getopts` 标准短选项解析

Bash 与所有 POSIX `sh` 都内建了 `getopts`（注意末尾带 `s`，切勿与外部命令 `getopt` 混淆）。它原生支持短选项合并（如 `-vd` 等价于 `-v -d`）以及紧贴参数（如 `-oout.log` 等价于 `-o out.log`），是编写纯短选项工具最轻量可靠的方案。

`getopts` 的选项字符串格式有两个关键符号：

1. **字母后的冒号 `:`**：表示该选项必须附带一个参数值（例如 `o:` 表示 `-o <value>`），解析到的值存放在内置变量 `OPTARG` 中。
2. **字符串最开头的冒号 `:`**（例如 `:o:t:vh`）：开启**静默错误处理模式（Silent Error Reporting）**。这是生产脚本**必须开启**的模式——关闭时 `getopts` 会直接向终端打印晦涩的英文默认报错；开启后，`getopts` 会把未知选项统一赋给变量 `?`、把缺少参数值的选项赋给 `:`，同时把出错的选项字母放在 `OPTARG` 中，让你输出格式统一、语言一致的中文错误提示。

```bash
#!/usr/bin/env bash
set -Eeuo pipefail

readonly SCRIPT_NAME="$(basename -- "$0")"

output_file=""
timeout_sec=30
verbose=0
dry_run=0

usage() {
  cat <<EOF
用法: ${SCRIPT_NAME} [选项] <source_dir> [target_dir]

选项:
  -o <file>   指定输出报告文件路径（必需）
  -t <sec>    超时时间（秒，默认: ${timeout_sec}）
  -n          演练模式（Dry-run），仅打印将执行的操作
  -v          输出详细调试日志
  -h          显示此帮助信息并退出

示例:
  ${SCRIPT_NAME} -o /tmp/audit.json -t 60 -v /var/log/app
EOF
}

# 注意开头的 ":" 开启静默错误模式
while getopts ":o:t:nvh" opt; do
  case "$opt" in
    o)
      output_file="$OPTARG"
      ;;
    t)
      if [[ ! "$OPTARG" =~ ^[1-9][0-9]*$ ]]; then
        printf '错误: -t 需要正整数秒数，收到 "%s"\n' "$OPTARG" >&2
        exit 2
      fi
      timeout_sec="$OPTARG"
      ;;
    n)
      dry_run=1
      ;;
    v)
      verbose=1
      ;;
    h)
      usage
      exit 0
      ;;
    :)
      printf '错误: 选项 -%s 缺少必需参数值\n' "$OPTARG" >&2
      usage >&2
      exit 2
      ;;
    \?)
      printf '错误: 未知选项 -%s\n' "$OPTARG" >&2
      usage >&2
      exit 2
      ;;
  esac
done

# 弹出所有已消费的选项参数，使 $1 重新指向第一个位置参数
shift $((OPTIND - 1))

if [[ -z "$output_file" ]]; then
  printf '错误: 必须通过 -o 指定输出文件路径\n' >&2
  exit 2
fi

if [[ $# -lt 1 ]]; then
  printf '错误: 缺少必需的位置参数 <source_dir>\n' >&2
  usage >&2
  exit 2
fi

source_dir="$1"
target_dir="${2:-/var/backups}"
printf 'output=%s timeout=%s dry_run=%s verbose=%s src=%s dst=%s\n' \
  "$output_file" "$timeout_sec" "$dry_run" "$verbose" "$source_dir" "$target_dir"
```

使用 `getopts` 时有两个常见坑点：

- **在函数内部重复调用 `getopts` 必须重置 `local OPTIND=1`**：`OPTIND` 记录当前解析到的参数索引，默认是全局变量；若一个脚本里有两个函数先后调用 `getopts` 且未重置 `OPTIND=1`，第二次调用会直接跳过参数解析！
- **如果选项缺少参数且紧跟着另一个选项**：例如执行 `script.sh -o -v /data`，`getopts` 会把 `-v` 当作 `-o` 的值赋给 `OPTARG`！因此在校验 `-o` 等带值选项时，对于不允许以 `-` 开头的值可以增加防御检查，或提醒用户显式避免遗漏值。

## 短选项与长选项解析方案选型对比

标准 POSIX `getopts` 最大的局限是不原生支持 `--output=file`、`--dry-run`、`--help` 这类 GNU 风格长选项。在跨平台（Linux + macOS）生产工程中，常见三种方案各有取舍：

| 方案 | 支持短选项合并 (`-vn`) | 支持长选项 (`--dry-run`) | Linux / macOS 跨平台兼容性 | 推荐场景 |
| --- | --- | --- | --- | --- |
| 内建 `getopts` | 是 | 否（仅靠 `-:` 技巧较晦涩） | 极佳（POSIX 标准） | 简单内部脚本、只需短选项的 POSIX 工具 |
| 外部 `getopt` (`util-linux`) | 是 | 是 | **差**（macOS 自带 BSD `getopt` 不支持 `-l` 与引号保真） | 仅锁定 GNU/Linux 环境时可用，跨平台慎用 |
| 纯 Bash `while [[ $# -gt 0 ]]` + `case` | 需少量手工处理或单独解析 | 完整支持 `--opt val` 与 `--opt=val` | **极佳**（零外部依赖，Linux/macOS 行为完全一致） | 中大型 CLI、运维发布工具、团队公共脚本 |

## 纯 Bash 长短选项混合解析与互斥校验模板

下面是一份经过生产验证的纯 Bash 长短选项解析模板，同时支持 `--output=file`、`--output file`、`-o file`、`--dry-run`、`-n`、`--` 终结符，以及互斥参数校验（例如 `--json` 与 `--table` 不能同时指定）：

```bash
#!/usr/bin/env bash
set -Eeuo pipefail

readonly SCRIPT_NAME="$(basename -- "$0")"

output_file=""
format="text"
dry_run=0
force=0
positional_args=()

die_usage() {
  printf '错误: %s\n\n' "$1" >&2
  usage >&2
  exit 2
}

usage() {
  cat <<EOF
用法: ${SCRIPT_NAME} [选项] [--] <target...>

选项:
  -o, --output <file>   写入结果文件路径
      --json            以 JSON 格式输出（与 --table 互斥）
      --table           以表格格式输出（与 --json 互斥）
  -n, --dry-run         仅预演，不执行实际写入（与 --force 互斥）
  -f, --force           强制覆盖已有目标
  -h, --help            显示帮助并退出
EOF
}

require_opt_arg() {
  local opt_name="$1"
  local remaining="$2"
  if (( remaining < 2 )); then
    die_usage "选项 ${opt_name} 必须提供参数值"
  fi
}

format_explicit=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    -o|--output)
      require_opt_arg "$1" "$#"
      output_file="$2"
      shift 2
      ;;
    --output=*)
      output_file="${1#*=}"
      [[ -n "$output_file" ]] || die_usage "选项 --output 的值不能为空"
      shift
      ;;
    --json)
      [[ -z "$format_explicit" || "$format_explicit" == "json" ]] \
        || die_usage "--json 与 --${format_explicit} 互斥，不能同时指定"
      format="json"
      format_explicit="json"
      shift
      ;;
    --table)
      [[ -z "$format_explicit" || "$format_explicit" == "table" ]] \
        || die_usage "--table 与 --${format_explicit} 互斥，不能同时指定"
      format="table"
      format_explicit="table"
      shift
      ;;
    -n|--dry-run)
      dry_run=1
      shift
      ;;
    -f|--force)
      force=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    --)
      shift
      # 剩余参数全部保留为位置参数，不再按选项解析
      positional_args+=("$@")
      break
      ;;
    -*)
      die_usage "无法识别的选项: $1"
      ;;
    *)
      # 允许选项与位置参数交错出现（如 tool app1 --dry-run app2）
      positional_args+=("$1")
      shift
      ;;
  esac
done

# 跨选项语义冲突校验
if (( dry_run == 1 && force == 1 )); then
  die_usage "--dry-run 与 --force 语义冲突，不能同时开启"
fi

if (( ${#positional_args[@]} == 0 )); then
  die_usage "至少需要提供一个 <target> 位置参数"
fi

printf 'format=%s output=%s dry_run=%d force=%d targets=[%s]\n' \
  "$format" "${output_file:-<stdout>}" "$dry_run" "$force" "${positional_args[*]}"
```

注意上述解析循环中处理位置参数的一个高阶优势：**允许选项出现在位置参数之后**（例如 `deploy.sh api-service --dry-run`），而传统 POSIX `getopts` 一旦遇到第一个非选项参数就会立即停止解析，把后面的 `--dry-run` 误当成普通位置参数。同时，当用户确实需要传入以 `-` 开头的目标名时，只需写 `deploy.sh -- -weird-target`，`--` 分支就会把后续参数安全收入 `positional_args` 数组。
