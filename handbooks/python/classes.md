## 用数据类表示一条记录

类型注解描述字段，数据类自动提供初始化方法和可读的表示。用组合把记录与统计分开，之后可以独立更换数据来源。

~~~python
from dataclasses import dataclass, field

@dataclass(frozen=True)
class Check:
    service: str
    status: int

    @property
    def failed(self) -> bool:
        return self.status >= 500

@dataclass
class Report:
    checks: list[Check] = field(default_factory=list)

    def failures(self) -> list[str]:
        return [check.service for check in self.checks if check.failed]

first = Report()
first.checks.append(Check("database", 503))
second = Report()
assert first.failures() == ["database"]
assert second.failures() == []
print(first.failures())
~~~

## 边界和练习

示例使用 Python 3.9 及以上。default_factory 让每份报告拥有独立列表。frozen=True 限制字段重新赋值，字段引用的可变对象仍可变化。外部 JSON 的状态值应先转成整数，再创建记录。可扩展 failed 条件，区分服务端故障与客户端错误。
