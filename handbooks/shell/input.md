## 在当前 Shell 中更新计数

下面的输入故意让末行缺少换行。用 `IFS=` 和 `read -r` 保留行内容。通过输入重定向运行循环，可在循环后读取 `count`。

~~~bash
printf '%s\n%s' 'first line' 'final line' > sample.txt
count=0
while IFS= read -r line || [[ -n $line ]]; do
  printf '[%s]\n' "$line"
  count=$((count + 1))
done < sample.txt
printf 'count=%s\n' "$count"
~~~

预期输出两行内容及 `count=2`。常见误写是 `cat sample.txt | while ...`，Bash 的管道通常让循环在子 Shell 中运行，外层 `count` 仍旧不变。

## 练习

把文件换成空文件、只含一个空行的文件和带反斜杠的文本，比较输出。若生产端是外部命令，先确认它的退出状态，再消费结果；进程替换本身不会把生产端的失败变成循环的失败。
