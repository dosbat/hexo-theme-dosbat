## 先掌握引用规则

单引号保留原样，双引号允许变量展开并保留参数边界。赋值的等号两侧不加空格。调用命令时引用可能含空格的变量。

~~~bash
file='daily report.txt'
printf '%s\n' "$file"
printf '%s\n' "${LOG_DIR:-./logs}"
printf '%s\n' "${file%.txt}"
~~~

默认值展开 `:-` 同时处理未定义和空字符串，去掉冒号后只处理未定义。上例第三行去掉 `.txt` 后缀。使用 `printf '%s\n' "$value"` 可以安全打印以连字符开头或含百分号的值。

## 用数组组合参数

~~~bash
args=(-n -- 'disk full' 'server log.txt')
grep "${args[@]}"
~~~

Bash 数组保留每个参数的边界。上例的 `--` 结束选项解析。不要把用户输入拼成字符串交给 `eval`。
