## SQLite 的定位与生产级连接初始化

SQLite 并非只能用来写玩具脚本：对于单机巡检台账、本地缓存索引、CLI 状态存储、边缘节点指标库以及中小流量读多写少服务，内置在 Python 标准库中的 **`sqlite3`** 零部署、零网络往返，单表轻松承载千万行数据。然而，SQLite 默认配置偏向最保守的桌面兼容模式，若不显式初始化关键 `PRAGMA`，极易在并发读写时频繁遭遇 `sqlite3.OperationalError: database is locked`，或者静默放行破坏外键约束的脏数据。

每个新建数据库连接都应第一时间执行以下四项基础调优：

| PRAGMA / 属性 | 推荐配置 | 核心作用 |
| :--- | :--- | :--- |
| `PRAGMA journal_mode = WAL;` | 启用预写日志（Write-Ahead Logging） | 读操作与写操作互不阻塞，大幅提升并发吞吐与崩溃恢复安全性 |
| `PRAGMA busy_timeout = 5000;` | 锁等待超时 5000 ms | 写入竞争时自动重试等待，避免瞬时冲突直接抛 `database is locked` |
| `PRAGMA foreign_keys = ON;` | 强制开启外键约束 | SQLite 默认为关闭！必须按连接开启，防止孤儿记录产生 |
| `PRAGMA synchronous = NORMAL;` | 配合 WAL 使用 | 在保证进程崩溃数据不损坏的前提下显著降低每事务 `fsync` 延迟 |
| `conn.row_factory = sqlite3.Row` | 返回类字典行对象 | 支持按列名 `row["host"]` 访问，摆脱脆弱的下标 `row[2]` |

```python
from __future__ import annotations

from pathlib import Path
import sqlite3


def open_db(db_path: Path) -> sqlite3.Connection:
    db_path.parent.mkdir(parents=True, exist_ok=True)
    # timeout 同时配置 sqlite3 驱动层的锁等待时间（秒）
    conn = sqlite3.connect(db_path, timeout=5.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode = WAL;")
    conn.execute("PRAGMA synchronous = NORMAL;")
    conn.execute("PRAGMA foreign_keys = ON;")
    conn.execute("PRAGMA busy_timeout = 5000;")
    return conn
```

## 参数绑定防注入与批量事务写入

防 SQL 注入只有一条铁律：**永远不要用 f-string、`%` 或 `+` 将外部数据拼进 SQL 语句，始终使用位置占位符 `?` 或命名占位符 `:name`**。数据库驱动会将参数与 SQL 语法树分离传输，不仅绝对安全，还能让 SQLite 复用预编译语句计划。注意：占位符仅能绑定**数据值**，不能绑定表名或列名；若需动态表名/排序字段，必须通过严格的静态白名单集合校验后再拼接。

对于大批量导入（几千到数十万行），如果在循环中每插入一行就提交一次事务，每次提交都要触发磁盘同步，每秒往往只能写几十行；而把整批记录包进**单个显式事务 + `executemany()`**，写入速度通常可提升 **100 倍以上**（轻松达到每秒数万至十万行）。

```python
from collections.abc import Iterable
from dataclasses import dataclass


@dataclass(frozen=True, slots=True)
class CheckEvent:
    host: str
    service: str
    status: int
    latency_ms: int
    checked_at: str  # 统一存储 UTC ISO-8601 字符串


SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS check_events (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    host        TEXT    NOT NULL,
    service     TEXT    NOT NULL,
    status      INTEGER NOT NULL,
    latency_ms  INTEGER NOT NULL CHECK (latency_ms >= 0),
    checked_at  TEXT    NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_check_events_host_time
    ON check_events (host, checked_at DESC);
"""


def init_schema(conn: sqlite3.Connection) -> None:
    with conn:
        conn.executescript(SCHEMA_SQL)


def bulk_insert_events(conn: sqlite3.Connection, events: Iterable[CheckEvent]) -> int:
    rows = [
        {
            "host": e.host,
            "service": e.service,
            "status": e.status,
            "latency_ms": e.latency_ms,
            "checked_at": e.checked_at,
        }
        for e in events
    ]
    if not rows:
        return 0
    with conn:
        cursor = conn.executemany(
            """
            INSERT INTO check_events (host, service, status, latency_ms, checked_at)
            VALUES (:host, :service, :status, :latency_ms, :checked_at)
            """,
            rows,
        )
        return cursor.rowcount
```

## 理解 `with conn:` 事务陷阱与 `isolation_level`

Python `sqlite3` 有两个让无数工程师踩坑的隐蔽行为：

