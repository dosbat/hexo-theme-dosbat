## 按路径检查可读性

~~~bash
#!/usr/bin/env bash
check_file() {
  if [[ -f "$1" && -r "$1" ]]; then
    printf 'OK %s\n' "$1"
    return 0
  fi
  printf 'missing or unreadable: %s\n' "$1" >&2
  return 1
}

status=0
for file in "$@"; do
  check_file "$file" || status=1
done
exit "$status"
~~~

传入多个文件时每个都会检查；只要有一个不可读，最终状态为 1。函数的 `return` 表示状态，调用者若需用命令替换获得数据，可以把数据写到 `stdout`，诊断发往 `stderr`。

## 何时用 case

当参数取值有限时，用 `case` 分支处理 `start`、`stop`、`status` 等字面值，把未知参数归到 `*`，打印用法并返回 2。Bash 的 `[[ ]]` 支持模式匹配，变量作为字面量比较时要引用模式右侧。
