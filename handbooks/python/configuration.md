## 用同一份脚本适配不同环境

创建 settings.ini，填入以下内容。程序的优先级是命令行参数 > 环境变量 > 配置文件 > 默认值。空的环境变量会被当成无效值，便于发现部署错误。

~~~ini
[report]
timeout = 8
include_success = no
~~~

~~~python
import argparse
import configparser
import os

opts = argparse.ArgumentParser()
opts.add_argument("--timeout", type=int)
args = opts.parse_args()
config = configparser.ConfigParser(interpolation=None)
try:
    with open("settings.ini", encoding="utf-8") as stream:
        config.read_file(stream)
    raw_timeout = os.environ.get("REPORT_TIMEOUT")
    timeout = args.timeout
    if timeout is None:
        timeout = int(raw_timeout) if raw_timeout is not None else config.getint(
            "report", "timeout", fallback=5
        )
    include_success = config.getboolean("report", "include_success", fallback=False)
    if timeout < 1:
        raise ValueError("timeout must be positive")
except (OSError, ValueError, configparser.Error) as exc:
    opts.error(str(exc))
print(f"timeout={timeout}, include_success={include_success}")
~~~

## 验证覆盖关系

将 Python 脚本保存为 config_report.py。直接执行得到 timeout=8，附加 --timeout 12 后得到 timeout=12。在 Bash 中执行 `REPORT_TIMEOUT=15 python config_report.py` 验证环境变量优先于文件。把 timeout 改为 fast、布尔配置改为 maybe，分别确认错误可读。用 read_file 读取必需配置，文件缺失会明确报错。
