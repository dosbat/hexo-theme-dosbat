![Ansible Roles 工程化目录与多环境发布流程](/manual-assets/diagrams/ansible-roles-flow.svg)

当单个 Playbook 膨胀到 300 行以上、或者同一套 Nginx/Docker/安全基线配置需要在 `dev`、`staging`、`prod` 多套环境中复用时，必须通过 **Roles（角色）** 与 **Collections（集合）** 进行模块化工程重构。良好的目录拓扑能让 10 人协作的运维仓库保持低耦合、高复用、可测试且零环境串扰。

---

## 一、生产级多环境工程仓库目录规范

推荐采用 **“单一代码库 + 多环境独立 Inventory”** 结构，所有环境共享同一套 `playbooks/` 与 `roles/`，仅通过 `-i inventories/<env>` 切换环境差异：

```text
ansible-infra/
├── ansible.cfg                       # 项目级全局配置
├── collections/
│   └── requirements.yml              # 锁定外部 Collections 与 Roles 精确版本
├── inventories/
│   ├── dev/
│   │   ├── hosts.yml
│   │   └── group_vars/all.yml
│   ├── staging/
│   │   ├── hosts.yml
│   │   └── group_vars/all/ (vars.yml + vault.yml)
│   └── prod/
│       ├── hosts.yml
│       └── group_vars/
│           ├── all/ (vars.yml + vault.yml)
│           └── web_servers.yml
├── playbooks/
│   ├── site.yml                      # 总入口 Playbook（import 各业务子剧本）
│   ├── web_deploy.yml
│   └── baseline_hardening.yml
└── roles/
    ├── common_baseline/              # OS 安全基线、NTP、Sysctl
    ├── docker_engine/                # Docker CE 与 daemon.json 规范
    └── nginx_edge/                   # Nginx 安装、TLS 与站点编排
```

---

## 二、标准 Role 内部目录职责与调用方式

使用 `ansible-galaxy role init roles/nginx_edge` 可一键生成标准骨架，生产中按需保留以下目录（空目录可删除保持整洁）：

| 目录 | 核心职责 | 工程最佳实践 |
| :--- | :--- | :--- |
| **`defaults/main.yml`** | 最低优先级默认参数 | **所有对外暴露的可配置项都写在这里**，并加 Role 名前缀（如 `nginx_edge_worker_conns`）防命名冲突 |
| **`vars/main.yml`** | 高优先级内部常量 | 仅放 OS 发行版差异映射（如 `Debian.yml`/`RedHat.yml`） |
| **`tasks/main.yml`** | 任务编排入口 | 复杂 Role 按阶段拆分 `install.yml`、`config.yml`、`service.yml` 再 `include_tasks` |
| **`handlers/main.yml`** | 变更触发器 | 统一做平滑 `reloaded` 而非粗暴 `restarted` |
| **`templates/` & `files/`** | Jinja2 模板与静态文件 | 模块内可直接写相对文件名（无需写 `roles/xxx/templates/` 路径） |
| **`meta/main.yml`** | Role 元数据与依赖 | 声明 `dependencies`、`min_ansible_version` 与支持平台 |
| **`meta/argument_specs.yml`** | 入参强类型校验 | Ansible 2.11+ 支持，执行前自动校验必传变量与数据类型 |

### `import_role`（静态）与 `include_role`（动态）选型对比

```yaml
# playbooks/web_deploy.yml
- name: 编排生产边缘网关节点
  hosts: web_servers
  become: true
  tasks:
    # 1. import_role（静态预处理）：解析阶段即展开，支持 --list-tasks 与 --tags 精准穿透
    - name: 应用操作系统与内核安全基线
      ansible.builtin.import_role:
        name: common_baseline
      tags: [baseline]

    # 2. include_role（运行时动态加载）：支持在 loop 中循环调用，或按运行期事实变量条件跳过
    - name: 按需部署 Nginx 边缘代理
      ansible.builtin.include_role:
        name: nginx_edge
      vars:
        nginx_edge_enable_http3: true
      when: host_role == "edge"
```

> **生产踩坑**：在 `import_role` 上挂 `when:` 条件时，该条件会被自动复制到 Role 内部的**每一个 Task**上（导致大量 `skipping` 刷屏）；如果希望条件不满足时直接整块跳过不进入 Role，应改用 `include_role`。

---

## 三、Ansible Galaxy 与 Collections 离线安装标准流程

现代 Ansible 将大部分扩展模块拆分为独立 **Collections**（如 `ansible.posix`、`community.general`、`community.docker`、`amazon.aws`）。企业内网/金融隔离区通常**无法直连外网 `galaxy.ansible.com`**，必须建立离线依赖锁定与分发流程。

### 1. 编写精确锁版本的 `collections/requirements.yml`

```yaml
# collections/requirements.yml
collections:
  - name: ansible.posix
    version: "1.5.4"
  - name: community.general
    version: "9.3.0"
  - name: community.docker
    version: "3.12.1"
  - name: ansible.utils
    version: "4.1.0"
```

### 2. 外网中转机离线打包与内网控制节点安装

```bash
# === 步骤 A：在有公网访问的构建机执行离线下载 ===
mkdir -p /tmp/ansible-offline-collections
ansible-galaxy collection download \
  -r collections/requirements.yml \
  -p /tmp/ansible-offline-collections

# 查看下载结果：会生成所有 .tar.gz 离线包及自动生成的 requirements.yml
ls -lh /tmp/ansible-offline-collections/
tar -czf ansible-collections-bundle-2026.tar.gz -C /tmp ansible-offline-collections

# === 步骤 B：将离线包传入内网控制节点并安装到项目 ./collections 目录 ===
tar -xzf ansible-collections-bundle-2026.tar.gz -C /tmp
ansible-galaxy collection install \
  -r /tmp/ansible-offline-collections/requirements.yml \
  -p ./collections \
  --offline \
  --force

# 验证已安装的 Collections 及精确版本
ansible-galaxy collection list
```

> **生产踩坑**：在 `ansible.cfg` 中务必配置 `collections_path = ./collections:~/.ansible/collections`，将项目本地 `./collections` 置于最高优先级。否则当同一台控制节点运行多个不同年代的 Ansible 项目时，全局 `~/.ansible/collections` 的版本升级会瞬间引发旧项目不兼容报错。

---

## 四、多环境发布与 CI 质量门禁核验

在 GitLab CI / GitHub Actions 合并代码前，强制运行静态语法与规范门禁，严禁未校验代码进入生产分支：

```bash
# 1. 校验所有 Playbook 语法与 Role 结构（使用 dev 清单即可）
ansible-playbook -i inventories/dev/hosts.yml playbooks/site.yml --syntax-check

# 2. 全仓库规范扫描（拦截硬编码密码、非 FQCN、缺 mode 引号等反模式）
ansible-lint playbooks/ roles/

# 3. 同一份 Playbook 通过切换 -i 实现跨环境灰度推进
# 预发环境 Dry-Run 预演
ansible-playbook -i inventories/staging/hosts.yml playbooks/web_deploy.yml --check --diff
# 生产环境按分组与标签精准发布
ansible-playbook -i inventories/prod/hosts.yml playbooks/web_deploy.yml --limit "web_servers:&az_a" --tags config
```
