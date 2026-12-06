## 验证参数解析脚本

将「命令行选项与用法提示」里的脚本保存为 `show-lines.sh`，并在同一目录运行下面的测试。脚本构建自己的临时文件，执行结束后清理。

~~~bash
set -eu
script=./show-lines.sh
bash -n "$script"
fixture=$(mktemp)
trap 'rm -f -- "$fixture"' EXIT
printf 'first\nsecond\n' > "$fixture"
output=$(bash "$script" -n 1 "$fixture")
if [[ "$output" != first ]]; then
  printf 'unexpected output: %s\n' "$output" >&2
  exit 1
fi
status=0
bash "$script" -n 0 "$fixture" >/dev/null 2>&1 || status=$?
if [[ "$status" != 2 ]]; then
  printf 'expected exit 2, got %s\n' "$status" >&2
  exit 1
fi
printf '%s\n' 'Tests passed'
~~~

## 让失败可以被自动发现

添加包含空格的路径、无法读取的文件和空输入三类用例。对可移植脚本，用 `sh -n` 和实际部署的解释器运行测试。脚本投入计划任务前，再用任务账户和最小环境做一次演练，确认错误输出进入日志。
