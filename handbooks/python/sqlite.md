## 创建可重复运行的练习库

使用内存库避免产生文件。将路径换成 checks.db 才会持久保存；届时可用主键或唯一键约束避免重复导入。

~~~python
import sqlite3
from contextlib import closing

with closing(sqlite3.connect(":memory:")) as db:
    with db:
        db.execute("CREATE TABLE checks (service TEXT NOT NULL, status INTEGER NOT NULL)")
        db.executemany(
            "INSERT INTO checks VALUES (?, ?)",
            [("web", 200), ("db", 503), ("db", 504)],
        )
    rows = db.execute(
        "SELECT service, COUNT(*) FROM checks WHERE status >= ? GROUP BY service",
        (500,),
    ).fetchall()

assert rows == [("db", 2)]
print(rows)
~~~

## 常见错误

为值使用 ? 占位符，不把外部输入拼到 SQL 中。with db 负责已有事务的提交或回滚，closing 负责关闭连接。试着在同一写入事务内插入违反 NOT NULL 约束的记录，并观察该事务回滚后的行数。
