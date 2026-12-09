## RDB、AOF 与混合持久化核心对比

![Redis RDB Fork 写时复制与 AOF 混合持久化原理](/manual-assets/diagrams/redis-persistence-cow.svg)

Redis 是内存数据库，持久化机制决定了进程崩溃或机器掉电后的数据恢复能力（RPO）与重启恢复速度（RTO）。生产环境通常在 **数据安全性、磁盘 I/O 抖动、Fork 内存开销** 之间做权衡。

| 持久化模式 | 存储格式 | 数据安全性（RPO） | 重启恢复速度（RTO） | 对主线程性能影响 | 典型适用场景 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **RDB**（快照） | 紧凑二进制快照 | 可能丢失上次快照后数分钟数据 | **极快**（直接加载内存） | Fork 瞬间阻塞 + COW 内存上涨 | 冷备归档、主从全量同步、允许分钟级丢失 |
| **AOF**（追加日志） | 文本写命令日志 | 最多丢 1 秒（`everysec`）或 0 丢失 | 较慢（逐条重放命令） | 磁盘顺序写 + 后台 `fsync` / 重写 Fork | 对数据完整性要求高的业务缓存/计数 |
| **RDB + AOF 混合** | RDB 前缀 + 增量 AOF | 最多丢 1 秒（`everysec`） | **快**（先加载 RDB 再重放少量增量） | 兼顾安全与重启速度 | **Redis 4.0+ 生产默认首选方案** |

---

## RDB 原理、Fork 阻塞与 COW 写时复制风险

生产环境严禁执行同步阻塞的 `SAVE`，必须使用后台异步命令 `BGSAVE`（或由 `save` 规则自动触发）。其核心流程为：主进程调用操作系统 `fork()` 创建子进程 → 子进程共享父进程页表并将内存快照写入临时 RDB 文件 → 写完后原子替换旧 `dump.rdb`。

### 两大隐藏生产炸弹

1. **Fork 本身阻塞主线程**：`fork()` 虽然不拷贝实际数据页，但必须拷贝进程页表。实例内存越大（例如 32GB 实例，页表约 64MB），`fork()` 耗时越长；在云虚拟机或开启透明大页（THP）环境下，单次 Fork 可达数百毫秒甚至秒级。因此**单 Redis 实例最大内存强烈建议控制在 10GB~16GB 以内**。
2. **操作系统 COW（Copy-On-Write）内存翻倍风险**：子进程生成快照期间，如果主进程有高频写请求（尤其是覆盖大 Key 或批量更新），触发修改的 4KB 内存页会被内核复制一份副本。极端写入场景下，物理内存占用可能逼近**原内存的 2 倍**，直接触发 Linux OOM Killer 强杀 Redis。

```conf
# RDB 自动触发策略（若仅作纯缓存可配置 save "" 关闭）
save 900 1
save 300 10
save 60 10000

# 后台快照失败时是否拒绝写入（磁盘满时防止静默丢失，监控完备可设为 no 避免级联故障）
stop-writes-on-bgsave-error yes
rdbcompression yes
rdbchecksum yes
dbfilename dump.rdb
dir /data/redis/6379
```

---

## AOF 刷盘策略、重写与混合持久化

AOF（Append Only File）在每次写命令执行**之后**将其追加到内存缓冲区 `aof_buf`，再由 `appendfsync` 决定何时调用 `fsync()` 落盘。

### 三种 `appendfsync` 策略权衡

- **`always`**：每个写命令立即同步刷盘。数据几乎零丢失，但 SSD 上 QPS 也会暴跌至数千级，生产极少启用。
- **`everysec`**（**生产标准默认**）：主线程只写 Page Cache，独立后台 BIO 线程每秒 `fsync` 一次。兼顾性能与安全，故障最多丢失 1~2 秒数据（注意：若磁盘 I/O 卡死超过 2 秒，主线程 `write()` 会被动阻塞等待）。
- **`no`**：完全交给操作系统内核决定何时刷盘（Linux 通常 30 秒），性能最高但宕机丢失窗口不可控。

### Redis 4.0+ 混合持久化生产推荐配置

随着运行时间增长，AOF 文件会因重复修改同一个 Key 而急剧膨胀，需通过 `BGREWRITEAOF` 压缩瘦身。开启 `aof-use-rdb-preamble yes` 后，重写生成的新 AOF 文件前半部分直接以 **RDB 二进制快照** 写入，重写期间的新增命令以 **AOF 格式** 追加在末尾（Redis 7.0+ 进一步升级为 Multi-Part AOF，拆分为 `base`、`incr` 与 `manifest` 文件，彻底避免重写缓冲区重复内存占用）。

