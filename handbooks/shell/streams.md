## 理解重定向顺序

0、1、2 分别对应标准输入、输出和错误。command >out.log 2>&1 会把输出和错误都送到文件；反过来执行 2>&1 >out.log 时，错误仍指向原来的标准输出。使用 >> 追加。

## 统计日志中各级别的数量

日志示例采用“时间 空格 级别 空格 消息”的行格式。

~~~bash
set -o pipefail
awk '$2 == "ERROR" || $2 == "WARN" { count[$2]++ }
     END { for (level in count) print level, count[level] }' app.log |
  LC_ALL=C sort
~~~

pipefail 让 awk 读取失败时也能得到非零管道状态。grep 的状态 1 代表无匹配，2 代表错误，做脚本判断时应区分。含引号和逗号的 CSV 建议交给 Python 的 csv 模块。
