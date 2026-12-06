## 逐次产生固定大小的批次

每读取一条记录就处理一条记录。只有当前批次驻留在本函数内存中，最后不足一批的记录也要输出。

~~~python
from itertools import islice

def batches(values, size):
    if size < 1:
        raise ValueError("batch size must be positive")
    iterator = iter(values)
    while batch := list(islice(iterator, size)):
        yield batch

rows = (line.strip() for line in [" ok ", "warn", "error"])
assert list(batches(rows, 2)) == [["ok", "warn"], ["error"]]
assert list(rows) == []
~~~

将列表替换成打开的文件对象即可读取大日志。应在 with 语句块内消费生成器，文件关闭后继续迭代会报错。生产脚本也应避免用 list() 收集所有批次，可逐批交给写入函数。

## 练习

用 0 条、1 条、恰好 2 条和 3 条记录测试上述函数，再传入 size=0 验证错误路径。重复处理同一文件时重新打开它或明确移动文件位置。
