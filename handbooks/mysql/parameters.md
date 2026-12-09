## 16C / 64GB 生产级 `my.cnf` 标准模板（MySQL 8.0）

MySQL 默认配置偏向保守的小内存测试环境，直接上线高并发生产极易触发连接打满、刷脏抖动或 Binlog 撑爆磁盘。以下是一份可直接用于 **16 核 CPU / 64GB 内存 / NVMe SSD 专用宿主机** 的 OLTP 生产 `my.cnf` 模板，按规格等比例微调内存与并发参数即可落地：

```ini
[mysqld]
# ==================== 基础目录与网络 ====================
user                            = mysql
port                            = 3306
basedir                         = /usr/local/mysql
datadir                         = /data/mysql/data
socket                          = /data/mysql/mysql.sock
pid-file                        = /data/mysql/mysqld.pid
tmpdir                          = /data/mysql/tmp
# 开启独立管理端口，在业务连接池打满时保证 DBA 依然能直连止血
admin_address                   = 127.0.0.1
admin_port                      = 33062
skip_name_resolve               = ON
character_set_server            = utf8mb4
collation_server                = utf8mb4_0900_ai_ci
default_time_zone               = '+8:00'
lower_case_table_names          = 1
sql_mode                        = 'STRICT_TRANS_TABLES,NO_ENGINE_SUBSTITUTION'

# ==================== 连接与会话内存控制 ====================
max_connections                 = 2000
max_connect_errors              = 100000
back_log                        = 512
open_files_limit                = 65535
table_open_cache                = 4096
table_definition_cache          = 2048
thread_cache_size               = 128
interactive_timeout             = 600
wait_timeout                    = 600
max_allowed_packet              = 64M

# 临时表与每连接排序/连接缓冲（切忌盲目调大防止并发 OOM）
tmp_table_size                  = 64M
max_heap_table_size             = 64M
sort_buffer_size                = 2M
join_buffer_size                = 2M
read_buffer_size                = 2M
read_rnd_buffer_size            = 4M

# ==================== InnoDB 核心内存与磁盘 I/O ====================
innodb_buffer_pool_size         = 44G
innodb_buffer_pool_instances    = 8
innodb_buffer_pool_dump_at_shutdown = ON
innodb_buffer_pool_load_at_startup  = ON
innodb_log_buffer_size          = 64M
# MySQL 8.0.30+ 推荐用 innodb_redo_log_capacity（旧版 8.0 使用 innodb_log_file_size=2G + files_in_group=2）
innodb_redo_log_capacity        = 4G
innodb_flush_method             = O_DIRECT
innodb_io_capacity              = 4000
innodb_io_capacity_max          = 8000
innodb_flush_neighbors          = 0
innodb_read_io_threads          = 8
innodb_write_io_threads         = 8
innodb_purge_threads            = 4
innodb_page_cleaners            = 8
innodb_lock_wait_timeout        = 15
innodb_print_all_deadlocks      = ON
innodb_undo_log_truncate        = ON
innodb_max_undo_log_size        = 2G
innodb_file_per_table           = ON
transaction_isolation           = READ-COMMITTED

# ==================== 双一落盘安全与 Binlog 复制 ====================
server_id                       = 101
innodb_flush_log_at_trx_commit  = 1
sync_binlog                     = 1
log_bin                         = /data/mysql/binlog/mysql-bin
binlog_format                   = ROW
binlog_row_image                = FULL
binlog_cache_size               = 4M
max_binlog_size                 = 1G
binlog_expire_logs_seconds      = 604800   # 保留 7 天自动清理（替代旧版 expire_logs_days）
gtid_mode                       = ON
enforce_gtid_consistency        = ON
log_replica_updates             = ON
relay_log_recovery              = ON

# ==================== 慢日志与错误日志 ====================
log_error                       = /data/mysql/logs/mysql-error.log
log_timestamps                  = SYSTEM
slow_query_log                  = ON
slow_query_log_file             = /data/mysql/logs/mysql-slow.log
long_query_time                 = 0.5
log_queries_not_using_indexes   = ON
log_throttle_queries_not_using_indexes = 60
log_slow_admin_statements       = ON
```

## 核心参数逐项深度解析

### 1. 双一数据安全参数：`innodb_flush_log_at_trx_commit` & `sync_binlog`

这两项参数共同决定主库异常断电或内核崩溃时是否会丢失已提交事务：

