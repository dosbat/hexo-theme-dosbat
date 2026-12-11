在生产环境中，Ansible 仓库直接掌握着全集群的 SSH 通道、数据库密码、TLS 私钥和云 API Token。一旦 Git 仓库出现明文凭据、任务日志打印出敏感参数、或者自动化账号拥有不受控的全局免密 `root` 权限，任何一次凭证泄露都会导致全网沦陷。本章聚焦 **Vault 加密治理 + ProxyJump 隔离穿透 + 最小权限 `become`** 三道核心安全防线。

---

## 一、Ansible Vault：整文件加密与单变量加密实战

Ansible Vault 基于 **AES-256** 对称加密，原生支持两种粒度，生产中推荐结合使用：

| 加密方式 | 适用场景 | 优缺点对比 |
| :--- | :--- | :--- |
| **整文件加密**（`vault.yml`） | 大量敏感凭据、TLS 私钥文件、证书 | 管理统一、操作简单；但 Git `diff` 无法直观看到改了哪个键 |
| **单变量加密**（`encrypt_string`） | 仅少数密码字段嵌在明文 `vars.yml` 中 | **保留清晰键名与 Git Diff 可读性**，Code Review 极友好 |

### 1. 常用 Vault 生命周期命令

```bash
# 1. 创建并编辑加密文件
ansible-vault create inventories/prod/group_vars/all/vault.yml

# 2. 日常修改已加密文件（自动解密到临时编辑器，保存后自动重加密）
ansible-vault edit inventories/prod/group_vars/all/vault.yml

# 3. 只读查看密文内容（不修改文件 mtime）
ansible-vault view inventories/prod/group_vars/all/vault.yml

# 4. 定期密钥轮换（Rekey，建议每 90 天或人员离职后强制执行）
ansible-vault rekey inventories/prod/group_vars/all/vault.yml

# 5. 生成单变量加密块，直接粘贴进明文 YAML 文件中
ansible-vault encrypt_string 'S3cr3t#ProdDB!2026' --name 'vault_mysql_app_password'
```

### 2. 明暗分离规范（推荐做法）

将所有加密变量加 `vault_` 前缀存入 `vault.yml`，再在明文 `vars.yml` 中通过 Jinja2 引用，这样既能通过 `grep` 快速定位变量使用处，又能保证敏感值绝不落入明文：

```yaml
# inventories/prod/group_vars/all/vars.yml（明文，可直接 Git diff）
mysql_app_user: "order_svc"
mysql_app_password: "{{ vault_mysql_app_password }}"
```

---

## 二、多环境 Vault ID 隔离与 CI 无交互注入

严禁 `dev` 和 `prod` 共用同一把 Vault 密码！Ansible 支持 **Vault ID 标签（`label@source`）**，让不同环境用不同密钥加密，开发同学手里即使有 `dev` 密钥也绝对解不开 `prod` 密文：

```bash
# 1. 为 prod 环境生成独立高强度密钥文件（绝不提交到 Git！务必加入 .gitignore）
openssl rand -base64 48 > ~/.vault_pass_prod
chmod 600 ~/.vault_pass_prod

# 2. 使用指定 vault-id 加密生产凭据
ansible-vault encrypt inventories/prod/group_vars/all/vault.yml \
  --vault-id prod@~/.vault_pass_prod

# 3. 执行 Playbook 时同时挂载多个环境的 Vault ID（也支持对接外部 KMS/Vault 取密脚本）
ansible-playbook -i inventories/prod/hosts.yml playbooks/site.yml \
  --vault-id dev@~/.vault_pass_dev \
  --vault-id prod@~/.vault_pass_prod
```

> **安全红线 — `no_log: true` 防密文刷屏泄露**：Ansible 在执行失败或 `-v` 调试时会把 Task 参数完整打印到终端和 `ansible.log`！凡是涉及密码、Token、私钥的 Task，**必须显式加上 `no_log: true`**：

```yaml
- name: 写入数据库凭据配置文件
  ansible.builtin.template:
    src: db_creds.env.j2
    dest: /etc/app/db_creds.env
    owner: app
    mode: "0600"
  no_log: true
```

---

