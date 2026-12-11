Inventory（主机清单）与 `ansible.cfg` 是整个 Ansible 工程的“资产台账”与“全局调度中枢”。早期小集群把 IP 和密码混写在一个 `/etc/ansible/hosts` 文件里看似省事，但随着机器数突破 50 台、环境拆分为 `dev`/`staging`/`prod`，杂乱的清单会直接引发**误发生产、变量覆盖错乱、并发卡死**等严重事故。

---

## 一、静态 Inventory 规划：YAML 格式与多维分组

虽然 Ansible 同时支持 INI 和 YAML 两种静态清单格式，但在中大型工程中强烈推荐 **YAML 格式（`hosts.yml`）**：它原生支持嵌套列表、字典与布尔类型，能避免 INI 中字符串与数值解析歧义。

### 生产级多维分组示例（按职能 + 机房 + 环境正交拆分）

```yaml
# inventories/prod/hosts.yml
all:
  vars:
    ansible_user: ansible_ops
    ansible_port: 22
    ansible_python_interpreter: auto_silent
    env_name: prod
  children:
    # 1. 按业务职能分组
    web_servers:
      hosts:
        prod-web-01:
          ansible_host: 10.10.1.11
          nginx_worker_processes: 4
        prod-web-02:
          ansible_host: 10.10.1.12
          nginx_worker_processes: 4
    app_servers:
      hosts:
        prod-app-[01:04]:          # 支持数字/字母范围简写，自动展开为 01..04
          app_port: 8080
      vars:
        java_xmx: "4g"
    db_servers:
      hosts:
        prod-db-01:
          ansible_host: 10.10.3.11
          mysql_role: primary
        prod-db-02:
          ansible_host: 10.10.3.12
          mysql_role: replica

    # 2. 按逻辑聚合组（children 复用已有组，避免重复维护 IP）
    frontend_tier:
      children:
        web_servers:
        app_servers:

    # 3. 按可用区（AZ）分组，便于跨可用区灰度分批发布
    az_a:
      hosts:
        prod-web-01:
        prod-db-01:
    az_b:
      hosts:
        prod-web-02:
        prod-db-02:
```

> **生产踩坑**：主机名（如 `prod-web-01`）是 Ansible 内部的 `inventory_hostname`，强烈建议与真实主机名/CMDB 资产名保持一致，再用 `ansible_host` 指定实际连接的 IP。切忌直接把 IP 当作主机名，否则在监控告警、日志审计和 `host_vars/` 目录命名时可读性极差。

---

## 二、`group_vars` 与 `host_vars` 规范分层

不要把几十个业务配置变量全塞进 `hosts.yml`！应严格利用 Ansible 的目录自动发现机制，将清单拓扑与变量配置解耦：

```text
inventories/prod/
├── hosts.yml                 # 仅描述主机清单、IP 与分组关系
├── group_vars/
│   ├── all/                  # 支持将单文件拆分为目录，自动按文件名顺序合并
│   │   ├── vars.yml          # 全局明文基线变量（NTP、DNS、Sysctl）
│   │   └── vault.yml         # 全局加密凭据（Ansible Vault 加密）
│   ├── web_servers.yml       # 仅对 web_servers 组生效
│   └── db_servers.yml        # 仅对 db_servers 组生效
└── host_vars/
    └── prod-db-01.yml        # 仅对单台主机生效（如主库专属调优参数）
```

### 主机模式（Host Patterns）精准圈选速查

在命令行 `--limit` 或 Playbook `hosts:` 中，可用逻辑运算符精准圈定变更爆炸半径：

| 模式语法 | 含义说明 | 生产典型场景 |
| :--- | :--- | :--- |
| `web_servers:app_servers` | **并集**（在 web 或 app 组中） | 统一升级监控 Agent |
| `web_servers:&az_a` | **交集**（同时在 web 且在 az_a） | 仅发布 A 可用区 Web 节点 |
| `all:!db_servers` | **差集**（全部主机排除数据库） | 批量内核升级时保护数据库 |
| `app_servers[0]` / `app_servers[0:2]` | **切片**（第 1 台 / 前 3 台） | 金丝雀单台验证 |
| `~prod-(web\|app)-0[12]` | **正则匹配**（`~` 开头） | 按命名规则批量圈选 |

---

## 三、动态 Inventory 插件（云环境弹性节点必备）

在 AWS EC2、阿里云、腾讯云或 Kubernetes/OpenStack 弹性伸缩场景下，静态维护 IP 清单必然滞后。Ansible 官方推荐通过 **Inventory Plugin**（而非老旧的外部 Python 脚本）实时拉取云标签自动分组：

