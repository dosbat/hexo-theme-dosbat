Ad-Hoc（临时命令）是 SRE 日常巡检、紧急止血、批量拉取日志与快速验证环境的瑞士军刀。它无需编写 Playbook 文件，直接通过 `ansible <pattern> -m <module> -a "<args>"` 并发下发任务。但生产中必须坚守一条铁律：**临时只读巡检和紧急止血用 Ad-Hoc，任何持久化配置变更必须固化进 Playbook 并纳入 Git 版本控制**。

---

## 一、`command` / `shell` / `raw` / `script` 核心边界对比

这是新手最容易用混的四兄弟，选错轻则语法报错，重则引入命令注入漏洞或破坏幂等性：

| 模块 | 是否经过 `/bin/sh` | 支持管道/重定向/变量 | 依赖受控端 Python | 生产使用原则 |
| :--- | :--- | :--- | :--- | :--- |
| **`command`**（默认） | **否**（直接 `execve`） | 不支持 `\|` `>` `;` `$HOME` | 是 | **首选**，无 Shell 注入风险，性能最高 |
| **`shell`** | 是 | 全部支持 | 是 | 仅在确需管道/重定向时使用，务必配合 `creates`/`removes` 保证幂等 |
| **`raw`** | 直接经 SSH 执行原始命令 | 取决于远端默认 Shell | **否** | **仅限无 Python 的老旧主机/网络设备**，或用于给裸机装 `python3` |
| **`script`** | 是 | 全部支持 | **否** | 将控制节点本地脚本传至远端执行后自动删除，适合临时复杂巡检脚本 |

```bash
# 1. 给没有 Python 的最小化 Linux 裸机补装 Python 3（raw 唯一典型正当用途）
ansible new_nodes -i hosts.yml -b -m ansible.builtin.raw -a "apt-get update && apt-get install -y python3"

# 2. command 批量查看磁盘与负载（无需管道）
ansible prod_all -i inventories/prod/hosts.yml -m ansible.builtin.command -a "uptime"

# 3. shell 配合管道排查内存占用 Top 5 进程（注意单引号防止控制节点提前展开 $）
ansible app_servers -i inventories/prod/hosts.yml -m ansible.builtin.shell \
  -a 'ps -eo pid,ppid,pmem,pcpu,cmd --sort=-pmem | head -n 6'
```

> **生产踩坑**：在双引号 `-a "echo $HOSTNAME"` 中，`$HOSTNAME` 会被**控制节点本地 Shell** 提前展开成控制节点主机名！凡是包含 `$` 变量、`awk '{print $1}'` 的命令，外层必须使用单引号 `-a '...'` 或反斜杠转义 `\$`。

---

## 二、生产高频核心模块速查与实战范例

### 1. 文件分发与拉取：`copy` / `fetch` / `file` / `synchronize`

| 模块 | 典型场景 | 关键参数 |
| :--- | :--- | :--- |
| **`copy`** | 控制端 → 受控端分发静态文件/证书 | `src`、`dest`、`owner`、`group`、`mode`、`backup=yes`、`validate` |
| **`fetch`** | 受控端 → 控制端批量回收日志/诊断包 | `src`、`dest=/tmp/collected/`（自动按主机名分目录，防覆盖） |
| **`file`** | 创建目录、修改权限、建软链、删除文件 | `path`、`state=directory\|link\|absent\|touch`、`recurse=yes` |
| **`synchronize`** | 大目录/海量小文件高速增量同步（底层调 `rsync`） | `src`、`dest`、`delete=yes`、`archive=yes`（需两端装 `rsync`） |

```bash
# 分发证书并自动备份原文件，严格限制 0600 权限
ansible web_servers -b -m ansible.builtin.copy \
  -a "src=./certs/api.key dest=/etc/nginx/ssl/api.key owner=root group=nginx mode=0640 backup=yes"

# 批量回收所有 Web 节点最近报错日志到本地目录进行聚合分析
ansible web_servers -b -m ansible.builtin.fetch \
  -a "src=/var/log/nginx/error.log dest=/tmp/nginx_logs/ flat=no"

# 幂等创建运行目录与符号链接
ansible app_servers -b -m ansible.builtin.file \
  -a "path=/data/releases/v2.4 state=directory owner=app group=app mode=0755"
```

