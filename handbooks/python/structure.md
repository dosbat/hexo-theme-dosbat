## 将转换逻辑写成函数

函数接收记录并返回结果，调用者决定如何展示。类型提示帮助编辑器和检查工具理解接口，运行时仍需验证外部输入。

~~~python
def percentage(failed: int, total: int) -> float:
    if not 0 <= failed <= total:
        raise ValueError("invalid request counts")
    return 100 * failed / total if total else 0.0

def main() -> None:
    print(f"{percentage(3, 20):.1f}%")

if __name__ == "__main__":
    main()
~~~

直接执行模块输出 15.0%，导入模块只定义函数。把示例存为 report.py，使用 `python -c "from report import percentage; print(percentage(0, 0))"` 检查零请求场景。

## 常见错误

避免给函数参数设置 [] 或 {} 作为默认值，因为默认对象会被多次调用共享。需要空列表时用 None 作默认值，然后在函数内创建。在代码中避免用 json.py、logging.py 等标准库名称命名模块。
