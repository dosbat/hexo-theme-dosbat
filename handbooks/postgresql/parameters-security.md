## 生产级 `postgresql.conf` 调优基线（16C / 64GB / NVMe SSD）

PostgreSQL 默认安装配置偏保守（为兼容低配容器），上线前必须按宿主机 CPU、内存、SSD 介质和 OLTP/OLAP 负载特征系统性定制。以下为经过大规模生产验证的 **16 vCPU / 64GB RAM / NVMe SSD 高并发 OLTP 主库**基线模板：

```ini
# /etc/postgresql/16/main/postgresql.conf — 16C/64G NVMe 生产 OLTP 核心基线

# --- 连接与会话安全边界 ---
listen_addresses = '*'
port = 5432
max_connections = 300                      # 配合 PgBouncer 使用；无连接池勿盲目设 2000+
superuser_reserved_connections = 5         # 为紧急故障排障预留超级用户救命通道
idle_in_transaction_session_timeout = 60s  # 严防空闲长事务锁表与阻断 Autovacuum
statement_timeout = 30s                    # 业务库默认兜底超时（报表/备份专用角色可单独放宽）

# --- 内存模型（64GB 宿主机） ---
shared_buffers = 16GB                      # 物理内存的 25%（与 OS Page Cache 协同）
huge_pages = try                           # 生产强烈建议配置 OS vm.nr_hugepages 后改为 on，显著降 TLB 未命中
effective_cache_size = 48GB                # 物理内存的 75%（仅用于优化器成本估算）
work_mem = 32MB                            # 单排序/哈希节点内存（按 max_connections × 平均算子数核算防 OOM）
maintenance_work_mem = 2GB                 # 加速 VACUUM / CREATE INDEX / pg_restore
autovacuum_work_mem = 1GB                  # 防止多个 Autovacuum Worker 叠加爆内存
wal_buffers = 64MB

# --- WAL、Checkpoint 与全页写 ---
wal_level = replica                        # 若需 CDC / 逻辑复制改为 logical
wal_compression = zstd                     # PG 15+ 原生高效压缩 FPW，大幅降磁盘与网络写入
max_wal_size = 16GB
min_wal_size = 4GB
checkpoint_timeout = 15min
checkpoint_completion_target = 0.9
checkpoint_warning = 60s
synchronous_commit = on                    # 核心业务强持久；备库同步配合 synchronous_standby_names

# --- 查询优化器与 SSD I/O ---
random_page_cost = 1.1                     # NVMe/SSD 核心参数！切勿保留默认 4.0
effective_io_concurrency = 200             # SSD 异步预读队列深度
default_statistics_target = 200            # 提升统计采样精度（默认 100）
max_worker_processes = 16
max_parallel_workers = 8
max_parallel_workers_per_gather = 2        # 高并发 OLTP 控制为 2，避免单 SQL 抢光 CPU
max_parallel_maintenance_workers = 4

# --- Autovacuum 精细调优 ---
autovacuum = on
autovacuum_max_workers = 6
autovacuum_naptime = 15s
autovacuum_vacuum_scale_factor = 0.05
autovacuum_analyze_scale_factor = 0.02
autovacuum_vacuum_cost_limit = 2000
autovacuum_vacuum_cost_delay = 2ms
log_autovacuum_min_duration = 5000

# --- 审计、可观测性与慢查日志 ---
shared_preload_libraries = 'pg_stat_statements'
logging_collector = on
log_directory = 'log'
log_filename = 'postgresql-%Y-%m-%d.log'
log_min_duration_statement = 500ms
log_checkpoints = on
log_connections = on
log_disconnections = on
log_lock_waits = on
log_temp_files = 10MB                      # 记录超 10MB 的临时落盘文件，辅助调优 work_mem
log_line_prefix = '%m [%p] %q%u@%d/%a '
track_io_timing = on

# --- 安全与传输加密 ---
password_encryption = scram-sha-256        # 严禁使用已淘汰的 md5！
ssl = on
ssl_cert_file = '/etc/postgresql/ssl/server.crt'
ssl_key_file = '/etc/postgresql/ssl/server.key'
ssl_min_protocol_version = 'TLSv1.2'
```

### Linux 内核与 HugePages 配套调优

PostgreSQL `shared_buffers = 16GB` 若使用默认 `4KB` 内存页，会产生超过 `400 万` 个页表项（PTE），300 个 Backend 进程各自拷贝页表仅内核 `PageTables` 就能白吃掉数 GB 内存并导致严重的 TLB 抖动。启用 **2MB 大页（HugePages，非透明大页 THP！）**收益巨大：

```bash
# 1. 查看 PostgreSQL 启动时实际所需的精确 HugePages 数量（PG 15+ 原生命令行计算！）
sudo -u postgres /usr/lib/postgresql/16/bin/postgres -D /var/lib/postgresql/16/data -C shared_memory_size_in_huge_pages
# 假设输出 8450，则分配略大于该值的 8600 页

# 2. /etc/sysctl.d/99-postgresql.conf 生产内核基线
cat <<'EOF' > /etc/sysctl.d/99-postgresql.conf
vm.nr_hugepages = 8600
vm.swappiness = 1                          # 极力避免将数据库内存换出到 Swap
vm.overcommit_memory = 2                   # 禁止内核过度承诺，防止突然触发 OOM Killer 强杀 postmaster
vm.overcommit_ratio = 80
vm.dirty_background_bytes = 67108864       # 64MB 即触发内核异步刷脏，避免大内存机积攒数 GB 脏页引发 I/O 卡死
vm.dirty_bytes = 536870912                 # 512MB 上限
EOF
sysctl --system
```

