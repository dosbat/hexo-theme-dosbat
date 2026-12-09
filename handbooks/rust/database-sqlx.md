## SQLx 异步架构与连接池核心参数调优

在 Rust 异步生态中，**SQLx** 是纯 Rust 编写的异步 SQL 工具包，直接基于 Tokio 异步 I/O，不依赖 C 驱动（`libpq` / `libmysqlclient`），同时支持 PostgreSQL、MySQL、SQLite，并保留对原生 SQL 的完全掌控力。

生产环境切忌用 `PgPool::connect(url)` 吃默认参数上线——默认值在高并发或云数据库主从切换时会引发连接耗尽、半开 TCP 句柄僵死与请求雪崩。务必通过 `PgPoolOptions` 显式配置全套生命周期参数：

```rust
use sqlx::postgres::{PgConnectOptions, PgPoolOptions};
use sqlx::{ConnectOptions, PgPool};
use std::str::FromStr;
use std::time::Duration;
use tracing::log::LevelFilter;

pub async fn init_pg_pool(database_url: &str) -> Result<PgPool, sqlx::Error> {
    let connect_opts = PgConnectOptions::from_str(database_url)?
        .application_name("order-service")
        // 超过 200ms 的慢 SQL 自动打 WARN 日志，常规语句降级为 DEBUG
        .log_statements(LevelFilter::Debug)
        .log_slow_statements(LevelFilter::Warn, Duration::from_millis(200));

    PgPoolOptions::new()
        .max_connections(30)
        .min_connections(5)
        .acquire_timeout(Duration::from_secs(3))
        .idle_timeout(Duration::from_secs(300))
        .max_lifetime(Duration::from_secs(1800))
        .test_before_acquire(true)
        .connect_with(connect_opts)
        .await
}
```

各参数在生产环境中的调优基准如下表所示：

| 参数 | 推荐范围 | 工程意义与风险说明 |
| --- | --- | --- |
| `max_connections` | `10 ~ 50`（按实例数反推） | 必须满足 `副本数 * max_connections < DB max_connections * 0.8`，为迁移与运维留余量 |
| `min_connections` | `2 ~ 8` | 预热常驻连接，避免冷启动或早高峰瞬时建连毛刺 |
| `acquire_timeout` | `2s ~ 5s` | 池满时快速失败并向上游返回 `503`，切忌用默认 30s 拖垮整个网关 |
| `idle_timeout` | `5m ~ 10m` | 回收空闲连接，须严格小于云厂商 NAT/LB 空闲断连时间（常见 15m） |
| `max_lifetime` | `30m ~ 60m` | 周期性滚动重建连接，缓解 RDS 只读副本 DNS 变更或服务端内存老化 |
| `test_before_acquire` | 默认 `true` | 借出前校验连接健康；超低延迟内网且有重试机制时可按压测结果评估 |

## 编译期 SQL 静态检查：query_as! vs query_as

SQLx 最具特色的工程能力是**编译期 SQL 校验**：宏 `sqlx::query!` / `sqlx::query_as!` 在 `cargo check` 阶段连接数据库（或读取离线元数据），让数据库引擎真实 `PREPARE` 这条语句，验证表名、列名、语法、参数个数、返回值类型以及 `NULL` 可空性，把拼写错误与字段类型漂移提前扼杀在编译期。