> **生产踩坑**：`mode` 权限强烈建议写成带前导零的字符串（如 YAML 中写 `mode: "0644"`，切忌写不带引号的 `0644` 或 `644`），否则 YAML 解析器可能将其按十进制处理导致权限错乱（如变成诡异的 `--w----r-T`）。

### 2. 精准配置微调：`lineinfile` 与 `blockinfile`

当只需修改现有系统配置文件中的某一行或某一段（例如 `/etc/ssh/sshd_config`、`/etc/hosts`、`/etc/sysctl.conf`），而不是全量覆盖整个文件时使用：

```bash
# 幂等关闭 SSH root 密码登录（先用 regexp 定位，存在则替换，不存在则追加，并用 sshd -t 校验！）
ansible all -b -m ansible.builtin.lineinfile \
  -a "path=/etc/ssh/sshd_config regexp='^#?PermitRootLogin' line='PermitRootLogin no' backup=yes validate='/usr/sbin/sshd -t -f %s'"

# 向 /etc/hosts 幂等写入带标记的多行块（重复执行不会产生重复行）
ansible all -b -m ansible.builtin.blockinfile \
  -a "path=/etc/hosts marker='# {mark} ANSIBLE MANAGED INTERNAL' block='10.10.3.11 db-primary.internal\n10.10.3.12 db-replica.internal'"
```

### 3. 服务启停与跨发行版包管理：`systemd` / `apt` / `dnf` / `package`

```bash
# 重载 Nginx（平滑不中断）并确保开机自启
ansible web_servers -b -m ansible.builtin.systemd_service \
  -a "name=nginx state=reloaded enabled=yes daemon_reload=yes"

# Debian/Ubuntu 安全更新缓存并安装指定软件（cache_valid_time 避免每次都刷 apt update）
ansible ubuntu_nodes -b -m ansible.builtin.apt \
  -a "name=htop,iotop,jq state=present update_cache=yes cache_valid_time=3600"

# RHEL/Rocky/AlmaLinux 安装软件包
ansible rhel_nodes -b -m ansible.builtin.dnf \
  -a "name=htop,iotop,jq state=present"

# 跨发行版通用包管理（适合包名在 Debian 和 RHEL 完全一致的工具，如 curl/git/tar）
ansible all -b -m ansible.builtin.package -a "name=jq state=present"
```

> **生产踩坑**：严禁在生产环境盲目使用 `state=latest`！`state=latest` 会导致不同时间扩容的新旧节点装上不同小版本的软件包，甚至在无人值守时触发数据库/中间件跨小版本重启。生产必须使用 `state=present` 并显式锁定版本号（如 `nginx=1.24.0-2`）。

---

## 三、值班高频应急巡检 Ad-Hoc 锦囊

以下命令全部为只读操作（或带 `--check --diff` 预演），可直接用于生产故障应急排查：

```bash
# 1. 全集群一键巡检磁盘使用率超过 80% 的挂载点
ansible all -i inventories/prod/hosts.yml -f 30 -m ansible.builtin.shell \
  -a "df -hP | awk 'NR==1 || +\$5 >= 80'"

# 2. 批量核查 NTP 时间同步偏差（防分布式锁、JWT 签发与日志时间戳漂移）
ansible all -i inventories/prod/hosts.yml -m ansible.builtin.command -a "chronyc tracking"

# 3. 批量检查核心服务是否处于 active 状态（-o 单行紧凑输出，百台节点一目了然）
ansible web_servers -i inventories/prod/hosts.yml -o -m ansible.builtin.command \
  -a "systemctl is-active nginx"

# 4. 变更前预演（Dry-Run）：只展示差异，绝不落盘修改
ansible web_servers -b --check --diff -m ansible.builtin.copy \
  -a "src=./nginx.conf dest=/etc/nginx/nginx.conf"

# 5. 查询任意模块的完整参数文档与官方示例（离线也能查！）
ansible-doc ansible.builtin.lineinfile
ansible-doc -s ansible.builtin.systemd_service   # 仅输出精简 YAML 片段
```
