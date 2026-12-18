## 登录 Shell、交互式 Shell 与启动文件加载矩阵

运维排障中最令人抓狂的经典现象莫过于：“我 SSH 登上去手动执行 `./sync.sh` 完全正常，但通过 `cron`、`systemd`、`sudo` 或者 `ssh host './sync.sh'` 远程触发就报 `command not found` 或认证失败！”

根源在于 **Bash 根据启动模式（是否登录 Shell × 是否交互式 Shell）决定加载哪一套初始化文件**，绝大部分开发者装在 `~/.bashrc` 里的 `nvm`、`pyenv`、`rbenv`、`go/bin` 或自定义 `PATH`、`HTTP_PROXY` 环境变量，在非交互非登录模式下压根不会被读取！

| 启动模式 | 典型触发方式 | Bash 实际读取的启动文件 | 特征检测方式 |
| --- | --- | --- | --- |
| 交互式 + 登录（Interactive Login） | SSH 交互登录、`su - user`、`bash -l` | `/etc/profile` → `~/.bash_profile`（或 `~/.bash_login` / `~/.profile` 首个存在者） | `shopt -q login_shell` 为真，且 `$-` 含 `i` |
| 交互式 + 非登录（Interactive Non-login） | 图形桌面新开终端、直接执行 `bash`、`tmux` 窗格 | `/etc/bash.bashrc`（视发行版）→ `~/.bashrc` | `$-` 含 `i` |
| 非交互 + 非登录（Non-interactive Non-login） | **`cron`、`systemd`、CI Runner、直接运行 `./script.sh`** | **默认全部不读**（仅当设置了 `BASH_ENV` 环境变量时才加载该文件） | `$-` 不含 `i` |
| 远程非交互 SSH（`ssh host 'cmd'`） | 自动化发布、Ansible/Fabric 远程命令 | `sshd` 通常绕过登录文件；部分发行版 Bash 检测到 `SSH_CLIENT` 会尝试读 `~/.bashrc`，但 Ubuntu 默认 `~/.bashrc` 顶部有 `case $- in *i*) ;; *) return;; esac` 立即返回！ | 既不读 `.profile` 又提前退出 `.bashrc` |

![Shell 子进程作用域隔离与 Cron 运行环境对照](/manual-assets/diagrams/shell-subshell-cron.svg)

这也解释了一个极其隐蔽的 Ubuntu/Debian 现象：很多人在 `~/.bashrc` 末尾追加了 `export PATH="$HOME/.local/bin:$PATH"`，却忘了 Ubuntu 默认 `~/.bashrc` 第 6 行就写了“非交互式 Shell 立即 `return`”，导致通过 `ssh host 'mytool'` 远程执行时末尾的 `PATH` 修改永远执行不到。

## 用 `env -i` 精准复现 Cron 与受限运行环境

排查定时任务或 CI 环境差异时，不要反复修改 `crontab` 等下一分钟触发，而是直接在终端里用 **`env -i`**（清空全部继承环境变量）精确复现 Cron 的极简运行环境：

```bash
# 1. 复现标准 Linux cron 的最小环境（空环境 + 极简 PATH + 指定 HOME/SHELL）
env -i \
  HOME="$HOME" \
  LOGNAME="$USER" \
  SHELL="/bin/sh" \
  PATH="/usr/bin:/bin" \
  /bin/bash /usr/local/libexec/daily-report.sh

# 2. 快速诊断某个脚本在当前会话 vs 干净环境下的关键变量快照
dump_env_diag() {
  printf 'SHELL=%s BASH_VERSION=%s\n' "${SHELL:-<unset>}" "${BASH_VERSION:-<unset>}"
  printf 'USER=%s UID=%s PWD=%s\n' "${USER:-<unset>}" "$(id -u)" "$PWD"
  printf 'PATH=%s\n' "${PATH:-<unset>}"
  printf 'LANG=%s LC_ALL=%s TZ=%s\n' "${LANG:-<unset>}" "${LC_ALL:-<unset>}" "${TZ:-<unset>}"
  printf 'UMASK=%s\n' "$(umask)"
}

# 3. 捕获真实 cron 环境做对照（临时跑一次后删除）：
# * * * * * /usr/bin/env > /tmp/cron-env.snapshot 2>&1
```

