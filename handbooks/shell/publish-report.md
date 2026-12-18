## 为什么直接重定向覆盖线上报告会制造生产事故？

在巡检仪表盘、静态站点状态页、Prometheus `node_exporter` textfile collector（`*.prom`）或共享 JSON 摘要文件的日常更新中，最常见的危险写法是：

```bash
# 危险反例：线上读取端极易读到半截文件或空文件！
generate_report > /var/www/status/health.json
```

这条看似无害的命令存在四个致命工程隐患：

1. **立即截断产生读取空洞**：`>` 在 `generate_report` 启动之前就先把目标文件截断为 0 字节。只要生成过程持续哪怕 200 毫秒，这段时间内所有读取该文件的 Web 服务器、采集 Agent 或监控探针都会读到空文件或残缺的半截 JSON，直接触发解析报错和误告警。
2. **中途失败污染线上产物**：如果脚本执行到第 80% 时上游接口超时或磁盘写满而失败，线上文件就会永久停留在损坏状态，直到下一轮调度才可能恢复。
3. **跨文件系统 `mv` 并非原子操作**：如果把临时文件建在 `/tmp`（往往挂载在 `tmpfs` 内存盘或独立根分区），再 `mv /tmp/report.json /var/www/status/health.json`，由于跨越了挂载点，内核无法执行原子 `rename(2)` 系统调用，只能退化为“逐块拷贝 + 删除源文件”，同样会暴露半成品！
4. **权限与属主意外漂移**：`mktemp` 默认创建权限为 `0600`（仅当前用户可读）。若忘记在切换前显式调整权限与属主，一旦原子替换完成，Nginx（`www-data`）或采集器进程瞬间失去读取权限，全站报 `403 Forbidden` 或指标断流。

## 原子化安全发布流水线的六道防线

在 POSIX 文件系统语义中，**位于同一文件系统内的 `rename(2)`（即 `mv`）是内核保证的原子操作**：任何时刻打开目标路径的读取进程，要么看到旧 inode 的完整旧版本（即使旧路径已被替换，已打开旧文件的进程仍可安全读完），要么看到新 inode 的完整新版本，绝不存在中间态。

围绕这一内核保证，生产级报告发布脚本应按顺序落实六道防线：

| 阶段 | 核心操作 | 解决的风险 |
| --- | --- | --- |
| 1. 并发互斥 | `flock -n` 独占锁 | 防止两个发布实例同时写临时目录、互相覆盖备份或乱序替换 |
| 2. 同区暂存 | `mktemp "${TARGET_DIR}/.stage.XXXXXX"` | 保证临时文件与目标文件在同一挂载分区，确保最终 `mv` 走原子 `rename(2)` |
| 3. 内容校验 | 非空检查 + 语法校验（`jq empty` / 格式断言） | 拒绝将空输出、报错文本或残缺 JSON 推送到线上 |
| 4. 权限与刷盘 | `chmod`/`chown` + `fsync`（落盘持久化） | 防止替换后读取端无权限，且避免断电导致替换后的新文件变成 0 字节 |
| 5. 备份与原子切换 | 保留上一版快照，随后 `mv -f -- "$stage" "$target"` | 瞬间完成版本切换，且留有可回滚基线 |
| 6. 事后核验与自动回滚 | 校验目标文件可读及校验和匹配，异常则回滚备份 | 兜底保障最终线上状态始终一致 |

## 实战完整脚本：带校验、落盘、备份与回滚的原子发布器

下面的脚本示范了一套可直接复用的生产级报告原子发布框架，以生成并发布 JSON 巡检报告为例（同样适用于 HTML、Markdown、Nginx 配置片段或 Prometheus `.prom` 指标文件）：

