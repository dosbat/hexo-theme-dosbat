## 使用显式路径和可诊断的输出

将脚本保存为 `report.sh`。传入日志路径后，脚本输出时间戳与行数，并将检查失败的原因写入 `stderr`。

~~~bash
#!/usr/bin/env bash
set -u
logfile=${1:?pass an absolute log path}
if [[ ! -f "$logfile" || ! -r "$logfile" ]]; then
  printf 'unreadable file: %s\n' "$logfile" >&2
  exit 1
fi
lines="$(wc -l < "$logfile")" || exit 1
stamp="$(date '+%Y-%m-%dT%H:%M:%S%z')" || exit 1
printf '%s lines=%s\n' "$stamp" "$lines"
~~~

先用实际文件手动执行。确认 `bash` 路径与脚本路径后，再用 `crontab -e` 增加任务。

~~~cron
PATH=/usr/local/bin:/usr/bin:/bin
0 4 * * 1-5 /bin/bash /home/ops/report.sh /home/ops/app.log >> /home/ops/report.log 2>&1
~~~

示例在调度器时区的工作日 04:00 运行。替换路径，并确认运行账户有读写权限。预期日志缺失时，依次检查 Cron 是否启动、时区、权限、脚本退出码和实际环境变量。长任务可能重叠，启用前应确定互斥策略。
