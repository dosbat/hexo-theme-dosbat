## `database/sql` 连接池架构与四参数调优

`*sql.DB` **不是单条数据库连接**，而是线程安全的连接池句柄，整个服务进程对同一个数据库集群应当只初始化并复用一个 `*sql.DB` 实例。注意 `sql.Open()` 仅校验驱动与 DSN 格式，不会真正建立网络连接，启动时需调用 `db.PingContext(ctx)` 探活。

```go
package store

import (
	"context"
	"database/sql"
	"fmt"
	"time"
)

func OpenDB(ctx context.Context, dsn string) (*sql.DB, error) {
	db, err := sql.Open("pgx", dsn) // MySQL 可用 "mysql" (go-sql-driver/mysql)
	if err != nil {
		return nil, fmt.Errorf("sql open: %w", err)
	}

	db.SetMaxOpenConns(40)                 // 最大打开连接数（防止打爆 DB max_connections）
	db.SetMaxIdleConns(20)                 // 最大空闲连接数（建议 <= MaxOpenConns）
	db.SetConnMaxLifetime(30 * time.Minute) // 连接最长存活时间（必须小于 DB wait_timeout / 代理超时）
	db.SetConnMaxIdleTime(5 * time.Minute)  // 空闲连接最长保留时间，及时回收低峰期连接

	pingCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	if err := db.PingContext(pingCtx); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("db ping: %w", err)
	}
	return db, nil
}
```

| 连接池参数 | 默认值 | 线上风险与推荐策略 |
| --- | --- | --- |
| `SetMaxOpenConns` | `0`（无限制） | 流量突发时瞬间耗尽 DB 连接数；按 `DB 上限 / 服务副本数 * 0.8` 评估设定 |
| `SetMaxIdleConns` | `2` | 过小会导致高并发下频繁建连/断连（TCP + 鉴权抖动）；通常设为 `MaxOpenConns` 的 50%–100% |
| `SetConnMaxLifetime` | `0`（永不过期） | 易命中 MySQL `wait_timeout` 或主从切流后连向旧主库；建议设为 `5m–30m` |
| `SetConnMaxIdleTime` | `0`（永不回收） | 低谷期占着连接不放，且容易被中间防火墙静默断开；建议设为 `3m–10m` |

线上建议定期上报 `db.Stats()` 指标（重点关注 `InUse`、`WaitCount`、`WaitDuration`），一旦 `WaitDuration` 持续飙升说明存在慢 SQL 或连接未释放泄漏。

## 参数占位符防 SQL 注入与空值处理

永远不要用 `fmt.Sprintf` 拼接用户输入构造 SQL。使用驱动参数占位符（MySQL 用 `?`，PostgreSQL 用 `$1, $2`）既可彻底阻断 SQL 注入，又能让数据库复用执行计划。

处理数据库可为 `NULL` 的列时，Go 的基础类型（`string`、`int64`）无法直接 `Scan` `NULL` 值（会报错 `converting NULL to string is unsupported`），应使用 `sql.NullString`、`sql.NullTime` 或 Go 1.22+ 泛型类型 `sql.Null[T]`：

```go
type User struct {
	ID       int64
	Email    string
	Nickname sql.NullString // Go 1.22+ 也可用 sql.Null[string]
}

func GetUserByID(ctx context.Context, db *sql.DB, id int64) (User, error) {
	const q = `SELECT id, email, nickname FROM users WHERE id = $1`
	var u User
	err := db.QueryRowContext(ctx, q, id).Scan(&u.ID, &u.Email, &u.Nickname)
	if errors.Is(err, sql.ErrNoRows) {
		return User{}, ErrUserNotFound // 转换为领域错误，避免向上泄漏驱动细节
	}
	if err != nil {
		return User{}, fmt.Errorf("query user %d: %w", id, err)
	}
	return u, nil
}
```

## 多行查询：`rows.Close()` 与 `rows.Err()` 必查

`db.QueryContext` 返回的 `*sql.Rows` 会**持续占用一条底层数据库连接**，直到迭代结束或显式关闭。两个高频生产故障点：一是忘记 `defer rows.Close()` 导致连接池彻底耗尽；二是未检查 `rows.Err()` 导致网络中途断开被误判为“正常查到部分数据”。

```go
func ListRecentOrders(ctx context.Context, db *sql.DB, uid int64, limit int) ([]Order, error) {
	const q = `SELECT id, amount, status FROM orders WHERE user_id = $1 ORDER BY id DESC LIMIT $2`
	rows, err := db.QueryContext(ctx, q, uid, limit)
	if err != nil {
		return nil, fmt.Errorf("query orders: %w", err)
	}
	defer rows.Close()

	orders := make([]Order, 0, limit)
	for rows.Next() {
		var o Order
		if err := rows.Scan(&o.ID, &o.Amount, &o.Status); err != nil {
			return nil, fmt.Errorf("scan order: %w", err)
		}
		orders = append(orders, o)
	}
	// 必须检查迭代过程中是否发生网络中断或上下文超时！
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate orders: %w", err)
	}
	return orders, nil
}
```

## 带 `defer tx.Rollback()` 的安全事务模板

手动编写 `tx.Begin` / `tx.Rollback` / `tx.Commit` 时，一旦中间路径 `return` 或发生 `panic` 忘记回滚，事务和行锁会一直挂起直至连接超时。最佳实践是封装统一的 `WithTx` 辅助函数：

```go
func WithTx(ctx context.Context, db *sql.DB, opts *sql.TxOptions, fn func(tx *sql.Tx) error) (err error) {
	tx, err := db.BeginTx(ctx, opts)
	if err != nil {
		return fmt.Errorf("begin tx: %w", err)
	}
	defer func() {
		if p := recover(); p != nil {
			_ = tx.Rollback()
			panic(p) // 回滚后再继续抛出 panic，保证锁与连接释放
		}
		if err != nil {
			// 回滚失败时保留主错误并合并记录
			if rbErr := tx.Rollback(); rbErr != nil && !errors.Is(rbErr, sql.ErrTxDone) {
				err = errors.Join(err, fmt.Errorf("rollback tx: %w", rbErr))
			}
		}
	}()

	if err = fn(tx); err != nil {
		return err
	}
	if err = tx.Commit(); err != nil {
		return fmt.Errorf("commit tx: %w", err)
	}
	return nil
}
```

### 数据库访问高频避坑

- **切勿在事务内调用外部 HTTP/RPC**：长事务会拉长行锁持有时间并迅速占满连接池，应将外部调用移到事务外，配合本地消息表或状态机保证最终一致。
- **动态 `IN (?, ?, ?)` 列表**：标准库不会自动展开切片为多个占位符，若列表为空需提前短路返回，非空时动态生成占位符或使用 PostgreSQL `= ANY($1)` 数组参数。
- **始终传递 `Context`**：全面使用 `QueryContext` / `ExecContext` / `BeginTx`，禁用无 `Context` 版本，确保上游请求取消或超时时能及时中止数据库慢查询。
