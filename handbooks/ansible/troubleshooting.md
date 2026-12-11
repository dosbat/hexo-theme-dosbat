线上跑 Playbook 突然大片飘红 `UNREACHABLE`、`Missing sudo password`、或者某几台老旧主机报 `ModuleNotFoundError` 时，切忌慌乱反复重试（非幂等剧本反复重跑可能放大故障）。本手册按 **“报错分级定位 → `-vvv` 精准取证 → 根因修复 → 紧急回滚 SOP”** 整理了生产值班最高频的排障指南。

---

## 一、生产高频报错急救速查矩阵

| 典型报错关键词 | 故障归属层 | 最常见 Top 2 根因 | 一键排查切入点 |
| :--- | :--- | :--- | :--- |
| **`UNREACHABLE! Failed to connect to the host via ssh`** | 网络 / SSH 认证 | ① 安全组/端口不通或 `ansible_host` 错 ② 私钥权限过宽 / `Host key verification failed` | `ansible <host> -m ping -vvv` 看原始 SSH 命令 |
| **`REMOTE HOST IDENTIFICATION HAS CHANGED`** | SSH Host Key | 目标云主机重装系统或 IP 复用，本地 `known_hosts` 指纹冲突 | `ssh-keygen -R <ip>` 清除旧指纹并核验真伪 |
| **`Missing sudo password` / `Incorrect sudo password`** | 提权 `become` | 受控端未给账号配 `NOPASSWD` sudo，或忘记传 `-K` / `ansible_become_pass` | 受控端核查 `sudo -l -U ansible_ops` |
| **`sudo: sorry, you must have a tty to run sudo`** | Pipelining 冲突 | 开启了 `pipelining=True`，但受控端 sudoers 仍保留了 `Defaults requiretty` | 修改 `/etc/sudoers.d/` 加 `Defaults:ansible_ops !requiretty` |
| **`/usr/bin/python: not found` / `SyntaxError`** | Python 解释器 | 最小化镜像未装 Python 3，或 `ansible-core 2.17+` 连了 CentOS 7 老 Python 3.6 | 显式设 `ansible_python_interpreter: /usr/bin/python3` 或降级 core |
| **`Shared connection closed` / `MODULE FAILURE`** | 受控端执行异常 | 受控端 `/tmp` 或根分区磁盘 100% 写满、OOM、或 `/tmp` 挂载了 `noexec` | `df -h` + `mount \| grep /tmp` + `ANSIBLE_KEEP_REMOTE_FILES=1` |
| **`UnicodeDecodeError` / `AnsibleUndefinedVariable`** | 编码 / 变量解析 | 远端输出非 UTF-8 字符（如中文 GBK），或某台主机缺少该变量/Fact | 模板中用 `\| default()` 兜底；设置 `LC_ALL=C.UTF-8` |

---

## 二、`-vvv` 分级诊断法与远端临时脚本取证

Ansible 的 `-v` 选项是排障第一利器，不同级别输出信息量差异巨大：

| 参数 | 展示信息 | 适用场景 |
| :--- | :--- | :--- |
| **`-v`** | Task 返回的完整 JSON 结果（`stdout`/`rc`/`backup_file`） | 查看命令为什么判定 `changed` 或返回了什么内容 |
| **`-vv`** | 增加 Playbook 路径、加载的配置文件与任务参数 | 排查到底加载了哪个 `ansible.cfg` 或 Role |
| **`-vvv`** | **打印完整原始 `ssh` 命令行与底层连接握手过程** | **排查一切 `UNREACHABLE`、密钥拒绝、ProxyJump、超时问题** |
| **`-vvvv`** | 叠加 SSH 客户端底层 `-vvv` 调试日志 | 排查加密套件协商、GSSAPI 卡顿、KEX 重置等疑难杂症 |

### 疑难 `MODULE FAILURE` 终极取证法

当模块在远端崩溃且报错含糊时，可临时保留远端 AnsiballZ 脚本并用原生 Python 单步复现：

