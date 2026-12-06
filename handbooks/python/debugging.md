## 制作最小复现

把示例保存为 debug_report.py。正常数据带有延迟字段，另一条写成了超时占位符，直接运行会抛出 ValueError。

~~~python
def count_slow(records, threshold):
    total = 0
    for record in records:
        service, latency = record.split(",", 1)
        if int(latency) > threshold:
            total += 1
    return total

print(count_slow(["api,120", "worker,timeout"], 100))
~~~

## 用 pdb 检查崩溃现场

~~~bash
python -m pdb debug_report.py
~~~

在提示符输入 continue，脚本出错后用 where 查看调用栈，输入 p record、p latency 查看当前记录与转换前的值，输入 q 退出。定位后应明确为超时选择单独计数、跳过并记录或返回数据错误。至少补一条包含 timeout 的测试来固定所选行为。