通过对比 `env | sort` 与 `/tmp/cron-env.snapshot` 的 `diff`，通常一分钟内就能定位到缺失的 `PATH` 目录、`KUBECONFIG`、`AWS_PROFILE`、代理变量或时区 `TZ`。

## 命令定位：`command -v`、`type -a` 与 `which` 的差异

当系统中同时安装了多个版本的 Python、Node、OpenSSL 或 `grep` 时，脚本究竟调用了哪一个？很多脚本习惯用 `which jq` 判断依赖是否存在，但这在工程上是反模式——`which` 不是 POSIX 标准命令（部分精简容器根本没装 `which`），在某些旧版 csh/Solaris 系统上找不到命令时甚至仍返回退出码 `0`，且它无法识别 Shell 内建命令、函数和别名！

| 工具 | 类型 | 识别内建/函数/别名 | 找不到时退出码 | 工程推荐度 |
| --- | --- | --- | --- | --- |
| `command -v cmd` | POSIX 内建 | 是（清晰区分函数/内建/外部路径） | 稳定返回 `1`（或非 0） | **脚本依赖检测唯一首选** |
| `type -a cmd` | Bash 内建 | 是，且**列出 PATH 中所有同名命中项** | 返回 `1` | **人工排障首选**（一眼发现 PATH 阴影覆盖） |
| `hash -r` | Bash/POSIX 内建 | 清理命令路径哈希缓存 | `0` | 脚本中途安装新工具或修改 `PATH` 后刷新缓存 |
| `which cmd` | 外部命令 | 否（只查外部可执行文件） | 跨平台不统一 | **脚本中禁止使用** |

```bash
#!/usr/bin/env bash
set -Eeuo pipefail

# 生产级依赖前置校验函数（纯 POSIX command -v，零外部依赖）
require_commands() {
  local missing=()
  local cmd
  for cmd in "$@"; do
    if ! command -v "$cmd" >/dev/null 2>&1; then
      missing+=("$cmd")
    fi
  done

  if (( ${#missing[@]} > 0 )); then
    printf '[ERROR] 缺少必需依赖命令: %s\n' "${missing[*]}" >&2
    printf '[ERROR] 当前 PATH=%s\n' "$PATH" >&2
    return 127
  fi
}

require_commands awk sed jq tar sha256sum flock

# 交互排障时查看 PATH 优先级阴影（例如 /usr/local/bin/python3 是否覆盖了 /usr/bin/python3）
# type -a python3
```

## `LOCALE` / `LC_ALL=C`、`sudo secure_path` 与 SSH 环境变量陷阱

除了 `PATH` 缺失，还有三类极具破坏力的环境坑点常在跨机器、跨地区部署时引爆：

### 1. `LOCALE` 引发的排序错乱、正则失效与小数点崩坏

在 `en_US.UTF-8` 或 `zh_CN.UTF-8` 等区域设置下，`sort` 会按字典序（忽略大小写和标点）排序而不是按 ASCII 字节序，导致依赖 `join` 或版本排序的管道出错；`[A-Z]` 在某些 locale 下甚至会匹配小写字母；而在德语/法语环境（`de_DE.UTF-8`）下，`awk` 与 `printf '%f'` 会把小数点输出成逗号 `3,14`，直接破坏 JSON 数值和浮点数比较！此外，UTF-8 逐字符扫描还会让 `grep` 和 `sort` 慢数倍。

**工程铁律**：凡是处理 ASCII 日志、协议文本、数字计算、文件清单排序和 `join` 合并的脚本，在开头或命令前显式锁定 `export LC_ALL=C`（仅当确实需要按 UTF-8 字符边界截取中文字符串时，才单独使用 `LC_ALL=C.UTF-8`）。

### 2. `sudo` 的 `env_reset` 与 `secure_path` 隔离