```bash
#!/usr/bin/env bash
set -Eeuo pipefail

export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
export LC_ALL=C

readonly SCRIPT_NAME="$(basename -- "$0")"
readonly TARGET_FILE="${1:?用法: $0 <target_report_path>}"
readonly TARGET_DIR="$(dirname -- "$TARGET_FILE")"
readonly TARGET_BASE="$(basename -- "$TARGET_FILE")"
readonly LOCK_FILE="${LOCK_FILE:-${TARGET_DIR}/.${TARGET_BASE}.lock}"
readonly BACKUP_FILE="${TARGET_DIR}/.${TARGET_BASE}.prev"
readonly TARGET_MODE="${TARGET_MODE:-0644}"
readonly TARGET_GROUP="${TARGET_GROUP:-}"

STAGE_FILE=""

log() {
  local level="$1"; shift
  printf '%s [%s] [%s] %s\n' \
    "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$level" "$SCRIPT_NAME" "$*" >&2
}

cleanup() {
  local rc=$?
  set +e
  if [[ -n "$STAGE_FILE" && -f "$STAGE_FILE" ]]; then
    rm -f -- "$STAGE_FILE"
  fi
  exit "$rc"
}
trap cleanup EXIT
trap 'log ERROR "第 ${LINENO} 行执行失败: ${BASH_COMMAND}"' ERR

# 1. 确保目标目录存在，并获取同目录锁文件防止并发覆盖
mkdir -p -- "$TARGET_DIR"
exec 9>"$LOCK_FILE"
if ! flock -n 9; then
  log WARN "检测到另一个发布任务正在运行 ($LOCK_FILE)，本次跳过"
  exit 0
fi

# 2. 在目标同目录下创建隐藏临时文件（同文件系统是原子 rename 的前提）
# 注意：对 Prometheus textfile collector，临时文件名绝不能以 .prom 结尾！
STAGE_FILE="$(mktemp "${TARGET_DIR}/.${TARGET_BASE}.stage.XXXXXX")"

generate_payload() {
  local host_name load_1m disk_pct ts
  host_name="$(hostname -f 2>/dev/null || hostname)"
  load_1m="$(awk '{print $1}' /proc/loadavg 2>/dev/null || printf '0.00')"
  disk_pct="$(df -P / | awk 'NR==2 { gsub(/%/, "", $5); print $5 }')"
  ts="$(date -u '+%Y-%m-%dT%H:%M:%SZ')"

  cat <<EOF
{
  "generated_at": "${ts}",
  "host": "${host_name}",
  "metrics": {
    "load_1m": ${load_1m},
    "root_disk_used_pct": ${disk_pct:-0}
  },
  "status": "ok"
}
EOF
}

validate_payload() {
  local file="$1"
  # 基础断言：文件必须存在且非空
  if [[ ! -s "$file" ]]; then
    log ERROR "暂存报告为空文件: $file"
    return 1
  fi

  # 若安装了 jq，强制做严格 JSON 语法与必填字段校验
  if command -v jq >/dev/null 2>&1; then
    jq -e '.generated_at and .host and (.status == "ok")' "$file" >/dev/null
  else
    # 降级校验：至少确认首尾结构与关键字段存在
    grep -q '"status": "ok"' "$file"
  fi
}

fsync_path() {
  local path="$1"
  # 优先调用 python3 os.fsync 对单文件刷盘，避免调用全局 sync 拖慢整机 I/O
  if command -v python3 >/dev/null 2>&1; then
    python3 - "$path" <<'PYEOF'
import os, sys
fd = os.open(sys.argv[1], os.O_RDONLY)
try:
    os.fsync(fd)
finally:
    os.close(fd)
PYEOF
  elif command -v sync >/dev/null 2>&1; then
    sync "$path" 2>/dev/null || sync
  fi
}

log INFO "开始生成巡检报告到暂存文件: $STAGE_FILE"
generate_payload > "$STAGE_FILE"

# 3. 发布前强校验：任何格式或逻辑异常都会在切换前中止，线上旧版本毫发无损
if ! validate_payload "$STAGE_FILE"; then
  log ERROR "暂存报告校验未通过，中止发布（线上文件保持不变）"
  exit 1
fi

# 4. 预先设置正确的权限、属组与安全上下文，避免替换瞬间出现权限空窗
chmod "$TARGET_MODE" "$STAGE_FILE"
if [[ -n "$TARGET_GROUP" ]]; then
  chgrp "$TARGET_GROUP" "$STAGE_FILE"
fi
fsync_path "$STAGE_FILE"

# 5. 保存上一版备份（使用 cp -p 保留原文件时间戳与权限，供回滚使用）
has_backup=0
if [[ -f "$TARGET_FILE" ]]; then
  cp -p -- "$TARGET_FILE" "${BACKUP_FILE}.tmp"
  mv -f -- "${BACKUP_FILE}.tmp" "$BACKUP_FILE"
  has_backup=1
fi

expected_sha="$(sha256sum "$STAGE_FILE" | awk '{print $1}')"

# 6. 原子切换并持久化目录元数据
mv -f -- "$STAGE_FILE" "$TARGET_FILE"
STAGE_FILE=""
fsync_path "$TARGET_DIR"

# 7. 发布后校验：若校验和或结构异常则立即回滚至上一版本
actual_sha="$(sha256sum "$TARGET_FILE" | awk '{print $1}')"
if [[ "$actual_sha" != "$expected_sha" ]] || ! validate_payload "$TARGET_FILE"; then
  log ERROR "发布后校验失败 (expected=${expected_sha}, actual=${actual_sha})，执行回滚"
  if (( has_backup == 1 )) && [[ -f "$BACKUP_FILE" ]]; then
    cp -p -- "$BACKUP_FILE" "${TARGET_FILE}.rollback"
    mv -f -- "${TARGET_FILE}.rollback" "$TARGET_FILE"
    log WARN "已回滚至上一可用版本: $BACKUP_FILE"
  fi
  exit 1
fi

log INFO "报告原子发布成功: $TARGET_FILE (sha256=${actual_sha:0:12})"
```