```rust
use chrono::{DateTime, Utc};
use sqlx::{FromRow, PgPool};
use uuid::Uuid;

#[derive(Debug, FromRow)]
pub struct OrderRow {
    pub id: Uuid,
    pub tenant_id: i64,
    pub amount_cents: i64,
    pub status: String,
    pub created_at: DateTime<Utc>,
}

/// 方式 A：编译期宏校验（推荐用于固定结构的静态 SQL）
pub async fn find_order_checked(pool: &PgPool, id: Uuid) -> Result<Option<OrderRow>, sqlx::Error> {
    sqlx::query_as!(
        OrderRow,
        r#"
        SELECT id, tenant_id, amount_cents, status, created_at
        FROM orders
        WHERE id = $1
        "#,
        id
    )
    .fetch_optional(pool)
    .await
}

/// 方式 B：运行期绑定（适合动态筛选条件或需要零 DB 依赖的通用库）
pub async fn find_orders_by_status(
    pool: &PgPool,
    tenant_id: i64,
    status: &str,
    limit: i64,
) -> Result<Vec<OrderRow>, sqlx::Error> {
    sqlx::query_as::<_, OrderRow>(
        "SELECT id, tenant_id, amount_cents, status, created_at \
         FROM orders WHERE tenant_id = $1 AND status = $2 \
         ORDER BY created_at DESC LIMIT $3",
    )
    .bind(tenant_id)
    .bind(status)
    .bind(limit)
    .fetch_all(pool)
    .await
}
```

CI/Docker 构建机通常无法直连开发库，此时通过 `sqlx-cli` 启用 **Offline 模式**，将查询元数据缓存在 `.sqlx/` 目录并提交进 Git：

```bash
# 本地开发库存在且已执行迁移后，生成离线校验元数据
cargo install sqlx-cli --no-default-features --features native-tls,postgres
cargo sqlx migrate run
cargo sqlx prepare --workspace

# CI 构建阶段完全无需数据库连接，开启 SQLX_OFFLINE=true 即可通过编译期校验
SQLX_OFFLINE=true cargo build --release
```

> **选型建议**：静态核心 SQL 优先使用 `query_as!` + `SQLX_OFFLINE=true`；当存在动态 `WHERE` 组合条件或动态排序列时，改用 `QueryBuilder` + `query_as`，严禁对用户输入做 `format!` 字符串拼接 SQL。

## 参数绑定防注入、类型映射与自定义枚举

SQLx 的 `.bind(...)` 与宏参数均走数据库二进制协议的参数化查询（Prepared Statement），用户输入永远作为纯数据值传输，从协议层彻底杜绝 SQL 注入。

对于高并发微服务，务必注意以下类型映射与防坑细节：

- **金额严禁用 `f64`**：PostgreSQL `NUMERIC` 映射为 `rust_decimal::Decimal` 或直接用 `BIGINT` 存分（`amount_cents: i64`）。
- **JSONB 字段**：使用 `sqlx::types::Json<MyPayload>` 实现自动序列化与反序列化。
- **PostgreSQL 自定义 ENUM**：为 Rust 枚举派生 `#[derive(sqlx::Type)]` 并指定 `#[sqlx(type_name = "order_status", rename_all = "snake_case")]`，避免硬编码魔法字符串。
- **动态列名/排序方向**：`ORDER BY` 列名无法通过 `$1` 绑定，必须通过 Rust `enum SortField` 匹配白名单常量字符串后再拼接。

## 显式事务、Drop 自动回滚与保存点

SQLx 通过 `pool.begin().await` 开启显式事务，返回 `Transaction<'_, Postgres>`。它完美契合 Rust RAII 语义：**只要未显式调用 `tx.commit().await`，无论是中途 `?` 提前返回错误还是任务被超时取消导致 `tx` 被 `drop`，连接归还时都会自动向数据库发送 `ROLLBACK`**。

```rust
use sqlx::{PgPool, Postgres, Transaction};
use uuid::Uuid;

pub async fn deduct_and_create_order(
    pool: &PgPool,
    account_id: i64,
    order_id: Uuid,
    amount_cents: i64,
) -> Result<(), sqlx::Error> {
    let mut tx: Transaction<'_, Postgres> = pool.begin().await?;

    // 使用 FOR UPDATE 锁定账户行，防止并发扣减超卖
    let balance: i64 = sqlx::query_scalar(
        "SELECT balance_cents FROM accounts WHERE id = $1 FOR UPDATE",
    )
    .bind(account_id)
    .fetch_one(&mut *tx)
    .await?;

    if balance < amount_cents {
        // 直接返回错误，tx 离开作用域自动回滚，无需手写 rollback
        return Err(sqlx::Error::RowNotFound);
    }

    sqlx::query("UPDATE accounts SET balance_cents = balance_cents - $1 WHERE id = $2")
        .bind(amount_cents)
        .bind(account_id)
        .execute(&mut *tx)
        .await?;

    sqlx::query("INSERT INTO orders (id, account_id, amount_cents) VALUES ($1, $2, $3)")
        .bind(order_id)
        .bind(account_id)
        .bind(amount_cents)
        .execute(&mut *tx)
        .await?;

    // 唯有此处 commit 成功才持久化变更
    tx.commit().await?;
    Ok(())
}
```