## `pg_hba.conf` 最小化网络准入与角色分权

`pg_hba.conf` 按**从上到下首次匹配（First-Match Wins）**规则校验每一条连接。生产必须淘汰 `trust` 与 `md5`，统一强制 `scram-sha-256` 认证并按网段+角色+TLS（`hostssl`）精准收口：

```ini
# /etc/postgresql/16/main/pg_hba.conf — 最小权限准入白名单示例
# TYPE  DATABASE        USER            ADDRESS                 METHOD
local   all             postgres                                peer
hostssl all             app_rw          10.10.0.0/16            scram-sha-256
hostssl all             app_ro          10.10.0.0/16            scram-sha-256
hostssl replication     replicator      10.0.1.0/24             scram-sha-256
host    postgres        pg_exporter     127.0.0.1/32            scram-sha-256
# 拒绝所有未显式匹配来源（隐式默认拒绝，也可显式写 host all all 0.0.0.0/0 reject 增强审计可读性）
host    all             all             0.0.0.0/0               reject
```

```sql
-- 角色最小权限基线（PG 15+ 已默认回收 PUBLIC 在 public schema 的 CREATE 权限！）
REVOKE ALL ON DATABASE appdb FROM PUBLIC;

CREATE ROLE app_rw WITH LOGIN PASSWORD 'StrongAppPwd!2026' CONNECTION LIMIT 200;
GRANT CONNECT ON DATABASE appdb TO app_rw;
GRANT USAGE ON SCHEMA public TO app_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_rw;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO app_rw;
-- 确保未来 DDL 账号（ddl_owner）新建的表自动对 app_rw 生效
ALTER DEFAULT PRIVILEGES FOR ROLE ddl_owner IN SCHEMA public
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app_rw;
```

## 行级安全策略（RLS：Row-Level Security）多租户隔离实战

在 SaaS 多租户共享表架构中，仅靠应用层手写 `WHERE tenant_id = ?` 一旦某处 SQL 漏写就会酿成严重跨租户数据泄露。PostgreSQL 原生 **RLS（Row-Level Security）** 在引擎层自动向每条查询与写入强制注入安全谓词，实现“数据库级铁壁防串租”：

```sql
-- 1. 开启表级行安全（FORCE 确保连表所有者本人也受策略约束，超级用户与 BYPASSRLS 角色除外）
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.orders FORCE ROW LEVEL SECURITY;

-- 2. 基于会话参数 app.current_tenant_id 绑定读写隔离策略（配合 PgBouncer 事务级 SET LOCAL！）
CREATE POLICY tenant_isolation_policy ON public.orders
    USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::INT)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::INT);

-- 3. 应用层在每个事务开头使用 SET LOCAL（事务结束自动清除，100% 兼容 PgBouncer Transaction 模式！）
BEGIN;
SET LOCAL app.current_tenant_id = '10086';
SELECT id, total_amount FROM public.orders LIMIT 20; -- 引擎自动改写附加 tenant_id = 10086
COMMIT;
```

> **RLS 性能与避坑黄金法则**：① `USING` 表达式中的 `tenant_id` 必须有高效联合索引（如 `(tenant_id, created_at)`），否则全表扫描；② 业务应用账号**严禁授予 `SUPERUSER` 或 `BYPASSRLS` 属性**，否则 RLS 形同虚设；③ 使用连接池（PgBouncer `transaction` 模式）时，**必须使用 `SET LOCAL`** 而非会话级 `SET`，杜绝上一个租户的上下文串流到复用该连接的下一个租户！

## 常见误区与巡检要点

1. **改完 `postgresql.conf` 不区分 Reload 与 Restart**：可通过 `SELECT name, context, pending_restart FROM pg_settings WHERE pending_restart;` 精确确认；`sighup` 类参数（如 `work_mem`、`autovacuum_*`、`pg_hba.conf`）执行 `SELECT pg_reload_conf();` 即可秒级无感生效，`postmaster` 类参数（如 `shared_buffers`、`max_connections`、`wal_level`）才需重启。
2. **线上业务直接使用 `postgres` 超级用户连接**：超级用户无视一切权限与 RLS、绕过 `max_connections` 限制，且单次误操作可轻易 `DROP DATABASE` 或改写系统参数。必须严格实行 **DDL 迁移账号、业务读写账号、只读账号、监控账号、复制账号五权分立**。
3. **误开 Linux 透明大页（THP）却当成 HugePages**：THP（`/sys/kernel/mm/transparent_hugepage/enabled`）动态整理内存碎片会造成严重延迟尖刺，数据库宿主机应**关闭 THP（设为 `never`）并显式配置静态 `vm.nr_hugepages`**。