```conf
# 开启 AOF 与混合持久化（Redis 4.0+ / 7.0+ 生产基线）
appendonly yes
appendfilename "appendonly.aof"
appenddirname "appendonlydir"
appendfsync everysec

# 关键防抖参数：BGSAVE 或 AOF 重写期间停止主线程对 AOF 的 fsync，避免磁盘 I/O 竞争造成长尾延迟
# 若业务对 30 秒内丢数据极度敏感，应改为 no 并升级 NVMe 独立盘
no-appendfsync-on-rewrite yes

# AOF 自动重写触发条件：当前体积比上次重写增长 100% 且至少达到 64MB（大实例建议 512MB~1GB）
auto-aof-rewrite-percentage 100
auto-aof-rewrite-min-size 256mb

# 开启 RDB+AOF 混合格式
aof-use-rdb-preamble yes
# 加载截断的尾部损坏 AOF 时忽略尾部错误继续启动
aof-load-truncated yes
```

---

## 生产主从备份拓扑与异地冷备归档

为了避免持久化 Fork 抖动影响线上写入延迟，高并发生产架构通常采用**“主库关闭持久化（或仅保留必要 AOF），专用从库负责 RDB/AOF 持久化与定时冷备”**的策略。

> **致命禁忌**：如果主库完全关闭持久化，**严禁配置主库崩溃后自动拉起（如 `systemd Restart=always`）**！否则主库空内存重启后，所有从库会立刻同步主库的空数据集，瞬间清空整个集群。必须先由哨兵完成主从切换，或人工确认后再启动原主节点。

### 定时冷备与异地对象存储归档脚本

建议在只读从库通过 Crontab 每天低峰期（如凌晨 03:00）触发快照并上传至 S3/OSS，同时校验备份完整性：

```bash
#!/usr/bin/env bash
set -euo pipefail

REDIS_CLI="redis-cli -h 127.0.0.1 -p 6379 -a ${REDIS_AUTH}"
DATA_DIR="/data/redis/6379"
BACKUP_DIR="/data/backup/redis"
DATE_TAG="$(date +%Y%m%d_%H%M%S)"

mkdir -p "${BACKUP_DIR}"
LAST_SAVE_BEFORE="$(${REDIS_CLI} --no-auth-warning LASTSAVE)"
${REDIS_CLI} --no-auth-warning BGSAVE

# 轮询等待 BGSAVE 完成（最长 10 分钟）
for i in $(seq 1 120); do
  sleep 5
  LAST_SAVE_NOW="$(${REDIS_CLI} --no-auth-warning LASTSAVE)"
  if [[ "${LAST_SAVE_NOW}" != "${LAST_SAVE_BEFORE}" ]]; then
    break
  fi
  if [[ "${i}" -eq 120 ]]; then
    echo "ERROR: BGSAVE timeout" >&2
    exit 1
  fi
done

TARGET="${BACKUP_DIR}/dump_${DATE_TAG}.rdb"
cp "${DATA_DIR}/dump.rdb" "${TARGET}"
# 校验 RDB 完整性后再压缩上传异地对象存储
redis-check-rdb "${TARGET}"
gzip -1 "${TARGET}"
# aws s3 cp "${TARGET}.gz" "s3://company-redis-backup/prod/"
# 本地保留最近 7 天归档
find "${BACKUP_DIR}" -name "dump_*.rdb.gz" -mtime +7 -delete
```

---

## 灾难恢复：RDB / AOF 文件损坏检测与修复

机器突然断电或磁盘写满可能导致尾部 AOF 命令半截写入或 RDB 校验失败。恢复前**务必先备份原损坏文件**，再执行官方修复工具：

```bash
# 1. 检测 RDB 快照是否完好（损坏时 RDB 无法自动修复，只能回退至前一份冷备）
redis-check-rdb /data/redis/6379/dump.rdb

# 2. 修复截断或损坏的 AOF 文件（--fix 会从首个语法错误处截断之后的内容）
cp /data/redis/6379/appendonly.aof /tmp/appendonly.aof.bak
redis-check-aof --fix /data/redis/6379/appendonly.aof

# 3. 对比截断丢弃了哪些命令，评估业务影响
diff -u /tmp/appendonly.aof.bak /data/redis/6379/appendonly.aof | head -n 40

# 4. 误执行 FLUSHALL 后的黄金救援（仅开启 AOF 时有效）：
# 立即关闭 Redis（或用 SHUTDOWN NOSAVE 防止重写覆盖），删除 AOF 文件末尾的 FLUSHALL 几行，再重启加载
```

### 生产检查清单

- **宿主机内核参数**：必须设置 `vm.overcommit_memory = 1`，否则内存使用过半时 `fork()` 会因内核保守预估直接失败报错 `Can't save in background: fork: Cannot allocate memory`。
- **预留内存水位**：单机 Redis 的 `maxmemory` 建议不超过宿主机物理内存的 **60%~70%**，为 COW、复制缓冲区和系统 Page Cache 留出安全余量。
- **定期演练恢复**：至少每季度在隔离测试环境拉起一次生产 RDB/AOF 备份，实测加载耗时（RTO）并抽检关键业务 Key。
