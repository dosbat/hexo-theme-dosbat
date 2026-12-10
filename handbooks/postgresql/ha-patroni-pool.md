## Patroni + etcd + HAProxy + PgBouncer 高可用架构全景

![PostgreSQL Patroni + etcd + PgBouncer 高可用架构](/manual-assets/diagrams/pg-ha-patroni.svg)

PostgreSQL 原生提供强健的流复制引擎，但本身不包含自动选主、脑裂防护与流量自动漂移组件。生产云原生及物理机部署的事实标准架构为 **Patroni + etcd（DCS 分布式一致性存储） + HAProxy + PgBouncer**：

- **etcd（3 或 5 奇数节点 Raft 集群）**：存储全局唯一的 **Leader Lock（带 TTL 租约）**，从根源上保证任何时刻全集群至多只有 1 个合法 Primary；若旧主发生网络分区无法续约，Patroni 在租约到期前主动将旧主降级为只读（甚至触发 Linux Watchdog 硬重启）彻底杜绝双主脑裂。
- **Patroni（每台 PG 节点伴生运行）**：接管 PostgreSQL 生命周期、动态下发 `postgresql.conf`、周期续约 Leader Key，并暴露 HTTP REST API（默认 `8008` 端口）供 HAProxy 精准探测角色状态（`/primary` 返回 `200` 仅限真主，`/replica` 返回 `200` 仅限延迟达标的同步/健康从库）。
- **HAProxy（结合 Keepalived VIP 或云 LB）**：按端口实现无感读写分离（如 `5000` 端口写主库、`5001` 端口负载均衡只读备库），切主后秒级切流。
- **PgBouncer（轻量单线程 C 连接池）**：收敛成千上万微服务的短/长连接为几十上百个真实 PG Backend 进程，消除多进程上下文切换与内存爆炸。

## Patroni 生产核心配置（`patroni.yml`）与选主防脑裂

```yaml
# /etc/patroni/patroni.yml — 3 节点高可用集群生产配置模板（节点 pg-node-1）
scope: prod-pg16-cluster
namespace: /service/
name: pg-node-1

restapi:
  listen: 0.0.0.0:8008
  connect_address: 10.0.1.11:8008

etcd3:
  hosts:
    - 10.0.2.11:2379
    - 10.0.2.12:2379
    - 10.0.2.13:2379

bootstrap:
  dcs:
    ttl: 30                       # Leader 租约有效期（秒）
    loop_wait: 10                 # 心跳续约间隔（秒），建议 <= ttl / 3
    retry_timeout: 10             # etcd 失联重试窗口
    maximum_lag_on_failover: 1048576  # 故障转移时允许备库最大落后 1MB，超过则拒绝晋升防大量丢数据
    synchronous_mode: true        # 开启 Patroni 管理的动态同步复制（自动维护 synchronous_standby_names）
    synchronous_mode_strict: false # 所有备库均失联时自动退化为异步保主库可用（金融强一致设为 true）
    synchronous_node_count: 1
    postgresql:
      use_pg_rewind: true         # 切主后旧主重入自动执行 pg_rewind 秒级回退分叉 WAL，免重做全量！
      use_slots: true             # 自动维护物理复制槽并随主从切换清理
      parameters:
        wal_level: replica
        wal_log_hints: on         # pg_rewind 必需前提（若 initdb 未开 --data-checksums 则必须为 on）
        max_connections: 300
        max_wal_senders: 10
        max_replication_slots: 10
        hot_standby: on
  initdb:
    - encoding: UTF8
    - data-checksums              # 开启页级校验和（同时满足 pg_rewind 要求）

postgresql:
  listen: 0.0.0.0:5432
  connect_address: 10.0.1.11:5432
  data_dir: /var/lib/postgresql/16/data
  authentication:
    replication: { username: replicator, password: "RepStrongPwd!2026" }
    superuser:   { username: postgres,   password: "SuperStrongPwd!2026" }
    rewind:      { username: rewind_usr, password: "RewindStrongPwd!2026" }

watchdog:
  mode: required                  # 强依赖 Linux /dev/watchdog 硬件/softdog，防进程僵死导致脑裂！
  device: /dev/watchdog
  safety_margin: 5
```

### 日常运维与平滑计划内切主（`patronictl`）

```bash
# 1. 查看集群拓扑、角色、Timeline（TL）与实时复制延迟（Lag in MB）
patronictl -c /etc/patroni/patroni.yml list

# 2. 计划内零丢失平滑主从切换（Switchover，如主库内核升级或硬件维护）
patronictl -c /etc/patroni/patroni.yml switchover --leader pg-node-1 --candidate pg-node-2

# 3. 紧急维护窗口暂停自动故障转移（切记维护完成后立即 resume！）
patronictl -c /etc/patroni/patroni.yml pause
patronictl -c /etc/patroni/patroni.yml resume
```

## HAProxy 读写端口健康探测配置

