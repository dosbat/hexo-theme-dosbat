## 定时任务的典型生产故障与架构设计

在交互式终端里跑得顺风顺水的巡检或报告脚本，一旦放进 `crontab` 往往会立刻罢工，或者在数周后酿成隐蔽事故：

- **环境极度精简**：`cron` 默认只提供 `PATH=/usr/bin:/bin`（不含 `/usr/local/bin`、`/opt/homebrew/bin`、NVM/Pyenv/Go 工具路径），不加载 `~/.bashrc` 或 `/etc/profile`，`LANG`/`LC_ALL` 可能退化为 `C`。
- **任务重叠雪崩**：如果某个每 5 分钟跑一次的日志分析任务因磁盘 I/O 抖动耗时超过 5 分钟，下一轮 `cron` 仍会按时拉起新实例，多个进程互相争抢 I/O 和写同一个输出文件，迅速拖垮整台机器。
- **静默失败与日志失踪**：没有正确重定向输出时，`cron` 会尝试通过本地 MTA 发送邮件；如果宿主机未配置邮件服务，报错信息就会被直接丢弃，故障发生数天无人察觉。

![Shell 子进程作用域隔离与 Cron 运行环境对照](/manual-assets/diagrams/shell-subshell-cron.svg)

因此，生产级定时脚本必须内置四大防护机制：**显式环境声明**、**`flock` 独占锁防重入**、**原子化报告落盘**、以及**结构化日志与状态告警**。

## 生产级日志巡检报告脚本完整实现

下面是一份可直接落地生产的每日/每小时 Nginx 异常巡检报告脚本。它通过 `flock -n` 在内核层持有文件锁防止任务重入，使用 `mktemp` + `mv` 保证报告文件原子替换，并自带完整的日志与异常退出追踪：

```bash
#!/usr/bin/env bash
set -Eeuo pipefail

# 1. 显式锁定安全且可预测的运行环境，不依赖外部 Cron 配置
export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
export LC_ALL=C
umask 027

readonly SCRIPT_NAME="$(basename -- "$0")"
readonly LOG_SOURCE="${LOG_SOURCE:-/var/log/nginx/access.log}"
readonly REPORT_DIR="${REPORT_DIR:-/var/reports/nginx}"
readonly LOCK_FILE="${LOCK_FILE:-/run/lock/nginx-hourly-report.lock}"
readonly ERROR_THRESHOLD="${ERROR_THRESHOLD:-100}"

TMP_REPORT=""

log() {
  local level="$1"; shift
  printf '%s [%s] [%s] [pid=%d] %s\n' \
    "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$level" "$SCRIPT_NAME" "$$" "$*" >&2
}

cleanup() {
  local rc=$?
  set +e
  if [[ -n "$TMP_REPORT" && -f "$TMP_REPORT" ]]; then
    rm -f -- "$TMP_REPORT"
  fi
  exit "$rc"
}
trap cleanup EXIT
trap 'log ERROR "第 ${LINENO} 行执行失败: ${BASH_COMMAND}"' ERR

# 2. 使用自定义 FD 9 加非阻塞独占锁，防止上一轮任务未结束导致并发踩踏
mkdir -p -- "$(dirname -- "$LOCK_FILE")" "$REPORT_DIR"
exec 9>"$LOCK_FILE"
if ! flock -n 9; then
  log WARN "已有相同巡检实例正在运行（锁文件: $LOCK_FILE），跳过本次调度"
  exit 0
fi

if [[ ! -r "$LOG_SOURCE" ]]; then
  log ERROR "无法读取源日志文件: $LOG_SOURCE"
  exit 1
fi

run_ts="$(date -u '+%Y%m%d-%H%M%S')"
target_file="${REPORT_DIR}/nginx-report-${run_ts}.txt"
latest_link="${REPORT_DIR}/latest.txt"

# 临时文件必须与目标文件位于同一挂载分区，确保后续 mv 为原子 rename 系统调用
TMP_REPORT="$(mktemp "${REPORT_DIR}/.nginx-report.XXXXXX")"

log INFO "开始分析日志: $LOG_SOURCE"

# 3. 单遍扫描生成聚合指标，避免多次读取大文件
awk '
  {
    total++
    code = $9
    if (code ~ /^2/) s2xx++
    else if (code ~ /^3/) s3xx++
    else if (code ~ /^4/) s4xx++
    else if (code ~ /^5/) {
      s5xx++
      path = $7
      sub(/\?.*$/, "", path)
      err_path[code " " path]++
    }
  }
  END {
    printf "Generated-At-UTC: %s\n", strftime("%Y-%m-%dT%H:%M:%SZ", systime(), 1)
    printf "Total-Requests:   %d\n", total + 0
    printf "HTTP-2xx:         %d\n", s2xx + 0
    printf "HTTP-3xx:         %d\n", s3xx + 0
    printf "HTTP-4xx:         %d\n", s4xx + 0
    printf "HTTP-5xx:         %d\n", s5xx + 0
    printf "\n--- Top 5xx Endpoints ---\n"
    for (k in err_path) {
      printf "%8d  %s\n", err_path[k], k
    }
  }
' "$LOG_SOURCE" > "$TMP_REPORT"

# 将 Top 5xx 明细按数量倒序整理（保留头部摘要区）
{
  sed -n '1,8p' "$TMP_REPORT"
  sed -n '9,$p' "$TMP_REPORT" | sort -rn | head -n 20
} > "${TMP_REPORT}.sorted"
mv -f -- "${TMP_REPORT}.sorted" "$TMP_REPORT"
chmod 0640 "$TMP_REPORT"

# 4. 原子发布报告并原子切换 latest 软链接
mv -f -- "$TMP_REPORT" "$target_file"
TMP_REPORT=""
ln -sfn -- "$(basename -- "$target_file")" "${latest_link}.tmp"
mv -fT -- "${latest_link}.tmp" "$latest_link"

# 5. 阈值检查与留存清理（保留最近 7 天报告）
err_5xx="$(awk '/^HTTP-5xx:/ { print $2 }' "$target_file")"
log INFO "报告已生成: $target_file (HTTP-5xx=${err_5xx})"

find "$REPORT_DIR" -maxdepth 1 -type f -name 'nginx-report-*.txt' -mtime +7 -delete

if (( 10#${err_5xx:-0} >= ERROR_THRESHOLD )); then
  log WARN "5xx 异常数 ${err_5xx} 超过告警阈值 ${ERROR_THRESHOLD}"
fi
```

