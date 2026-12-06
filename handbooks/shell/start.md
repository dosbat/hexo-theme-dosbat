## 用 Bash 执行脚本

把下例保存为 `greet.sh`，运行 `bash greet.sh "Ops Team"`。Bash 脚本用 `bash` 启动。直接执行时需有执行权限并且首行指定正确的解释器。

~~~bash
#!/usr/bin/env bash
if [ "$#" -ne 1 ]; then
  printf 'Usage: %s NAME\n' "$0" >&2
  exit 2
fi
printf 'Hello, %s\n' "$1"
~~~

`$0` 是调用名，`$#` 是参数个数，`$1` 是首个参数，`"$@"` 逐个保留所有实参。用 `bash -n greet.sh` 检查语法，执行后立即打印 `printf '%s\n' "$?"` 查看退出码。

## 选择兼容范围

数组、`[[ ]]` 和 `pipefail` 是 Bash 语法。需要用 POSIX `sh` 时，采用 `[ ]`、`case` 和 POSIX 工具选项。Windows 可以在 WSL 或 Git Bash 中练习。脚本提示解释器不存在时也要检查文件是否用了 `CRLF`。