很多运维人员发现 `export MY_TOKEN=xxx; sudo ./deploy.sh` 时脚本读不到 `MY_TOKEN`，或者 `sudo node -v` 报 `command not found`（明明普通用户能执行 `node`）。这是因为 `/etc/sudoers` 默认开启了两项安全策略：

- **`Defaults env_reset`**：`sudo` 在提权前会清空绝大多数调用者环境变量（防止 `LD_PRELOAD`、`PYTHONPATH` 等提权注入攻击）。
- **`Defaults secure_path="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"`**：强制覆盖 `PATH`，把用户安装在 `/opt/...` 或 `~/.nvm/...` 下的二进制剔除。

正确应对方式是**绝对路径调用**或仅白名单透传必要变量（切忌盲目放开 `sudo -E` 透传全部环境）：

```bash
# 查看当前宿主机 sudoers 的实际环境重置与安全路径策略
sudo -l | grep -E 'env_reset|env_keep|secure_path'

# 推荐：显式传递单个必要变量并使用绝对路径，而非滥用 sudo -E
sudo DEPLOY_TAG="v2.4.0" /usr/local/bin/deploy-release.sh
```

### 3. `SSH` 非交互执行与 `SendEnv`/`AcceptEnv` 限制

通过 `ssh deploy@prod "MY_VAR=1 /opt/app/bin/run.sh"` 执行远程任务时，若需依赖远程环境变量，不要指望远程 `~/.bashrc` 自动生效，而应：在脚本自身头部显式设置 `PATH` 和 `source /etc/app/env.conf`；或者在确有必要加载完整登录环境时，显式通过 `ssh deploy@prod 'bash -lc "/opt/app/bin/run.sh"'` 启动登录 Shell（同时注意远程命令内双引号与单引号的双层转义边界）。

## 生产配置解耦：集中式 `EnvironmentFile` 与安全加载规范

不要把数据库地址、超时阈值、代理地址和密钥路径散落在 `~/.bashrc`、`/etc/profile` 或 `crontab` 命令行中。最佳实践是将运行环境声明收口到权限严格受控（`0640`）的独立环境文件（例如 `/etc/ops/report.env`），让 `systemd` 的 `EnvironmentFile=`、容器启动器以及手动排查脚本共享同一份单一事实源：

```bash
#!/usr/bin/env bash
set -Eeuo pipefail

readonly ENV_FILE="${ENV_FILE:-/etc/ops/report.env}"

# 安全加载只读键值环境文件：校验文件权限避免被非属主篡改注入
load_env_file() {
  local file="$1"
  if [[ ! -f "$file" ]]; then
    return 0
  fi

  # 检查文件是否对其他用户可写（防御本地提权与命令注入）
  if [[ -n "$(find "$file" -perm /002 2>/dev/null)" ]]; then
    printf '[FATAL] 环境文件 %s 存在全局可写权限，拒绝加载！\n' "$file" >&2
    return 1
  fi

  # 自动导出加载期间定义的变量，加载后立即关闭 allexport 防止污染后续局部变量
  set -a
  # shellcheck source=/dev/null
  source "$file"
  set +a
}

load_env_file "$ENV_FILE"

# 启动前打印脱敏后的运行时环境摘要，大幅缩短定时任务排障时间
printf '[INFO] runtime: user=%s uid=%s path=%s lc_all=%s tz=%s\n' \
  "$(id -un)" "$(id -u)" "$PATH" "${LC_ALL:-<unset>}" "${TZ:-<system>}" >&2
```

当线上出现“手动跑正常、定时任务失败”的疑难杂症时，只需按四步排查法即可快速闭环：① 在故障任务前临时插入 `id; pwd; env | sort` 输出到独立诊断日志；② 用 `env -i` 在交互终端中完整复现同一环境与用户身份（`sudo -u ops env -i ...`）；③ 用 `type -a <cmd>` 核对是否因 `PATH` 顺序调用了错误版本的二进制；④ 检查 `umask`、`TZ` 与 `LC_ALL` 是否导致了文件权限、日期边界或排序结果漂移。
