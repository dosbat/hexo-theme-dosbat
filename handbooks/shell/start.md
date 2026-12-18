## 解释器选择与 Shebang 机制

编写生产级 Shell 脚本的第一步，是明确指定由哪个解释器执行脚本，而不是依赖调用者当前的默认登录 Shell。Linux 和 macOS 内核在执行具有可执行权限的文件时，会检查文件前两个字节是否为 `#!`（Shebang），随后将第一行剩余内容解析为解释器路径与可选单参数，再把脚本路径作为后续参数传入。

在工程实践中，最常见的选择是 `#!/usr/bin/env bash` 与 `#!/bin/sh`。二者的差异绝不仅限于语法糖，而是决定了脚本的语义边界与跨平台行为：

- **`#!/usr/bin/env bash`**：通过查找当前 `PATH` 中的 `bash` 定位解释器，适合需要数组、`[[ ]]`、`pipefail`、进程替换 `< <(...)` 等 Bash 扩展特性的运维脚本。在 macOS 上系统自带 `/bin/bash` 为 3.2 版本，而 Homebrew 安装的新版通常位于 `/opt/homebrew/bin/bash`，使用 `env` 可以优先命中用户配置的新版本。需要注意：某些受限环境（如精简 `cron` 任务或最小化容器）中 `PATH` 可能不包含 Homebrew 或 `/usr/local/bin`，且内核对 Shebang 参数的支持有限（Linux 上 `env` 后跟多参数需要 `-S` 选项，否则整串会被当作单个参数）。
- **`#!/bin/sh`**：显式声明脚本遵循 POSIX `sh` 规范。在 Debian/Ubuntu 系统中，`/bin/sh` 默认指向轻量的 `dash`；在 Alpine Linux 容器中指向 BusyBox `ash`；而在 RHEL/CentOS 系统中则是指向处于 POSIX 兼容模式的 `bash`。如果脚本头部写了 `#!/bin/sh`，却在正文里使用了 `[[ ]]`、`local` 数组或 `set -o pipefail`，脚本在开发机上也许碰巧能跑，一旦部署到 Ubuntu 服务器或 Alpine 镜像中就会立即报错退出。

因此，团队应建立清晰的分界原则：面向容器基础镜像、跨发行版安装器或需要零额外依赖的轻量启动脚本，坚持纯 POSIX `sh` 并使用 `[ ]` 与 `case`；面向日常部署、巡检、数据管道与复杂运维自动化，统一使用 `#!/usr/bin/env bash`（或在锁定标准镜像的生产服务器上写明 `#!/bin/bash`），切忌混用。

## 脚本的四种执行方式与作用域差异

同一个脚本文件，以不同方式触发执行时，对当前终端环境变量、工作目录、退出行为以及权限的要求完全不同。生产事故中常见的“脚本执行后环境变量未生效”或“脚本一出错把当前 SSH 会话也断开了”，几乎都源于混淆了子进程执行与当前 Shell 加载。

| 执行方式 | 是否需要 `+x` 权限 | 是否读取 Shebang | 运行位置 | 对当前 Shell 环境的影响 | 典型适用场景 |
| --- | --- | --- | --- | --- | --- |
| `./script.sh` 或 `/abs/path/script.sh` | 需要（且需读权限） | 是 | 新建子进程 | 无（子进程变量与 `cd` 退出即销毁） | 生产任务、Cron、CI 流水线标准入口 |
| `bash script.sh` 或 `sh script.sh` | 仅需读权限 | 否（被强制覆盖） | 新建子进程 | 无 | 临时调试、显式指定解释器版本测试 |
| `source script.sh` 或 `. ./script.sh` | 仅需读权限 | 否（在当前进程解析） | 当前 Shell 进程 | 直接修改变量、`PATH`、`cd`、函数；`exit` 会直接退出当前会话 | 加载环境变量文件、导入公共函数库 |
| `exec ./script.sh` | 需要 | 是 | 替换当前进程映像 | 当前 Shell 进程被替换，PID 不变，后续代码不再执行 | 容器 `ENTRYPOINT` 包装脚本传递 `SIGTERM` |

在为脚本赋予执行权限时，应遵循最小权限原则，优先使用 `chmod 0750 deploy.sh`（或仅对自己可用 `chmod u+x deploy.sh`），而不是随手执行 `chmod 777`。对于被 `source` 引入的公共函数库（例如 `lib/log.sh`），反向做法更安全：不要给函数库文件添加可执行权限，并在文件顶部不写或仅写 `# shellcheck shell=bash`，防止运维人员误将其当作独立脚本直接执行。