1. **`with conn:` 只管理事务（提交/回滚），绝不关闭连接！** 退出 `with conn:` 块后文件句柄依然打开，仍需在最外层配合 `contextlib.closing(conn)` 或 `try ... finally: conn.close()` 释放资源。
2. **默认 `isolation_level=""` 的隐式事务行为**：在传统模式（非 Python 3.12 `autocommit=False` 新 API）下，`sqlite3` 只会在 DML（`INSERT`/`UPDATE`/`DELETE`）前隐式开启 `BEGIN`，而在 DDL（`CREATE`/`ALTER`）或只读 `SELECT` 前不会自动开事务。如果并发写入方先执行 `SELECT` 再执行 `UPDATE`（读后写升级锁），可能立刻遇到 `SQLITE_BUSY` 且不走 `busy_timeout` 等待！

稳妥的并发写事务做法是设置 `isolation_level=None`（手动管理事务边界），并在写操作前显式执行 **`BEGIN IMMEDIATE`**——它在事务开始瞬间就申请写锁，若锁被占用会老老实实遵循 `busy_timeout` 排队等待：

```python
from collections.abc import Iterator
from contextlib import contextmanager
import sqlite3


@contextmanager
def write_transaction(conn: sqlite3.Connection) -> Iterator[sqlite3.Cursor]:
    """要求 conn 以 isolation_level=None 打开，使用 BEGIN IMMEDIATE 规避锁升级死锁。"""
    cur = conn.cursor()
    cur.execute("BEGIN IMMEDIATE;")
    try:
        yield cur
    except Exception:
        conn.execute("ROLLBACK;")
        raise
    else:
        conn.execute("COMMIT;")
    finally:
        cur.close()
```

## 聚合查询、索引设计与 `EXPLAIN QUERY PLAN`

当历史记录增长到百万级时，全表扫描（`SCAN check_events`）会让查询延迟从毫秒级恶化到数秒级。任何高频过滤或排序 SQL 上线前，都应用 `EXPLAIN QUERY PLAN` 验证是否真正命中了复合索引：

```sql
-- 检查指定主机最近 100 条异常记录的执行计划
EXPLAIN QUERY PLAN
SELECT host, service, status, latency_ms, checked_at
FROM check_events
WHERE host = 'web-01' AND checked_at >= '2026-12-01T00:00:00Z'
ORDER BY checked_at DESC
LIMIT 100;
```

理想输出应包含 `SEARCH check_events USING INDEX idx_check_events_host_time (host=? AND checked_at>?)`，而不是 `SCAN check_events` 或额外的 `USE TEMP B-TREE FOR ORDER BY`。

## 在线热备份：`conn.backup()`

切勿对正在写入的 WAL 模式 SQLite 数据库直接执行 `cp app.db app.db.bak`！在 WAL 模式下，最新提交的数据位于同目录的 `app.db-wal` 与 `app.db-shm` 文件中，直接拷贝主文件不仅会丢数据，还极可能得到损坏的数据库副本。正确做法是使用标准库内置的 **`conn.backup()`** 在线备份 API，它通过 SQLite 页级锁安全拷贝一致快照，不阻塞线上读请求：

```python
from pathlib import Path
import sqlite3


def online_backup(src_db: Path, dst_db: Path) -> None:
    dst_db.parent.mkdir(parents=True, exist_ok=True)
    with sqlite3.connect(src_db) as src, sqlite3.connect(dst_db) as dst:
        # pages=250 + sleep=0.05 分片拷贝，避免长时间占用锁影响线上写入
        src.backup(dst, pages=250, sleep=0.05)
```

```bash
# 使用 CLI 快速检查数据库完整性与当前日志模式
python3 -c "import sqlite3; c=sqlite3.connect('ops.db'); print(c.execute('PRAGMA integrity_check;').fetchall()); print(c.execute('PRAGMA journal_mode;').fetchall())"
```

## 常见故障与限制边界

- **不要把 SQLite 数据库放在 NFS / SMB / 容器跨节点共享网络盘上**：网络文件系统普遍缺乏可靠的 POSIX 文件锁语义，多节点同时写入必然导致数据库损坏。跨主机共享写入请迁移至 PostgreSQL 或 MySQL。
- **跨线程复用同一个 `Connection` 报错 `ProgrammingError`**：`sqlite3` 连接对象默认绑定创建它的线程，多线程环境应使用每线程独立连接（`threading.local`）或将写入收拢到单一队列工作线程。
- **忘记 `VACUUM` 不会自动回收文件体积**：删除大量历史数据后，SQLite 仅把空闲页标记为可复用而不缩小磁盘文件；定期维护窗口可执行 `PRAGMA optimize;` 更新统计信息，必要时在低峰期执行 `VACUUM;` 整理碎片。
