## 写一个能用 sh 执行的版本

~~~sh
#!/bin/sh
if [ "$#" -eq 0 ]; then
  printf '%s\n' 'supply one or more names' >&2
  exit 2
fi
for name do
  case "$name" in
    *.log) printf '%s\n' "$name" ;;
  esac
done
~~~

使用 `sh list-logs.sh "app report.log" config.json`，预期只输出带空格的日志名。保留 `[ ]` 两侧空格，并给变量加引号。POSIX 脚本避免 Bash 数组、`[[ ]]`、进程替换和 `here-string`。

## 同时检查外部工具

Linux 和 macOS 上常见的 `sed`、`date`、`stat` 来自不同实现，选项不一定通用。脚本依赖扩展时写明操作系统或所需工具。先用 `sh -n` 检查语法，再在目标系统的实际解释器执行；只在 Bash 的 POSIX 模式下测试无法覆盖所有目标行为。
