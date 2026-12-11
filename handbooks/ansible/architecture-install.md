![Ansible 无代理控制架构与执行流水线](/manual-assets/diagrams/ansible-architecture.svg)

Ansible 能在中大型生产集群中替代传统手工 SSH 脚本与重型 C/S 架构配置管理工具，核心在于 **无代理（Agentless）+ 推送式（Push）+ 声明式幂等（Idempotent）** 的极简设计。受控节点无需安装任何常驻守护进程，仅凭标准 OpenSSH 与 Python 3 即可纳入统一编排，大幅降低安全攻击面与维护成本。

---

## 一、无代理架构与单次 Task 执行流水线

与 Puppet/Chef/SaltStack 需要维护 Master-Agent 长连接及证书签发体系不同，Ansible 仅在 **Control Node（控制节点）** 上运行引擎，受控节点（Managed Node）保持零入侵状态：

| 对比维度 | Ansible（无代理推送） | SaltStack / Puppet（Agent 模式） | 生产选型建议 |
| :--- | :--- | :--- | :--- |
| **受控端依赖** | 仅需 OpenSSH + Python 3（网络设备可用 `raw`/NETCONF） | 需安装并保活 `salt-minion` / `puppet-agent` | 云原生弹性节点、多云异构环境首选 Ansible |
| **执行模式** | 按需 SSH 推送临时模块，执行完即销毁 | 持久化消息队列（ZeroMQ）或定时拉取（Pull） | 变更编排、发版流水线用 Ansible；万级节点秒级广播可结合 Salt |
| **安全边界** | 复用企业现有 SSH 密钥、堡垒机与 sudo 审计体系 | 需独立维护 Agent 认证通道与端口开放 | 等保合规、零额外端口暴露场景优势明显 |
| **学习与维护成本** | 纯 YAML + Jinja2，SRE 与研发可共同评审代码 | 需掌握专属 DSL 或复杂状态树 | 团队协作与 GitOps 落地门槛最低 |

### 单次 Task 的 5 步底层生命周期

当控制节点对目标主机执行一条任务（如 `ansible.builtin.copy`）时，底层发生如下闭环：
1. **变量合并与模板渲染**：控制节点加载 Inventory、`group_vars`/`host_vars` 与 Facts，在本地完成 Jinja2 变量替换。
2. **模块打包（AnsiballZ）**：控制节点将模块源码与依赖的 `module_utils` 动态打包为内存级压缩脚本（AnsiballZ ZIP wrapper）。
3. **SSH 通道传输**：默认经 SFTP/SCP 将临时包传至受控端 `~/.ansible/tmp/`；开启 **Pipelining** 后直接通过 SSH `stdin` 管道喂给远程 Python 解释器，彻底省去落盘与 SFTP 开销。
4. **远程幂等执行**：受控端 Python 进程（必要时经 `sudo`/`become` 提权）先探测当前状态（文件 checksum、服务状态等），仅存在差异时才修改并返回结构化 JSON（`changed` / `ok` / `failed`）。
5. **回传与痕迹清理**：控制节点收集 JSON 结果更新终端输出与回调日志，并立即删除受控端临时目录（除非显式设置 `ANSIBLE_KEEP_REMOTE_FILES=1` 调试）。

---

## 二、控制节点生产级部署（venv 隔离 + 版本锁定）

Ansible 架构已拆分为核心引擎 **`ansible-core`** 与社区集合包 **`ansible`**。生产环境强烈建议在独立 Python 虚拟环境（`venv`）或 `pipx` 中安装并锁定精确版本，避免污染操作系统自带 Python 导致 `yum`/`dnf`/`apt` 异常。

> **系统限制**：Control Node 必须是 Linux/macOS（Windows 仅支持在 WSL2 中运行控制节点，但 Windows 主机可作为受控节点通过 WinRM/OpenSSH 被管理）。

```bash
# 1. 准备基础依赖（以 Ubuntu 22.04/24.04 或 Rocky Linux 9 为例）
# Ubuntu/Debian:
sudo apt-get update && sudo apt-get install -y python3 python3-venv python3-pip openssh-client sshpass git
# Rocky/RHEL 9:
# sudo dnf install -y python3 python3-pip openssh-clients git

# 2. 创建专用虚拟环境并锁定版本（生产推荐 ansible-core 2.16+，兼容 Python 3.10-3.12）
python3 -m venv /opt/ansible-venv
source /opt/ansible-venv/bin/activate
pip install --upgrade pip
pip install "ansible-core==2.16.12" "ansible-lint==24.7.0" "jmespath==1.0.1" "netaddr==1.3.0"

# 3. 校验控制节点版本、配置文件加载路径与 Python 解释器
ansible --version
```

