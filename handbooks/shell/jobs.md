## 后台任务、`$!` 与 `wait` 的精确退出码采集

在 Shell 中，命令末尾加上 `&` 会将其放入后台子进程异步执行，主 Shell 立即继续执行下一行，并把刚刚派生的后台进程 PID 存入特殊变量 **`$!`**。很多脚本仅在末尾写一句笼统的 `wait` 等待所有后台任务结束，但这有一个严重缺陷：**无参数的 `wait` 永远返回退出码 `0`**，即使某个后台任务早已崩溃，主脚本也会上报“全部成功”！

要准确感知每一个并发子任务的成败，必须把每个后台任务的 PID 记录到数组（或关联数组映射任务名）中，然后**逐一执行 `wait "$pid"`**——因为给 `wait` 传入明确 PID 时，`wait` 会忠实返回该子进程的真实退出码（即便该子进程早在调用 `wait` 之前就已经退出，内核与 Bash 也会缓存其状态码供 `wait` 领取）：

```bash
#!/usr/bin/env bash
set -Eeuo pipefail

targets=("db-primary" "db-replica-1" "redis-cache" "search-node")
declare -A pid_to_target=()
pids=()

check_service() {
  local svc="$1"
  # 模拟真实健康探测逻辑
  sleep 1
  if [[ "$svc" == "db-replica-1" ]]; then
    printf '[FAIL] %s 探测超时\n' "$svc" >&2
    return 1
  fi
  printf '[OK]   %s 响应正常\n' "$svc"
}

for svc in "${targets[@]}"; do
  check_service "$svc" &
  pid=$!
  pids+=("$pid")
  pid_to_target["$pid"]="$svc"
done

failed=0
for pid in "${pids[@]}"; do
  # 在 if 条件中调用 wait "$pid"，避免某个任务失败立刻触发 set -e 中断对其他任务的回收
  if wait "$pid"; then
    :
  else
    rc=$?
    printf '[SUMMARY] 任务 %s (pid=%s) 失败，退出码=%d\n' \
      "${pid_to_target[$pid]}" "$pid" "$rc" >&2
    (( ++failed ))
  fi
done

if (( failed > 0 )); then
  printf '巡检结束：共 %d 个服务异常\n' "$failed" >&2
  exit 1
fi
```

## 受控并发池：`wait -n` 与命名管道（FIFO）信号量

无节制地在循环里对 500 个目标执行 `cmd &` 会瞬间拉起 500 个并发进程，轻则打满 CPU 和文件描述符上限，重则触发宿主机 OOM Killer 或把下游数据库/API 打垮。生产环境必须对后台并发度实施**有界限流（Bounded Parallelism）**。

不同并发模型的工程取舍如下：

| 并发控制方案 | 最低 Bash 版本 | 是否需外部工具 | 失败状态追踪精度 | 适用场景 |
| --- | --- | --- | --- | --- |
| `xargs -0 -P N` | 任意 | 依赖 `xargs` | 聚合返回码（有任意失败返回 123） | 简单外部命令批处理（压缩、转码、上传） |
| `wait -n` 并发池 | Bash 4.3+（`-p` 需 5.1+） | 零外部依赖 | 极高（逐个槽位实时感知失败） | 调用复杂 Bash 函数、动态任务流、主流 Linux 服务器 |
| FIFO 命名管道令牌桶 | Bash 3.2+ | 仅需 `mkfifo` | 需配合 PID 数组回收 | 需兼容旧版 Bash（如 macOS 3.2）的有界并发控制 |
| GNU `parallel` | 任意 | 需额外安装 | 极高（支持重试、按序输出、日志归档） | 大规模科学计算、多机分发任务 |

### 方案一：Bash 4.3+ 原生 `wait -n` 滑动窗口并发池

`wait -n` 会阻塞直到**任意一个**后台子任务结束并返回该子任务的退出码。只要当前活跃任务数达到上限 `MAX_JOBS`，主循环就调用 `wait -n` 释放一个槽位再启动下一个任务，无需任何临时文件或管道：

```bash
#!/usr/bin/env bash
set -Eeuo pipefail

readonly MAX_JOBS="${MAX_JOBS:-4}"
running=0
failures=0

run_backup_shard() {
  local shard="$1"
  printf '[START] shard=%s (pid=%d)\n' "$shard" "$BASHPID" >&2
  sleep $(( (RANDOM % 3) + 1 ))
  printf '[DONE]  shard=%s\n' "$shard" >&2
}

for shard in shard-{01..12}; do
  run_backup_shard "$shard" &
  (( ++running ))

  # 当活跃任务数达到上限时，等待任意一个任务退出并累计错误
  if (( running >= MAX_JOBS )); then
    if ! wait -n; then
      (( ++failures ))
    fi
    (( --running ))
  fi
done

# 回收剩余未结束的后台任务
while (( running > 0 )); do
  if ! wait -n; then
    (( ++failures ))
  fi
  (( --running ))
done

printf '全部完成，失败任务数: %d\n' "$failures" >&2
(( failures == 0 ))
```