> **关键细节**：在事务中执行查询时，传给 `.fetch_one` / `.execute` 的执行器必须是 `&mut *tx`，**绝不能**把外层 `pool` 传进事务体，否则该条 SQL 会在独立连接上脱离事务执行，且池满时极易引发**单进程自死锁**。若需局部回滚，可在事务内调用 `let mut sp = tx.begin().await?;` 创建嵌套 `SAVEPOINT`。

## 批量写入（QueryBuilder）与消灭 N+1 查询

循环逐条执行 `INSERT` 或在列表循环内逐条查询关联子表（N+1 查询）会造成成百上千次网络往返（RTT），是异步服务数据库延迟飙升的头号元凶。

SQLx 提供 `QueryBuilder` 以类型安全且参数化的方式构造批量 `INSERT`，同时配合 PostgreSQL 的 `ANY($1)` 实现单次往返批量加载：

```rust
use sqlx::{PgPool, Postgres, QueryBuilder};

pub struct MetricItem {
    pub service: String,
    pub latency_ms: i32,
}

/// 批量插入：单次 RTT 写入多行（注意单条 SQL 参数总数不得超过 PG 的 65535 上限）
pub async fn batch_insert_metrics(
    pool: &PgPool,
    items: &[MetricItem],
) -> Result<u64, sqlx::Error> {
    if items.is_empty() {
        return Ok(0);
    }
    let mut total_rows = 0u64;
    // 每批 500 行（2 列 = 1000 参数），远低于 PostgreSQL 65535 绑定参数上限
    for chunk in items.chunks(500) {
        let mut qb: QueryBuilder<Postgres> =
            QueryBuilder::new("INSERT INTO service_metrics (service, latency_ms) ");

        qb.push_values(chunk, |mut b, item| {
            b.push_bind(&item.service).push_bind(item.latency_ms);
        });

        let res = qb.build().execute(pool).await?;
        total_rows += res.rows_affected();
    }
    Ok(total_rows)
}

/// 用 WHERE id = ANY($1) 一次查询所有关联记录，彻底消灭 N+1
pub async fn load_accounts_batch(
    pool: &PgPool,
    ids: &[i64],
) -> Result<Vec<(i64, i64)>, sqlx::Error> {
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    sqlx::query_as("SELECT id, balance_cents FROM accounts WHERE id = ANY($1)")
        .bind(ids)
        .fetch_all(pool)
        .await
}
```

## 生产排障清单

- **事务内严禁调用外部 HTTP/RPC**：远程接口超时会把数据库连接长期锁死并持有行锁，应遵循“先做外部校验或落本地状态 -> 短事务提交 -> 异步发事件（Outbox 模式）”的边界。
- **PgBouncer 事务池兼容问题**：若前端挂载了 PgBouncer（`transaction` pooling 模式），必须在 `PgConnectOptions` 中设置 `.statement_cache_capacity(0)`，否则不同会话复用连接时会频繁报 `prepared statement "sqlx_s_1" already exists` 或 `does not exist`。
- **迁移脚本幂等与锁控制**：上线 `sqlx::migrate!("./migrations").run(&pool)` 前检查 DDL 是否会加 `ACCESS EXCLUSIVE` 锁；大表加索引务必在独立非事务迁移脚本中使用 `CREATE INDEX CONCURRENTLY`。
