## 查找并读取日志

~~~bash
#!/usr/bin/env bash
if [[ ! -d ./logs ]]; then
  printf 'missing ./logs\n' >&2
  exit 1
fi
find ./logs -type f -name '*.log' -exec wc -l {} +
~~~

`find` 的模式用引号交给 `find` 处理，`-exec` 保留文件名边界，避免使用 `for file in $(find ...)` 拆散文件名。需要自行处理路径时，使用 `NUL` 分隔的输入，并核对读取与生产端各自的失败状态。

## 创建并清理临时文件

~~~bash
tmp="$(mktemp)" || exit 1
trap 'rm -f -- "$tmp"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
printf '%s\n' 'run started' > "$tmp" || exit 1
cat -- "$tmp"
~~~

`set -e` 在条件、某些管道和逻辑列表中有例外。对创建目录、写入结果等关键操作检查返回码。排错时可用 `bash -x`，但会显示展开后的命令与参数。
