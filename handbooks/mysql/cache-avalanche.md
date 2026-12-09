## 缓存雪崩、击穿直打 MySQL 的连锁崩塌路径

在高并发互联网架构中，Redis 通常承担了 `90%~99%` 的读流量，MySQL 作为最终持久层只负责写操作与少量回源读。一旦缓存层出现异常，瞬间放大 `10~100` 倍的查询流量直接击穿到 MySQL，极易触发从应用到数据库的**多米诺骨牌式雪崩**：

1. **流量洪峰直打 DB**：热点 Key 过期或大量 Key 同时失效，数千并发线程同时向 MySQL 发起相同或高成本查询。
2. **连接池耗尽与排队**：应用侧数据库连接池（如 HikariCP）迅速打满，业务线程阻塞等待连接，接口响应时间（RT）从 `5ms` 飙升至 `3~10s`。
3. **MySQL 线程上下文切换风暴**：`Threads_running` 激增超过 CPU 核心数数倍，InnoDB 内部 `Buffer Pool`、`trx_sys`、`btr_search_latch` 锁竞争剧烈，有效吞吐量不升反降（性能悬崖）。
4. **重试风暴二次放大**：上游网关、RPC 客户端触发超时重试，将原本 `1x` 的流量放大成 `3x~5x`，最终触发 `ERROR 1040 (HY000): Too many connections`，整个核心链路彻底不可用。

| 异常类型 | 典型诱因 | MySQL 侧核心表征 | 优先止血手段 |
| :--- | :--- | :--- | :--- |
| **缓存雪崩** | 大批量 Key 设置相同 TTL 同时过期，或 Redis 集群宕机 | 全局 QPS 突增、CPU 100%、`Threads_running` 飙升、连接池打满 | 过期时间加随机抖动 + 应用多级本地缓存 + MySQL 查询超时熔断 |
| **缓存击穿** | 单个超高频热点 Key（如秒杀商品、大 V 主页）过期瞬间并发回源 | 单条 SQL 并发执行数百次、同一数据页逻辑读飙升、热点行锁争抢 | 应用侧互斥锁 / Go `singleflight` 合并回源 + 逻辑过期异步刷新 |
| **缓存穿透** | 恶意请求或 Bug 频繁查询不存在的 ID，缓存与 DB 均未命中 | 大量无效主键/二级索引点查，慢日志增多但返回 `0` 行 | 布隆过滤器拦截 + 缓存短 TTL 空对象（如 `NULL` 缓存 60s） |

## MySQL 8.0 查询级超时熔断与账号资源上限

防雪崩不能只依赖应用自律，**MySQL 服务端必须具备自我保护的“保险丝”**。MySQL 8.0 原生支持毫秒级只读查询超时 `max_execution_time`，结合锁超时与单账号连接配额，可第一时间掐断异常雪崩查询：

```ini
# /etc/my.cnf 抗雪崩与自我保护基线参数
[mysqld]
# 1. 全局 SELECT 语句最大执行时间（单位：毫秒，0 表示不限制；仅对只读 SELECT 生效）
max_execution_time             = 3000

# 2. InnoDB 行锁等待超时（默认 50s 过长，高并发核心库建议压至 5~10s，快速失败释放线程）
innodb_lock_wait_timeout       = 8

# 3. 元数据锁（MDL）等待超时（默认 31536000s = 1 年！务必收紧防止 DDL 阻塞全库连接）
lock_wait_timeout              = 30

# 4. 最大连接数与独立管理员应急通道（防止连接打满后 DBA 无法登录止血）
max_connections                = 2000
admin_address                  = 127.0.0.1
admin_port                     = 33062

# 5. 空闲连接回收（略大于应用连接池 maxLifetime，避免半开僵尸连接堆积）
wait_timeout                   = 600
interactive_timeout            = 600
```

针对不同业务类型，还可以在 SQL 层面使用优化器 Hint 覆盖超时，并在账号层面做硬配额隔离：

```sql
-- 1. 为不同业务池创建独立账号并施加硬性最大连接数上限，防止非核心业务挤爆全实例
ALTER USER 'app_core'@'10.0.%'   WITH MAX_USER_CONNECTIONS 1200;
ALTER USER 'app_report'@'10.0.%' WITH MAX_USER_CONNECTIONS 80;
ALTER USER 'app_async'@'10.0.%'  WITH MAX_USER_CONNECTIONS 150;

-- 2. 单条核心高频查询通过 Hint 设定更严格的 800ms 熔断阈值（超时返回 Error 3024）
SELECT /*+ MAX_EXECUTION_TIME(800) */
  id, sku_id, price, stock_status
FROM t_product
WHERE category_id = 108 AND status = 1
ORDER BY sales_score DESC
LIMIT 20;

-- 3. 应急止血：线上遇雪崩时可动态收紧全局 SELECT 超时，无需重启实例
SET GLOBAL max_execution_time = 1500;
```

