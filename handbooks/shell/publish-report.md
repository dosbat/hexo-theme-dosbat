## 在练习目录运行

把下面内容保存为 `make-report.sh`。准备 `app.log` 后执行 `bash make-report.sh app.log report.txt`。两个路径必须指向不同文件，输出目录需已存在。

~~~bash
#!/usr/bin/env bash
if [[ $# -ne 2 ]]; then
  printf 'Usage: %s LOG REPORT\n' "$0" >&2
  exit 2
fi

log=$1
report=$2
if [[ ! -f "$log" || "$log" -ef "$report" || -d "$report" ]]; then
  printf '%s\n' 'Use a regular input file and a separate report file' >&2
  exit 2
fi

tmp="$(mktemp -- "${report}.tmp.XXXXXX")" || exit 1
trap 'rm -f -- "$tmp"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

if ! awk '$1 == "ERROR" { errors++ }
           END { printf "lines=%d errors=%d\n", NR, errors }' < "$log" > "$tmp"; then
  printf '%s\n' 'Could not generate report' >&2
  exit 1
fi
mv -f -- "$tmp" "$report"
~~~

## 验证失败时保留旧报告

如果日志有 2 行且一行以 `ERROR` 开头，报告应为 `lines=2 errors=1`。先生成一份报告，再传入不存在的日志，检查旧报告仍可读取。临时文件与目标放在同目录，正常本地文件系统可用重命名替换完整报告。示例采用 GNU 工具参数，部署到定时任务前确认目标系统支持这些选项。