注意在后台子进程中打印自身 PID 时，使用的是 **`$BASHPID`** 而非 `$$`——`$$` 永远返回顶层父 Shell 的 PID，只有 `$BASHPID`（Bash 4+）才反映当前子 Shell 的真实进程号。

### 方案二：FIFO 令牌桶（兼容低版本 Bash）

若宿主机受限于 Bash 4.2 及以下（无 `wait -n`），可用命名管道充当内核级信号量队列：提前向 FIFO 写入 `N` 个令牌行，每次派发任务前 `read` 消费一个令牌，子任务退出前写回一个令牌：

```bash
#!/usr/bin/env bash
set -Eeuo pipefail

readonly MAX_JOBS=4
tmp_dir="$(mktemp -d)"
fifo="${tmp_dir}/sem.fifo"
mkfifo "$fifo"

# 同时以读写方式打开 FIFO 到 FD 3，避免读写阻塞；随后可立即删除路径名（内核句柄仍有效）
exec 3<>"$fifo"
rm -f -- "$fifo"
trap 'exec 3>&- 3<&-; rm -rf -- "$tmp_dir"' EXIT

for (( i = 0; i < MAX_JOBS; i++ )); do
  printf '\n' >&3
done

pids=()
for task in item-{1..10}; do
  IFS= read -r -u 3 _
  (
    # 子进程无论成功或失败退出，都通过 EXIT trap 归还令牌，防止死锁！
    trap 'printf "\n" >&3' EXIT
    sleep 1
    printf 'processed %s\n' "$task"
  ) &
  pids+=("$!")
done

rc=0
for pid in "${pids[@]}"; do
  wait "$pid" || rc=1
done
exit "$rc"
```

## 信号转发与孤儿进程清理（防止僵尸后台任务残留）

当带有多个后台任务的脚本在执行中途收到 `Ctrl+C`（`SIGINT`）或调度平台下发的 `SIGTERM` 时，**主脚本退出并不会自动杀死它启动的后台子进程**——这些后台进程会被内核过继给 PID 1（孤儿进程），继续在后台偷偷消耗 CPU、占用文件锁甚至破坏下一轮发布！

生产级并发脚本必须注册信号 `trap`，在退出或被终止时将 `SIGTERM` 转发给所有仍在运行的后台子进程并等待它们收尾：

```bash
#!/usr/bin/env bash
set -Eeuo pipefail

child_pids=()

terminate_children() {
  local sig="${1:-TERM}"
  local pid
  for pid in "${child_pids[@]}"; do
    # 先探测进程是否仍存活，避免向已复用或不存在的 PID 报错
    if kill -0 "$pid" 2>/dev/null; then
      kill "-$sig" "$pid" 2>/dev/null || true
    fi
  done
  wait 2>/dev/null || true
}

on_signal() {
  local sig="$1"
  printf '[WARN] 收到信号 %s，正在优雅终止 %d 个子任务...\n' \
    "$sig" "${#child_pids[@]}" >&2
  terminate_children TERM
  exit 143
}

trap 'on_signal INT' INT
trap 'on_signal TERM' TERM
```

## 脱离终端常驻：`nohup` / `setsid` 与 `systemd` 托管对比

临时运维排障时常需要让耗时数小时的数据迁移脚本在断开 SSH 后继续运行：

- **`nohup ./migrate.sh >migrate.log 2>&1 </dev/null &`**：忽略 `SIGHUP`（终端挂断信号），同时务必显式重定向 stdin/stdout/stderr，否则 SSH 会话在退出时会因等待远程文件描述符关闭而卡死。
- **`setsid -f ./migrate.sh >migrate.log 2>&1 </dev/null`**：将进程放入全新的独立会话（Session），彻底脱离当前控制终端与进程组，比 `nohup` 更干净。
- **`tmux` / `screen`**：适合需要中途重新挂载查看实时进度或交互干预的一次性长任务。
- **`systemd` 服务或 `systemd-run --unit=oneoff-migrate ./migrate.sh`**：生产环境中任何需要**自动重启、资源配额限制、集中日志审计、开机自启**的常驻任务，都绝不应该用 `nohup ... &` 拼凑土法守护进程，而应交由 `systemd` 或容器编排器托管。