> 关键避坑：`max_execution_time` **只对顶层只读 `SELECT` 生效**，对 `UPDATE` / `DELETE` / 存储过程内部语句不生效；写事务保护需依赖 `innodb_lock_wait_timeout`、应用侧 JDBC/驱动 `socketTimeout` 以及严格控制在事务中不夹杂外部 RPC 调用。

## 应用侧连接池物理隔离与超时分层配置

大量生产故障并非核心交易本身压垮了数据库，而是**一条后台导出报表 SQL 或异步对账任务占满了共享连接池**，导致登录、下单、支付等核心链路集体无连接可用。生产环境必须落实 **舱壁隔离（Bulkhead Pattern）**：

1. **连接池物理隔离**：将数据源至少拆分为三套独立连接池与独立 MySQL 账号——`core-rw`（核心交易写主库）、`core-ro`（高频读走只读从库）、`batch-ro`（报表/定时任务/运营后台走专用离线从库）。
2. **严禁盲目调大连接池**：MySQL 并发吞吐拐点通常在 `CPU 核数 * 2 ~ 4` 附近。若 50 个应用 Pod 每个配 `maximumPoolSize=100`，一旦抖动瞬间涌入 `5000` 个活跃请求，只会加速 MySQL CPU 上下文切换死亡。单 Pod 核心池通常控制在 `10~30` 之间，确保全集群总连接上限 `< MySQL max_connections * 0.7`。
3. **全链路超时逐层递减**：必须保证 **网关超时 > 接口超时 > 驱动 Socket 超时 > MySQL `max_execution_time` > 连接获取超时**，避免数据库还在执行、上游已放弃并重试。

```yaml
# Spring Boot + HikariCP 多数据源隔离与超时分层配置示例
spring:
  datasource:
    core-rw:
      jdbc-url: jdbc:mysql://10.0.10.10:3306/app_core?useUnicode=true&characterEncoding=utf8&connectTimeout=1000&socketTimeout=3500&rewriteBatchedStatements=true
      username: app_core
      password: ${DB_CORE_PASS}
      hikari:
        pool-name: pool-core-rw
        minimum-idle: 8
        maximum-pool-size: 24         # 按集群 Pod 数核算总量，严禁无脑设 100+
        connection-timeout: 1500      # 1.5s 拿不到连接立即快速失败，避免 Tomcat 线程积压
        idle-timeout: 300000          # 5 分钟回收空闲连接
        max-lifetime: 540000          # 必须小于 MySQL wait_timeout(600s) 至少 30~60s
        leak-detection-threshold: 10000 # 连接借出超 10s 未归还打印堆栈告警
    batch-ro:
      jdbc-url: jdbc:mysql://10.0.10.14:3306/app_core?connectTimeout=2000&socketTimeout=30000
      username: app_report
      password: ${DB_REPORT_PASS}
      hikari:
        pool-name: pool-batch-ro
        minimum-idle: 2
        maximum-pool-size: 8          # 严格限制后台导出与定时任务并发度
        connection-timeout: 5000
        max-lifetime: 540000
```

## 读写分离、热点限流与故障降级矩阵

在缓存层与 MySQL 之间构建“多级缓冲 + 自动降级”防线，可将雪崩影响压缩在局部非核心模块：

- **TTL 随机打散与永不过期策略**：所有缓存写入附加随机过期偏移量，如 `ttl = 3600 + rand(0, 600)`；超高频配置或头部商品采用逻辑过期字段，由后台单线程异步重建缓存，业务读永不穿透。
- **进程内回源合并（Singleflight）**：对同一个 Key 的并发缓存未命中，同一应用实例内仅放行 1 个协程/线程查库，其余请求阻塞复用该次结果，瞬间将单机并发回源压低 `10~50` 倍。
- **读写分离与从库延迟摘除**：通过 ProxySQL 或中间件健康检查，当只读从库 `Seconds_Behind_Master > 5s` 或并发超限时自动下线该节点；对非核心读接口（如商品推荐、历史评论）触发降级返回静态兜底数据，严禁将全部只读流量回退打爆主库！

