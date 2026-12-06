## 管理脚本自己创建的任务

~~~bash
#!/usr/bin/env bash
(sleep 1; exit 0) &
ok_pid=$!
(sleep 1; exit 3) &
fail_pid=$!

status=0
for pid in "$ok_pid" "$fail_pid"; do
  if wait "$pid"; then
    printf '%s ok\n' "$pid"
  else
    code=$?
    printf '%s failed (%s)\n' "$pid" "$code" >&2
    status=1
  fi
done
exit "$status"
~~~

两个任务通常在相近时间结束，脚本应整体返回 1。启动任务后立即保存 `$!`，防止它被后续任务覆盖。用 `if wait` 收集失败状态，使脚本能继续等待其他任务。

## 交互与自动化

`jobs`、`fg`、`bg` 用于当前交互 Shell 的作业控制。脚本中用 `PID` 管理自己启动的子进程。遍历大量任务时设并发上限，并为脚本退出时仍运行的任务设计清理逻辑。