脚本中使用 `exec 9>"$LOCK_FILE"` 加 `flock -n 9` 的妙处在于：**锁由内核绑定在打开的文件描述符上，一旦脚本进程正常退出、异常崩溃甚至被 `kill -9` 强杀，内核都会自动释放文件锁**，完全不会像手工创建 `.pid` 锁文件那样留下永远无法自动恢复的“僵尸锁”。注意切勿在 `cleanup` 里执行 `rm -f "$LOCK_FILE"`，否则并发场景下会删掉正在被下一个进程持锁的新 inode，导致锁失效。

## Crontab 语法、环境变量与 `%` 转义陷阱

`crontab` 的 5 字段时间表达式顺序为：`分钟(0-59) 小时(0-23) 日(1-31) 月(1-12) 星期(0-7, 0和7均为周日)`。需特别注意一个经典语义陷阱：**同时指定“日”和“星期”时，Cron 执行的是逻辑或（OR）而非逻辑与（AND）**。例如 `0 3 15 * 1` 表示“每月 15 号凌晨 3 点，**以及**每周一凌晨 3 点”，而不是“既是 15 号又是周一”。

更隐蔽的坑在于 **百分号 `%`**：在 `crontab` 命令行中，未转义的 `%` 会被 Cron 解释为**换行符**，`%` 之后的内容会被当作标准输入传给命令！因此如果直接写 `date +%Y%m%d`，命令会在 `%` 处被截断导致莫名其妙的语法错误。正确做法要么反斜杠转义 `\%`，要么把含 `date` 的逻辑全部封装进脚本文件内部。

推荐的 `/etc/cron.d/nginx-hourly-report` 配置范式：

```ini
SHELL=/bin/bash
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
MAILTO=""

# 每小时第 5 分钟执行，以专用低权限用户运行，完整输出追加到独立日志文件
5 * * * * ops /usr/local/libexec/nginx-hourly-report.sh >> /var/log/ops/nginx-hourly-report.log 2>&1
```

别忘了给 `/var/log/ops/nginx-hourly-report.log` 配置 `logrotate`，否则常年运行的定时任务日志最终会把 `/var` 分区写满：

```ini
/var/log/ops/nginx-hourly-report.log {
    daily
    rotate 14
    compress
    delaycompress
    missingok
    notifempty
    copytruncate
    create 0640 ops ops
}
```

## 现代替代方案：`systemd.timer` + `.service` 对比

在现代 Linux 服务器（Ubuntu 18.04+/RHEL 8+/Debian 10+）上，`systemd.timer` 已在绝大多数运维维度全面超越传统 `cron`：

| 能力维度 | 传统 `cron` | `systemd.timer` + `.service` |
| --- | --- | --- |
| 日志与排障 | 需手工重定向 + 单独配 `logrotate` | 自动接入 `journalctl -u xxx.service`，自带时间戳与轮转 |
| 防任务重叠 | 必须脚本内手工配 `flock` | 天然单实例互斥：前一次 `service` 未退出不会重复拉起 |
| 资源与安全隔离 | 几乎无 | 原生支持 `MemoryMax=`、`CPUQuota=`、`User=`、`ProtectSystem=strict` |
| 随机抖动防惊群 | 需在命令里拼 `sleep $((RANDOM % 60))` | 一行配置 `RandomizedDelaySec=120` 错峰启动 |
| 宕机补跑（Catch-up） | 不支持（需额外装 `anacron`） | 一行配置 `Persistent=true` 自动补执行错过的周期 |
| 手动立即验证 | 易与 Cron 环境不一致 | `systemctl start xxx.service` 完全复现定时运行环境 |

将上述巡检脚本迁移为一对 `systemd` 单元文件（`/etc/systemd/system/nginx-report.service` 与 `.timer`）：

```ini
# /etc/systemd/system/nginx-report.service
[Unit]
Description=Generate hourly Nginx 5xx anomaly report
After=network-online.target

[Service]
Type=oneshot
User=ops
Group=ops
Environment=ERROR_THRESHOLD=100
ExecStart=/usr/local/libexec/nginx-hourly-report.sh
Nice=10
IOSchedulingClass=idle
MemoryMax=256M
TimeoutStartSec=300
```

```ini
# /etc/systemd/system/nginx-report.timer
[Unit]
Description=Run Nginx anomaly report hourly

[Timer]
OnCalendar=*:05:00
RandomizedDelaySec=60
Persistent=true

[Install]
WantedBy=timers.target
```

启用与排障验证命令：

```bash
# 重新加载配置并启用定时器
sudo systemctl daemon-reload
sudo systemctl enable --now nginx-report.timer

# 查看下次触发时间与上次执行结果
systemctl list-timers --all nginx-report.timer

# 立即以完全相同的受限环境手动触发一次，并实时追踪日志
sudo systemctl start nginx-report.service
journalctl -u nginx-report.service -n 50 --no-pager
```