```ini
# /etc/haproxy/haproxy.cfg — 基于 Patroni REST API 的精准读写分流
global
    maxconn 10000

defaults
    mode tcp
    retries 2
    timeout connect 3s
    timeout client  30m
    timeout server  30m
    timeout check   3s

# 写流量入口（仅指向当前唯一 Primary）
listen pg_primary
    bind *:5000
    option httpchk GET /primary
    http-check expect status 200
    default-server inter 3s fall 3 rise 2 on-marked-down shutdown-sessions
    server pg-node-1 10.0.1.11:5432 maxconn 300 check port 8008
    server pg-node-2 10.0.1.12:5432 maxconn 300 check port 8008
    server pg-node-3 10.0.1.13:5432 maxconn 300 check port 8008

# 只读流量入口（自动剔除延迟超过 10MB 的滞后备库）
listen pg_replicas
    bind *:5001
    balance leastconn
    option httpchk GET /replica?lag=10MB
    http-check expect status 200
    default-server inter 3s fall 3 rise 2 on-marked-down shutdown-sessions
    server pg-node-1 10.0.1.11:5432 maxconn 500 check port 8008
    server pg-node-2 10.0.1.12:5432 maxconn 500 check port 8008
    server pg-node-3 10.0.1.13:5432 maxconn 500 check port 8008
```

> 关键参数 `on-marked-down shutdown-sessions`：当旧主节点健康检查失败降级时，HAProxy **立刻断开已建立到旧主的长连接**，强制 PgBouncer/应用立即重连到新主，避免陈旧长连接继续往旧主发请求报错只读。

## PgBouncer 连接池实战与三种池化模式避坑

PostgreSQL 每个直连 Backend 约耗 `5~10 MB` 内存且过多活跃进程会引发严重的自旋锁/LWLock 争抢（通常真实并发连接控制在 `CPU 核数 × 2 ~ 4` 性能最优）。PgBouncer 的核心价值是将应用侧 `5000` 个客户端连接多路复用至后端 `60~100` 个 PG 连接。

| 池化模式 | 后端连接归还时机 | 连接复用率 | 兼容性约束与生产建议 |
| :--- | :--- | :--- | :--- |
| `session` | 客户端断开 TCP 连接后归还 | 低（1:1，仅减缓短连接 `fork` 抖动） | 100% 兼容所有 PG 特性；适合重度依赖会话状态的传统报表/老系统 |
| `transaction`（**生产首选**） | 每个事务 `COMMIT`/`ROLLBACK` 结束立刻归还 | **极高（可达 50:1）** | 禁用会话级 `SET`、`LISTEN/NOTIFY`、`WITH HOLD` 游标与未清理的临时表；**PgBouncer 1.21+ 原生支持协议级 Prepared Statement**（配置 `max_prepared_statements > 0`） |
| `statement` | 每条 SQL 语句结束立刻归还 | 最高 | 不支持多语句显式事务 `BEGIN...COMMIT`，仅极少数只读自动提交场景可用 |

```ini
# /etc/pgbouncer/pgbouncer.ini — 高并发微服务生产配置（部署在 HAProxy 与应用之间或伴生部署）
[databases]
appdb = host=10.0.1.100 port=5000 dbname=appdb
appdb_ro = host=10.0.1.100 port=5001 dbname=appdb

[pgbouncer]
listen_addr = 0.0.0.0
listen_port = 6432
auth_type = scram-sha-256
auth_file = /etc/pgbouncer/userlist.txt
admin_users = pgbouncer_admin

pool_mode = transaction
max_client_conn = 5000            # 允许应用侧总连接上限
default_pool_size = 80            # 每个 (db, user) 池对应真实 PG 连接数（16C 主库建议 60~100）
reserve_pool_size = 20            # 突发高峰应急借用池
reserve_pool_timeout = 3          # 等待超 3s 启用应急池
max_prepared_statements = 200     # PgBouncer 1.21+ 开启事务模式下的预处理语句安全复用！
server_reset_query = DISCARD ALL  # session 模式归还清理；transaction 模式下保持默认即可
server_idle_timeout = 300
query_wait_timeout = 15           # 排队超 15s 快速失败，防止上游雪崩堆积
```

```bash
# 连接 PgBouncer 管理库实时观测池排队与活跃度（cl_waiting > 0 说明后端池已打满！）
psql -h 127.0.0.1 -p 6432 -U pgbouncer_admin pgbouncer -c "SHOW POOLS; SHOW STATS;"
```

## 常见误区与巡检要点

1. **etcd 与 PostgreSQL 混部在同一批重 I/O 磁盘上**：etcd 对磁盘 `fsync` 延迟极度敏感（超过 100ms 即可能丢失心跳），若与高写入 PG 共用普通盘，一次 Checkpoint 刷脏就能触发 etcd 失联进而引发 Patroni 误切主！etcd 必须独立小规格主机 + 独占低延迟 SSD。
2. **老版本 PgBouncer 事务模式下误开 JDBC/Go Prepared Statement**：PgBouncer `< 1.21` 在 `transaction` 模式下执行服务端预处理语句会随机报错 `prepared statement "S_1" already exists / does not exist`；务必升级至 **PgBouncer 1.21+** 并配置 `max_prepared_statements`，或在驱动侧加 `preferQueryMode=simple` / `prepareThreshold=0`。
3. **只放 2 个 etcd 节点以为是高可用**：2 节点 Raft 集群容错数为 `0`（挂 1 台即丢多数派，比单机更脆！），etcd 必须部署 **3 节点（容挂 1）或 5 节点（容挂 2）**。