## 三、堡垒机 / 跳板机（SSH ProxyJump）穿透配置

生产核心网段（如数据库区、内网业务区）通常无公网 IP，必须经 **Bastion（堡垒机）** 跳转访问。现代 OpenSSH 7.3+ 直接支持 `-J` / `ProxyJump`，相比老旧的 `ProxyCommand ssh -W %h:%p` 更简洁稳定。

```yaml
# inventories/prod/group_vars/db_servers.yml
ansible_ssh_common_args: >-
  -o ProxyJump="ops_jump@203.0.113.10:2222"
  -o StrictHostKeyChecking=yes
  -o UserKnownHostsFile=~/.ssh/known_hosts_prod
```

若跳板机使用独立私钥或需要多级跳板，推荐直接写在控制节点的 `~/.ssh/config` 中统一管理：

```sshconfig
Host bastion-prod
    HostName 203.0.113.10
    Port 2222
    User ops_jump
    IdentityFile ~/.ssh/id_ed25519_bastion
    ControlMaster auto
    ControlPath ~/.ssh/cm-bastion-%r@%h:%p
    ControlPersist 300s

Host 10.10.3.*
    ProxyJump bastion-prod
    User ansible_ops
    IdentityFile ~/.ssh/id_ed25519_ansible
    IdentitiesOnly yes
```

> **生产踩坑**：通过堡垒机高并发（如 `forks=30`）穿透内网时，极易触及堡垒机 `/etc/ssh/sshd_config` 的默认连接限制 **`MaxStartups 10:30:100`** 和 **`MaxSessions 10`**，导致随机出现 `kex_exchange_identification: Connection closed by remote host`！务必在堡垒机侧适当调大 `MaxStartups 100:30:200` 与 `MaxSessions 50`，并在控制节点对堡垒机开启 `ControlPersist`。

---

## 四、最小权限提权（`become`）与非 root 临时目录

### 1. Playbook 级与 Task 级精准提权

不要在 `ansible.cfg` 中无脑全局 `become = True` 后对所有只读任务都用 `root` 跑！更安全的模式是**仅在需要特权的 Task 上开启 `become: true`**，甚至用 `become_user` 切换至普通业务账号执行应用操作：

```yaml
- name: 以业务账号 app 拉取并解压应用包（无需 root）
  ansible.builtin.unarchive:
    src: /tmp/app-2.4.tar.gz
    dest: /data/app/releases/2.4
    remote_src: true
  become: true
  become_user: app
```

### 2. 受控端 Sudoers 最小化收敛与 `pipelining` 兼容

```text
# /etc/sudoers.d/90-ansible-ops（必须用 visudo 校验）
# 关闭 requiretty 以支持 SSH Pipelining 提速
Defaults:ansible_ops !requiretty
# 生产高敏节点可按需限制为特定运维命令或目录，或结合堡垒机审计录像
ansible_ops ALL=(root) NOPASSWD: /usr/bin/python3, /usr/bin/systemctl reload nginx, /usr/sbin/nginx -t
```

> **生产踩坑**：当使用 `become: true` + `become_user: app`（两个非 root 普通用户之间切换）时，受控端临时目录默认位于 `/home/ansible_ops/.ansible/tmp`，目标用户 `app` 无权读取该目录会导致 `Failed to set permissions on the temporary files` 报错。生产解法是确保安装了系统 ACL（`acl` 包）并在 `ansible.cfg` 中保持默认的 `allow_world_readable_tmpfiles = False`。

---

## 五、安全基线自检命令

```bash
# 1. 提交 Git 前扫描仓库是否混入未加密的明文密码或私钥（推荐接入 pre-commit 钩子）
grep -rnE "BEGIN (RSA|OPENSSH|EC) PRIVATE KEY|password:\s*[^\{]" inventories/ playbooks/ roles/

# 2. 验证 Vault 加密文件头部标识（正常应为 $ANSIBLE_VAULT;1.1;AES256 或 1.2 带 vault-id）
head -n 1 inventories/prod/group_vars/all/vault.yml

# 3. 验证通过 ProxyJump 堡垒机直连隔离区数据库节点连通性
ansible db_servers -i inventories/prod/hosts.yml -m ansible.builtin.ping -v
```
