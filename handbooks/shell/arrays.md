## 从数组筛选文件名

~~~bash
files=('daily report.log' 'config.yml' 'db.log')
logs=()
for name in "${files[@]}"; do
  case "$name" in
    *.log) logs+=("$name") ;;
  esac
done
printf 'Matched %s files\n' "${#logs[@]}"
printf '[%s]\n' "${logs[@]}"
~~~

预期匹配两项，并完整保留带空格的第一项。数组是 Bash 特性，POSIX `sh` 中可用 `"$@"` 表示位置参数序列。关联数组需要 Bash 4 或更高版本，部署前检查 `bash --version`。

## glob 和正则如何区分

`case` 中的 `*.log` 是 shell 模式。`[[ ... =~ ... ]]` 使用扩展正则，例如 `[[ $code =~ ^[0-9]{3}$ ]]` 验证三位状态码。把整个正则右侧引用起来会按字面量处理；可将模式存入变量，再把该变量作为右侧。