## 实战细节验证与排障技巧

1. **验证临时目录与目标目录确属同一挂载点**：在不确定的容器挂载（如将单个文件通过 Docker bind-mount 挂入容器）场景下，直接 `mv` 会报 `Device or resource busy`（EBUSY），因为宿主机挂载点是单个文件而不是整个目录。排查时可用 `stat -c '%d' "$dir"`（Linux）或 `df -P "$path"` 对比设备号：

```bash
# 确认两个路径的设备号（%d）完全一致，才保证 rename(2) 原子生效
stat -c '%d %n' /var/www/status /var/www/status/health.json

# 验证并发读取零损坏：一边高频发布，一边持续用 jq 解析目标文件
while true; do
  jq -e '.status == "ok"' /var/www/status/health.json >/dev/null \
    || { echo "检测到损坏读取！"; break; }
done
```

2. **Prometheus `textfile_collector` 等目录扫描器的命名禁忌**：目录监控型采集器通常会扫描目录中所有 `*.prom` 或 `*.json` 文件。如果把暂存文件命名为 `metrics.prom.tmp` 没问题，但绝不能命名为 `tmp.metrics.prom`，否则采集器会在写入尚未完成时就把半成品扫描进去！像上文脚本那样采用 `.原名.stage.XXXXXX`（隐藏点文件且不以业务后缀结尾）是最安全的命名惯例。
3. **警惕 `SELinux` 上下文丢失**：在开启 Enforcing 模式 SELinux 的 RHEL/Rocky Linux 上，如果从 `/tmp` 移动文件到 `/var/www/html`，文件会携带 `user_tmp_t` 标签导致 `httpd` 拒绝访问；而在同目录 `/var/www/html` 下 `mktemp` 创建文件会自动继承目标目录默认上下文，必要时再补一句 `restorecon "$STAGE_FILE"` 即可万无一失。