| 参数组合 | 落盘行为 | 数据安全性 | 吞吐性能 | 适用场景 |
| :--- | :--- | :--- | :--- | :--- |
| **`1` + `1`（双一标准）** | 每次事务提交都将 Redo Log 和 Binlog 强制 `fsync()` 刷盘 | 最高，结合 2PC 严格保证 `crash-safe` 零丢失 | 依赖磁盘 `fsync` 延迟（NVMe 下极快） | **所有核心业务主库、金融交易库与高可用候选从库** |
| `2` + `100` | Redo 仅写 OS Page Cache 每秒刷一次；Binlog 累计 100 组提交刷一次 | 宿主机断电可能丢失最近 `1s` 数据（仅 mysqld 进程崩溃不丢 Redo） | 写入吞吐显著提升 | 纯日志/埋点分析库、非核心临时导入阶段 |
| `0` + `0` | 完全交由后台线程与操作系统调度落盘 | 风险极高，进程崩溃即丢数据 | 最高 | 仅限本地压测或一次性数据初始化，**严禁用于生产** |

### 2. 内存核心：`innodb_buffer_pool_size` 与多实例拆分

- **容量规划**：独占数据库服务器通常设为物理内存的 **`65%~75%`**（如 64GB 机器设为 `44G~48G`），务必预留至少 `12~16GB` 给操作系统、连接线程栈、临时表、`performance_schema` 以及备用 `XtraBackup` 进程，避免触发 Linux **OOM Killer** 直接杀掉 `mysqld`。
- **多实例分片**：当 `innodb_buffer_pool_size >= 1GB` 时，按每 `4~8GB` 一个实例拆分 `innodb_buffer_pool_instances`（如 44G 设 `8`，上限一般不超过 `16`），有效降低高并发访问 LRU 链表时的全局 Mutex 竞争。
- **在线动态调整**：MySQL 8.0 支持不重启实例在线扩容/缩容 `innodb_buffer_pool_size`（按 `innodb_buffer_pool_chunk_size * instances` 整数倍对齐）。

### 3. 存储 I/O 适配：`innodb_io_capacity` 与 `innodb_flush_neighbors`

- `innodb_flush_method = O_DIRECT`：绕过 OS Page Cache 直接读写数据文件，避免同一份数据在 InnoDB Buffer Pool 和系统缓存中出现**双重缓冲（Double Buffering）**。
- `innodb_flush_neighbors = 0`：机械盘时代为了合并磁头寻道开启邻页刷新；在 **SSD / NVMe** 上随机写极快，必须设为 `0` 避免无谓写放大。
- `innodb_io_capacity` / `innodb_io_capacity_max`：告诉后台刷脏线程磁盘的真实 IOPS 能力。普通云盘 SSD 设 `2000 / 4000`，高性能本地 NVMe 设 `4000~8000 / 10000~20000`；默认值 `200` 在现代 SSD 上过低，极易导致脏页堆积阻塞写入。

### 4. 连接并发与内存临时表上限

- `max_connections` 与 `wait_timeout`：配合应用层连接池合理估算（如 20 台应用节点 * 每台最大 50 连接 = 1000，留 2 倍余量设 `2000`）。`wait_timeout` 从默认 8 小时（`28800`）收紧到 `600s`（10 分钟），及时回收僵尸闲置连接（需确保应用连接池的 `maxLifetime` 小于 `wait_timeout`）。
- `tmp_table_size` 与 `max_heap_table_size`：**两者必须同步调大**，因为内存临时表实际生效上限取 `MIN(tmp_table_size, max_heap_table_size)`！设为 `64M` 即可；切忌把 `sort_buffer_size`、`join_buffer_size` 调至几十 MB，它们是**按每会话/每查询按需分配**的，高并发下极易瞬间吃光内存引发 OOM。
- `binlog_expire_logs_seconds`：控制 Binlog 自动轮转清理周期，生产一般设 `604800`（7 天）或 `259200`（3 天），且确保外部归档周期短于该值，防止磁盘被 Binlog 打满。

## 参数变更与宿主机协同检查

```bash
# 1. MySQL 8.0 动态在线调优并持久化（写入 datadir/mysqld-auto.cnf）
mysql -e "SET PERSIST innodb_io_capacity = 6000; SET PERSIST max_connections = 3000;"

# 2. 宿主机 Linux 内核必备优化（/etc/sysctl.conf）
# 极力减少 Swap 抖动，避免热内存页被换出导致 MySQL 延迟暴涨
vm.swappiness = 1
# 提高网络全连接队列，匹配 MySQL back_log
net.core.somaxconn = 4096
```

此外，Linux 文件系统推荐 `XFS` 或 `ext4` 并挂载 `noatime`，同时关闭透明大页（Transparent Huge Pages, THP），防止后台内存整理引发微秒级变秒级的延迟毛刺。
