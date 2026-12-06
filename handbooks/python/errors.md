## 测试正常值和失败路径

将前面函数章节的示例保存为 report.py。下面的 test_report.py 同时验证正常值、空输入和非法计数。

~~~python
import unittest
from report import percentage

class PercentageTest(unittest.TestCase):
    def test_regular_and_empty(self):
        self.assertEqual(percentage(3, 20), 15.0)
        self.assertEqual(percentage(0, 0), 0.0)

    def test_invalid_counts(self):
        with self.assertRaises(ValueError):
            percentage(4, 3)
~~~

运行 `python -m unittest -v`，预期通过两项测试。异常处理应包住确实可恢复的操作，例如读取文件时区分 FileNotFoundError 与 PermissionError。

## 诊断顺序

先看 traceback 最后一行的异常类型和信息，再沿调用栈找到自己的代码。需要保留调用栈时在 except 块使用 logging.exception。日志记录操作、路径和必要的上下文，避免输出密码、令牌或完整配置。