## 严格模式 `set -Eeuo pipefail` 及其边界

默认情况下，Shell 采取“出错继续执行”的宽松策略：某条命令失败了，脚本仍然继续执行下一行；引用了拼写错误的未定义变量，会被悄无声息地展开为空字符串；管道上游命令崩溃了，只要最后一个命令返回 0，整条管道就被判定为成功。在涉及 `rm -rf "${BUILD_DIR:?}/"*` 或数据库迁移的生产脚本中，这种默认行为极其危险。

现代 Bash 脚本通常在开头启用严格模式：

```bash
#!/usr/bin/env bash
set -Eeuo pipefail

# 明确内部字段分隔符，避免空格触发意外分词（默认是空格、Tab、换行）
IFS=$'\n\t'

readonly SCRIPT_NAME="$(basename -- "$0")"

usage() {
  printf '用法: %s <deploy|status|rollback> [env]\n' "$SCRIPT_NAME" >&2
}

if [[ $# -lt 1 ]]; then
  printf '错误: 缺少子命令参数 (当前参数个数: %s)\n' "$#" >&2
  usage
  exit 2
fi

action="$1"
target_env="${2:-staging}"

case "$action" in
  deploy)
    printf '开始部署到环境: %s\n' "$target_env"
    ;;
  status)
    printf '检查环境状态: %s\n' "$target_env"
    ;;
  rollback)
    printf '回滚环境发布: %s\n' "$target_env"
    ;;
  -h|--help)
    usage
    exit 0
    ;;
  *)
    printf '错误: 未知子命令 "%s"\n' "$action" >&2
    usage
    exit 2
    ;;
esac
```

上述四个选项分别控制不同维度的错误拦截机制：

- **`-e`（`errexit`）**：当简单命令以非零状态退出时立即终止脚本。但它存在经典例外：位于 `if`、`while`、`until` 条件判断中、位于 `&&` 或 `||` 左侧、以及前缀 `!` 取反的命令，即使失败也不会触发退出。
- **`-E`（`errtrace`）**：让 `ERR` 信号捕获（`trap ... ERR`）能够继承到函数、命令替换和子 Shell 中。仅开 `-e` 不开 `-E` 时，函数内部报错不会触发顶层注册的错误处理回调。
- **`-u`（`nounset`）**：展开未设置的变量或位置参数时直接报错退出，能极早暴露变量名拼写错误。配合 `${var:-default}` 可显式声明可选变量；注意在 Bash 4.3 及更早版本中，展开空数组 `"${arr[@]}"` 会触发 `-u` 报错。
- **`-o pipefail`**：管道的退出码不再由最右侧命令单独决定，而是取管道中**最右侧非零退出命令**的状态码；只有所有阶段均返回 0，管道才返回 0。需要警惕 `pipefail` 与 `head -n 1`、`grep -q` 组合时上游收到 `SIGPIPE` 返回 141 的常见误报，详见后续管道诊断章节。

## 位置参数、特殊变量与 `shift` 消费模型

当脚本接收到命令行参数时，Shell 会将其自动绑定到一组内置位置参数和特殊变量中。正确区分 `$0`、`$1`、`$#`、`$@` 与 `$*` 是编写健壮命令行接口的基础。

| 特殊变量 | 含义 | 加双引号后的展开行为 | 工程使用建议 |
| --- | --- | --- | --- |
| `$0` | 脚本调用路径或 Shell 名称 | 保持原样（可能是相对路径 `./a.sh`） | 打印用法提示与日志前缀；取脚本所在目录需配合 `dirname -- "$0"` |
| `$1` ~ `$9`, `${10}` | 第 1 到第 N 个位置参数 | 保留单个参数内的空格与通配符 | 超过第 9 个参数**必须**使用花括号 `${10}`，否则 `$10` 会被解析为 `$1` 拼接字符 `0` |
| `$#` | 传入的位置参数总个数 | 展开为非负整数 | 参数校验核心，如 `if [[ $# -lt 2 ]]` |
| `$@` | 全部位置参数的列表 | `"$@"` 展开为独立引用的多个词 `"$1" "$2" ...` | **唯一安全**的参数透传写法，完整保留含空格参数边界 |
| `$*` | 全部位置参数合并为单串 | `"$*"` 用 `IFS` 首字符连接成单个字符串 | 仅用于日志拼接展示，严禁用于转发参数给子命令 |
| `$?` | 上一条前台命令的退出码 | 0 表示成功，1–255 表示失败 | 需立即保存或直接放入 `if` 判断，避免被后续 `echo` 覆盖 |
| `$$` | 当前主 Shell 进程 PID | 子 Shell 内仍返回父 Shell 的 PID | 生成临时文件不要手工拼 `$$`，改用 `mktemp` 防竞态条件 |