```yaml
# inventories/prod/aws_ec2.yml（文件名必须以插件约定的后缀结尾，如 aws_ec2.yml）
plugin: amazon.aws.aws_ec2
regions:
  - ap-southeast-1
filters:
  instance-state-name: running
  "tag:Env": prod
keyed_groups:
  # 自动按云标签 Role 生成分组，例如 tag_Role_web -> web_servers
  - key: tags.Role | default('unassigned')
    prefix: role
    separator: "_"
  - key: placement.availability_zone
    prefix: az
hostnames:
  - tag:Name
  - private-ip-address
compose:
  # 强制使用内网 IP 连接，避免走公网带宽与安全组
  ansible_host: private_ip_address
cache: true
cache_plugin: ansible.builtin.jsonfile
cache_timeout: 300
cache_connection: /tmp/ansible_aws_inv_cache
```

> **生产踩坑**：动态 Inventory 务必开启 `cache: true`（如缓存 300 秒），否则高频执行 `ansible-playbook` 会频繁触发云厂商 API 限流（`RequestLimitExceeded`）。若采用自建 CMDB，也可编写标准 Inventory 插件或通过 `ansible.builtin.constructed` 插件对多数据源做二次分组聚合。

---

## 四、`ansible.cfg` 加载优先级与生产级基线模板

Ansible 按以下顺序查找配置文件，**命中第一个后立即停止**（不会合并多个 `ansible.cfg`）：
1. 环境变量 `ANSIBLE_CONFIG` 指定的路径（CI/CD 流水线最常用）
2. 当前工作目录下的 `./ansible.cfg`（项目级配置，**注意：若当前目录权限为全局可写 `o+w`，Ansible 会出于安全原因拒绝加载！**）
3. 当前用户家目录 `~/.ansible.cfg`
4. 系统全局 `/etc/ansible/ansible.cfg`

### 生产级 `ansible.cfg` 完整基线模板

```ini
# ./ansible.cfg（随 Git 仓库纳管，统一团队行为）
[defaults]
# 刻意不写死生产 inventory，强制执行时显式传 -i inventories/<env>，防误操作生产！
inventory               = inventories/dev/hosts.yml
roles_path              = ./roles:~/.ansible/roles:/usr/share/ansible/roles
collections_path        = ./collections:~/.ansible/collections
remote_user             = ansible_ops
private_key_file        = ~/.ssh/id_ed25519_ansible
forks                   = 20
timeout                 = 15
host_key_checking       = True          # 生产建议保持 True，提前用 ssh-keyscan 预热 known_hosts
retry_files_enabled     = False         # 避免目录产生大量散落的 *.retry 垃圾文件
interpreter_python      = auto_silent
nocows                  = 1
# 结构化易读输出 + 任务耗时统计（性能排障利器）
stdout_callback         = ansible.builtin.default
result_format           = yaml
callbacks_enabled       = ansible.posix.profile_tasks, ansible.posix.timer
# Facts 缓存加速（避免重复采集系统信息）
gathering               = smart
fact_caching            = jsonfile
fact_caching_connection = /tmp/ansible_facts_cache
fact_caching_timeout    = 3600
# 记录操作审计日志（注意控制权限与 logrotate 切割）
log_path                = ./logs/ansible.log

[privilege_escalation]
become                  = True
become_method           = sudo
become_user             = root
become_ask_pass         = False

[ssh_connection]
pipelining              = True          # 必须要求受控端 sudoers 关闭 requiretty
ssh_args                = -C -o ControlMaster=auto -o ControlPersist=120s -o ServerAliveInterval=30
control_path_dir        = ~/.ansible/cp
control_path            = %(directory)s/%%h-%%p-%%r
retries                 = 3
```

---

## 五、Inventory 与配置生效核验命令

每次修改清单、分组变量或 `ansible.cfg` 后，执行以下只读校验命令确认解析结果与预期完全一致：

```bash
# 1. 查看当前生效的 ansible.cfg 路径及所有偏离默认值的配置项
ansible-config dump --only-changed

# 2. 以树状图直观展示分组拓扑与每台主机生效的变量（--vars 可打印完整变量合并结果）
ansible-inventory -i inventories/prod/hosts.yml --graph
ansible-inventory -i inventories/prod/hosts.yml --host prod-web-01

# 3. 演练主机模式匹配，确认 --limit 圈选的主机清单精确无误（绝不执行任何远端变更）
ansible-playbook -i inventories/prod/hosts.yml site.yml --limit "web_servers:&az_a" --list-hosts
```
