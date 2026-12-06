## 找出手动运行与定时运行的差异

把示例保存为 `env-report.sh`。它只打印诊断需要的字段，避免把环境中的令牌带入日志。

~~~bash
#!/usr/bin/env bash
printf 'cwd=%s\n' "$PWD"
printf 'path=%s\n' "$PATH"
printf 'shell=%s\n' "$BASH_VERSION"
command -v awk || exit 1
~~~

~~~bash
bash env-report.sh
bash_path=$(command -v bash)
env -i PATH=/usr/bin:/bin HOME="$HOME" "$bash_path" env-report.sh
~~~

## 排错顺序

先对比工作目录和 `PATH`，再核对文件权限与调用账户。登录 Bash 与交互非登录 Bash 读取的启动文件不同，非交互脚本也可能通过 `BASH_ENV` 读取文件。定时任务显式声明 `PATH` 并引用绝对路径会更容易复现。验证问题时逐个恢复必要变量，定位脚本真正依赖的环境。