```bash
# 1. 仅对单台故障节点保留远端临时执行脚本（排障完务必清理！）
ANSIBLE_KEEP_REMOTE_FILES=1 ansible prod-app-03 -i inventories/prod/hosts.yml \
  -m ansible.builtin.systemd_service -a "name=nginx state=reloaded" -vvv

# 2. 在 -vvv 输出中找到类似 /home/ansible_ops/.ansible/tmp/ansible-tmp-xxx/AnsiballZ_systemd_service.py 的路径
# 3. 登录故障主机手动运行并展开完整 Python 堆栈
ssh ansible_ops@10.10.2.13 "python3 /home/ansible_ops/.ansible/tmp/ansible-tmp-*/AnsiballZ_systemd_service.py explode"
```

---

## 三、四大隐蔽生产深坑根因与解法

### 坑 1：受控端 `/tmp` 挂载 `noexec` 或磁盘满导致全模块报错
安全加固过的系统常将 `/tmp` 或 `/var/tmp` 设为 `noexec`，导致 AnsiballZ 无法执行。
- **解法**：在 `group_vars/all.yml` 中将临时目录指向可执行的运维家目录：`ansible_remote_tmp: ~/.ansible/tmp`。若为磁盘 100% 满，先用 `-m raw -a "df -h"`（`raw` 不写临时文件！）定位并清理大日志。

### 坑 2：SSH 连接莫名卡顿 10~30 秒才返回
- **根因**：受控端 `/etc/ssh/sshd_config` 默认开启了 `UseDNS yes` 或 `GSSAPIAuthentication yes`，内网无外网 DNS 反解时每次建连白白卡住 15 秒。
- **解法**：在 `ansible.cfg` 的 `ssh_args` 中追加 `-o GSSAPIAuthentication=no`，并在受控端基线中配置 `UseDNS no`。

### 坑 3：Jinja2 变量类型漂移（字符串 `"false"` 被当成 `True`！）
通过命令行 `-e "enable_ssl=false"` 传入的值默认是**字符串 `"false"`**！在 Python/Jinja2 中非空字符串布尔值恒为 `True`，导致 `when: enable_ssl` 意外生效引发事故。
- **解法**：
  1. 模板与 `when` 中**永远加上 `| bool` 过滤器**（`when: enable_ssl | bool`）。
  2. 命令行传复杂类型（布尔、数字、列表）时用 JSON 格式：`-e '{"enable_ssl": false, "max_conns": 2048}'`。

### 坑 4：受控端系统 Locale 非 UTF-8 导致 `UnicodeDecodeError`
- **解法**：在 `ansible.cfg` 中显式设置 `module_lang = C.UTF-8` 与 `module_set_locale = True`，彻底消除因目标机 `LANG=zh_CN.GB18030` 引发的编码崩溃。

---

## 四、发布异常紧急止血与回滚 SOP

当线上 Playbook 执行中途因配置错误或新版本缺陷导致部分节点异常时，按以下 4 步冷静止血：

```bash
# 1. 立即 Ctrl+C 中止正在推进的后续批次（如果使用了 serial，未执行的批次保持安全）

# 2. 精确核查本次已受影响的主机范围（查看 ansible.log 中已发生 changed 的节点）
grep -E "CHANGED|FAILED" ./logs/ansible.log | tail -n 30

# 3. 优先采用“版本正向回切”：直接用上一稳定版本号重跑发布 Playbook（仅限定已变更节点）
ansible-playbook -i inventories/prod/hosts.yml playbooks/rolling_deploy.yml \
  --limit "prod-app-01,prod-app-02" \
  -e "app_version=2.14.2"

# 4. 若是纯配置文件修改且开启了 backup: true，可一键查出自动备份的 *.YYYY-MM-DD@HH:MM:SS~ 文件并还原
ansible web_servers -i inventories/prod/hosts.yml -b -m ansible.builtin.shell \
  -a 'latest=$(ls -t /etc/nginx/nginx.conf.*~ | head -n1); cp -p "$latest" /etc/nginx/nginx.conf && nginx -t && systemctl reload nginx'
```

> **值班复盘铁律**：任何一次线上回滚后，务必在 `ansible-lint` 与 `staging` 环境补齐对应的 `validate` 校验或 `assert` 前置断言，防止同类人为配置失误第二次触达生产。
