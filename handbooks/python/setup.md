## 确认解释器

Linux 和 macOS 通常用 python3，Windows 可以用 py -3。先确认版本与安装位置，再在项目目录创建虚拟环境。

~~~bash
python3 -c 'import sys; print(sys.version); print(sys.executable)'
python3 -m venv .venv
.venv/bin/python -m pip --version
.venv/bin/python -m pip install -r requirements.txt
~~~

在 Windows PowerShell 中，创建环境用 `py -3 -m venv .venv`，随后直接调用 `& .\.venv\Scripts\python.exe -m pip --version`，不必激活环境。安装前先确认项目提供了 requirements.txt。

## 重建与排错

不要提交 .venv。提交项目依赖清单，部署时重新创建环境。遇到 ModuleNotFoundError，比较运行脚本的解释器路径与 `python -m pip --version` 的安装路径。如果发行版提示系统环境由包管理器管理，应使用虚拟环境。