> **生产踩坑**：切勿在控制节点直接 `sudo pip install ansible` 覆盖系统包。同时注意 **受控端 Python 版本兼容性**——`ansible-core 2.17+` 已放弃对受控端 Python 3.6 及以下版本（如 CentOS 7 默认 Python 2.7/3.6）的支持！若线上仍存留 CentOS 7 老旧节点，控制节点应锁定 `ansible-core 2.16.x` 并在受控端安装 `python3`（3.6+）。

---

## 三、SSH 免密基线与最小权限自动化账号

生产环境严禁使用 `root` 直接密码登录，也不建议在 Inventory 中明文写死 `ansible_ssh_pass`。标准做法是创建专用自动化运维账号（如 `ansible_ops`），采用 **Ed25519 密钥认证 + 受控 sudoers 提权**。

### 1. 控制节点生成高强度 Ed25519 密钥对

```bash
# 生成专用运维密钥（生产建议结合 ssh-agent 设置 passphrase，CI 环境可配合 Vault/KMS 动态注入）
ssh-keygen -t ed25519 -a 64 -C "ansible-prod@ops-ctrl" -f ~/.ssh/id_ed25519_ansible

# 严格收敛私钥与 .ssh 目录权限（权限过宽会导致 OpenSSH 直接拒绝读取）
chmod 700 ~/.ssh
chmod 600 ~/.ssh/id_ed25519_ansible
chmod 644 ~/.ssh/id_ed25519_ansible.pub
```

### 2. 受控节点初始化与 `ssh-copy-id` 分发

```bash
# 在受控节点（或通过云主机 User-Data / 镜像烘焙）预置专用运维用户
sudo useradd -m -s /bin/bash ansible_ops
sudo mkdir -p /home/ansible_ops/.ssh && sudo chmod 700 /home/ansible_ops/.ssh

# 配置无密码 sudo（生产高敏环境可进一步收敛为命令白名单，详见第 7 章）
echo 'ansible_ops ALL=(ALL) NOPASSWD: ALL' | sudo tee /etc/sudoers.d/90-ansible-ops
sudo chmod 440 /etc/sudoers.d/90-ansible-ops
sudo visudo -cf /etc/sudoers.d/90-ansible-ops   # 必须语法校验，防 sudo 瘫痪！

# 从控制节点分发公钥（首次批量分发可借助 ssh-copy-id）
ssh-copy-id -i ~/.ssh/id_ed25519_ansible.pub ansible_ops@10.0.1.11
```

### 3. 控制节点 `~/.ssh/config` 复用与超时基线

```sshconfig
Host 10.0.*
    User ansible_ops
    IdentityFile ~/.ssh/id_ed25519_ansible
    IdentitiesOnly yes
    ConnectTimeout 10
    ServerAliveInterval 30
    ServerAliveCountMax 3
    ControlMaster auto
    ControlPath ~/.ssh/cm-%r@%h:%p
    ControlPersist 120s
```

> **生产踩坑**：务必在 `~/.ssh/config` 中开启 `IdentitiesOnly yes`。如果控制节点 `~/.ssh/` 下存放了超过 5 把私钥，SSH 客户端会逐一尝试导致受控端触发 `MaxAuthTries`（默认 6 次）直接返回 `Too many authentication failures` 报错。

---

## 四、控制节点连通性与基线验收命令

完成部署与免密分发后，使用以下命令完成首次端到端连通性、Python 解释器探测与提权核验：

```bash
# 1. 临时主机列表测试 ping 模块（注意：ping 模块并非 ICMP，而是验证 SSH 登录 + 远程 Python 可用）
ansible all -i "10.0.1.11,10.0.1.12," -u ansible_ops --private-key ~/.ssh/id_ed25519_ansible -m ansible.builtin.ping

# 2. 验证 sudo/become 提权通道是否顺畅（应返回 root）
ansible all -i "10.0.1.11," -u ansible_ops --private-key ~/.ssh/id_ed25519_ansible -b -m ansible.builtin.command -a "id -un"

# 3. 采集目标节点操作系统、内核与 Python 解释器探测信息
ansible all -i "10.0.1.11," -u ansible_ops --private-key ~/.ssh/id_ed25519_ansible \
  -m ansible.builtin.setup -a "filter=ansible_distribution*,ansible_python_version,ansible_kernel"
```

若所有节点均返回绿色 `"ping": "pong"` 且 `id -un` 输出 `root`，则控制节点与 SSH 免密基线已达到生产就绪状态。
