## 保留管道里各程序的退出码

先生成一份练习日志。`PIPESTATUS` 必须在管道之后立刻复制，因为后续命令也会更新它。这里用 `if` 条件容纳非零退出码，便于逐段诊断。

~~~bash
set -o pipefail
printf 'INFO boot\nERROR missing disk\n' > demo.log
if grep -F ERROR demo.log | sort > errors.txt; then
  stages=("${PIPESTATUS[@]}")
else
  stages=("${PIPESTATUS[@]}")
fi
printf 'grep=%s sort=%s\n' "${stages[0]}" "${stages[1]}"
if (( stages[0] > 1 || stages[1] != 0 )); then
  exit 1
fi
~~~

## 验证三种结果

正常输入预期两段都为 0。去掉 `ERROR` 行可看到 `grep=1`、`sort=0`，属于正常的空匹配。改成读取不存在的文件会触发失败。这个例子直接写练习文件；生产任务若要保留旧输出，可配合「生成并安全替换巡检报告」章节的临时文件策略。