![Bash 命令展开 7 步流水线与引号规则](/manual-assets/diagrams/shell-expansion-order.svg)

理解展开顺序对于参数传递至关重要：变量展开发生在引号去除之前，而分词（Word Splitting）和路径通配（Pathname Expansion）只针对**未被双引号包裹**的展开结果生效。因此转发参数时永远写作 `exec target_cmd "$@"`，而不是 `$*` 或未加引号的 `$@`。

当脚本支持子命令（例如 `tool deploy --force app1 app2`）时，常借助 `shift` 将已解析的前置位置参数弹出队列，使剩余参数顺位前移：

```bash
#!/usr/bin/env bash
set -Eeuo pipefail

if [[ $# -lt 2 ]]; then
  printf '用法: %s <subcommand> <target> [extra_args...]\n' "$0" >&2
  exit 2
fi

subcommand="$1"
target="$2"
shift 2

printf '子命令=%s 目标=%s 剩余参数个数=%s\n' "$subcommand" "$target" "$#"

# 完整保留每个剩余参数的空白与特殊字符
for arg in "$@"; do
  printf '  extra => [%s]\n' "$arg"
done
```

注意在严格模式 `set -e` 下，如果 `$#` 小于 `shift N` 中的 `N`，`shift` 会返回非零并中止脚本，因此在执行 `shift 2` 前必须先校验 `$#`。

## 退出码约定与常见陷阱排查

在 Unix 生态中，退出码（Exit Status）是脚本与调用方（Cron、CI/CD、Kubernetes Probe、Makefile、上游流水线）沟通的契约，范围限定在 `0–255`（超过 255 会对 256 取模，例如 `exit 256` 实际返回 `0` 导致严重逻辑误判）。

| 退出码 | 标准工程语义 | 典型触发场景 |
| --- | --- | --- |
| `0` | 执行成功 | 所有预期动作完成，或幂等检查确认目标已处于期望状态 |
| `1` | 通用运行时错误 | 依赖服务不可达、文件写入失败、断言未通过 |
| `2` | 命令行参数或用法错误 | 缺少必需参数、传入未知选项、配置语法非法 |
| `126` | 找到命令但无法执行 | 缺少 `+x` 权限、挂载分区带有 `noexec`、ELF 二进制架构不匹配 |
| `127` | 命令未找到 | `PATH` 中不存在该可执行文件、脚本包含 Windows `CRLF` 换行导致内核找不到 `bash\r` |
| `128 + N` | 被信号 `N` 终止 | `130`（`SIGINT`/Ctrl+C）、`137`（`SIGKILL`/OOM Killer）、`141`（`SIGPIPE`）、`143`（`SIGTERM`） |

### 生产环境高频故障排查清单

1. **执行脚本报 `bad interpreter: No such file or directory` 或退出码 127**：十有八九是脚本在 Windows 编辑器中保存了 `\r\n`（CRLF）换行符，内核把 Shebang 里的 `bash\r` 当成了文件名。使用以下命令检查并修复：

```bash
# 检查是否存在 CR 字符（看到 CRLF line terminators 即命中）
file ./deploy.sh
head -n 1 ./deploy.sh | od -c

# 原地转换为 LF 换行（无 dos2unix 时可用 sed）
sed -i 's/\r$//' ./deploy.sh
```

2. **条件语法混用导致 `sh` 报错 `[[ : not found`**：当通过 `sh script.sh` 运行依赖 Bash 的脚本，或脚本首行误写 `#!/bin/sh` 时，POSIX `sh` 无法识别 Bash 关键字 `[[ ]]`，只能识别 POSIX 内建命令 `[ ]` 与 `case`。排查时先检查实际解释器：

```bash
# 查看 /bin/sh 真实指向的二进制
ls -l /bin/sh

# 分别使用 bash 与 sh 做纯语法预检（不执行命令）
bash -n ./deploy.sh
sh -n ./posix-init.sh
```

3. **在 `local` 声明的同时进行命令替换吞掉错误码**：写作 `local out=$(failing_cmd)` 时，即使开启了 `set -e`，由于 `local` 本身作为内建命令返回了 `0`，`failing_cmd` 的非零退出码会被完全吞掉。正确写法必须拆成两行：先 `local out`，再 `out="$(failing_cmd)"`。这条规则在函数与严格模式联用时尤为关键。