| 监控指标 | 预警阈值（黄） | 熔断降级阈值（红） | 自动化/人工联动处置动作 |
| :--- | :--- | :--- | :--- |
| `Threads_running` | `> CPU 核数 * 1.5` | `> CPU 核数 * 3` 持续 10s | 触发应用侧非核心读降级，限制慢接口 QPS |
| `Threads_connected / max_connections` | `> 70%` | `> 85%` | 排查连接泄漏，通过 `33062` 管理端口批量 Kill 空闲/异常慢查询 |
| 核心库 `P99 RT` | `> 50ms` | `> 200ms` 持续 15s | 暂停报表与异步批处理任务，开启热点 Key 本地缓存（Caffeine/L1） |
| Redis 命中率（Hit Ratio） | `< 92%` | `< 80%` | 检查是否发生大面积驱逐/过期/穿透，临时启用限流保护 DB 回源 |

## 基于 Canal 订阅 Binlog 的 MySQL→Redis/ES 最终一致

传统的 **Cache-Aside（先更新数据库，再删除缓存）** 在绝大多数场景足够简单有效，但高并发下仍面临两类棘手问题：**① 更新 DB 成功但删除缓存因网络抖动失败**导致长期脏读；**② 业务代码到处散落缓存清理与 ES 同步逻辑**，耦合极重。

生产核心系统普遍采用 **Canal（伪装成 MySQL 从库订阅 Binlog）+ Kafka + 消费者异步刷新** 架构，实现解耦与最终一致：

```sql
-- 1. MySQL 端前置要求：必须开启 ROW 格式且记录完整行镜像
-- my.cnf: binlog_format = ROW, binlog_row_image = FULL
-- 为 Canal 创建最小权限复制账号
CREATE USER 'canal_cdc'@'10.0.20.%' IDENTIFIED BY 'CanalStrong#2026';
GRANT SELECT, REPLICATION SLAVE, REPLICATION CLIENT ON *.* TO 'canal_cdc'@'10.0.20.%';
FLUSH PRIVILEGES;
```

```properties
# Canal Server 核心实例配置（conf/app_core/instance.properties）
canal.instance.mysql.slaveId = 9001
canal.instance.master.address = 10.0.10.10:3306
canal.instance.dbUsername = canal_cdc
canal.instance.dbPassword = CanalStrong#2026
canal.instance.connectionCharset = UTF-8
canal.instance.gtidon = true
# 仅订阅需要同步缓存/ES 的核心表，大幅降低网络与解析开销
canal.instance.filter.regex = app_core\\.t_product,app_core\\.t_inventory,app_core\\.t_order
canal.mq.topic = mysql_cdc_app_core
# 按主键分区投递 Kafka，保证同一行数据的变更严格按 Binlog 顺序消费
canal.mq.partitionHash = app_core.t_product:id,app_core.t_inventory:sku_id
```

### 异步同步的幂等性与延迟补偿机制

1. **顺序与幂等保证**：Kafka 按主键（如 `sku_id`）哈希路由到同一 Partition，消费者对比消息中的 `updated_at` 或 `version` 版本号（Lua 脚本原子判断）后再写 Redis，彻底避免旧变更覆盖新数据。
2. **失败重试与死信队列（DLQ）**：Redis 抖动或 ES 超时时，消费者将事件投递至阶梯重试 Topic（`5s -> 30s -> 2m`），超过最大重试次数进入死信队列并触发告警。
3. **旁路定时对账补偿**：每日低峰运行轻量级校验任务，抽样或增量扫描近 `24h` 变更记录比对 MySQL 与 Redis/ES 差异并自动修复，兜底极端网络分区导致的漏同步。

## 生产抗雪崩演练与巡检 Checklist

- [ ] **服务端兜底已就位**：已配置 `max_execution_time`、`innodb_lock_wait_timeout`、`lock_wait_timeout` 与独立 `admin_port`，并按角色限制 `MAX_USER_CONNECTIONS`。
- [ ] **连接池严格隔离**：核心交易、只读查询、后台报表/定时任务使用独立数据源与数据库账号；已核算全集群 Pod 总连接数不超过实例上限的 `70%`。
- [ ] **超时与重试合规**：全链路超时逐层收敛；禁止对数据库写超时或连接池超时执行无退避的同步死循环重试。
- [ ] **缓存防击穿/穿透**：热点 Key 已接入 Singleflight 或本地二级缓存，TTL 具备随机抖动，高频空查接口已加空值缓存或布隆过滤器。
- [ ] **CDC 延迟可观测**：Canal 解析延迟（`canal_instance_delay_ms`）与 Kafka 消费积压已接入 Prometheus 告警，异常时支持一键降级为同步删缓存。
