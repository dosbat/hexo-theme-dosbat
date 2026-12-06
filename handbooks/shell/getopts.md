## 使用 getopts 解析选项

保存为 `show-lines.sh`。运行 `bash show-lines.sh -n 3 app.log` 打印前三行，`-h` 显示用法，额外的位置参数会被拒绝。输入文件以连字符开头时，可以传相对路径 `./-log`。

~~~bash
#!/usr/bin/env bash
usage() { printf 'Usage: %s [-n LINES] FILE\n' "$0"; }
lines=10
while getopts ':n:h' option; do
  case "$option" in
    n) lines=$OPTARG ;;
    h) usage; exit 0 ;;
    :) printf 'Missing value for -%s\n' "$OPTARG" >&2; exit 2 ;;
    \?) printf 'Unknown option -%s\n' "$OPTARG" >&2; exit 2 ;;
  esac
done
shift "$((OPTIND - 1))"
if [[ $# -ne 1 || ! $lines =~ ^[1-9][0-9]*$ ]]; then
  usage >&2
  exit 2
fi
head -n "$lines" < "$1"
~~~

## 验证行为

试用 `-n 0`、未知选项和缺少文件名的输入，检查退出码为 2。短选项交给 `getopts`。若在同一 Shell 中重复解析独立的参数列表，先将 `OPTIND` 重置为 1。
