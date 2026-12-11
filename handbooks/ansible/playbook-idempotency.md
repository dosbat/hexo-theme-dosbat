Playbook 是 Ansible 的声明式编排剧本。写好 Playbook 的核心不在于把 Bash 脚本逐行翻译成 `shell` 模块，而在于建立 **“状态声明 + 清晰变量边界 + 严格幂等 + 异常兜底”** 的工程化思维——确保同一份 Playbook 在生产集群连续执行 1 次和执行 10 次，最终系统状态完全一致且第二次执行 `changed=0`。

---

## 一、Playbook 标准结构与 FQCN 规范

从 `ansible-core 2.10+` 起，所有模块必须使用 **FQCN（Fully Qualified Collection Name）** 全限定名（如 `ansible.builtin.template`、`ansible.posix.sysctl`、`community.docker.docker_container`），避免不同 Collection 模块重名冲突并通过 `ansible-lint` 检查。

```yaml
---
- name: 配置生产 Web 节点运行基线
  hosts: web_servers
  become: true
  gather_facts: true
  vars:
    nginx_listen_port: 80
    app_packages:
      - nginx
      - logrotate
      - curl

  pre_tasks:
    - name: 校验目标系统为受支持的 Linux 发行版
      ansible.builtin.assert:
        that:
          - ansible_os_family in ['Debian', 'RedHat']
          - ansible_memtotal_mb >= 1024
        fail_msg: "主机 {{ inventory_hostname }} 不满足最低系统要求"

  tasks:
    - name: 安装基础软件包
      ansible.builtin.package:
        name: "{{ app_packages }}"
        state: present
      tags: [packages]

    - name: 渲染 Nginx 主配置并在生效前语法校验
      ansible.builtin.template:
        src: templates/nginx.conf.j2
        dest: /etc/nginx/nginx.conf
        owner: root
        group: root
        mode: "0644"
        validate: "/usr/sbin/nginx -t -c %s"
      notify: Reload Nginx
      tags: [config]

  handlers:
    - name: Reload Nginx
      ansible.builtin.systemd_service:
        name: nginx
        state: reloaded
```

---

## 二、变量优先级：22 级官方规则的 SRE 精简记忆模型

Ansible 官方定义了多达 22 级变量优先级，日常无需死记硬背，只需掌握生产中真正高频出现的 **7 个关键层级（从低到高，后者覆盖前者）**：

| 层级 | 变量来源 | 典型用途与约定 |
| :--- | :--- | :--- |
| 1（最低） | `role defaults/main.yml` | Role 自身提供的安全默认值，专门设计给调用方覆盖 |
| 2 | `inventory group_vars/all` | 整个环境（如 `prod`）的通用基线参数 |
| 3 | `inventory group_vars/<group>` | 特定业务组参数（如 `web_servers` 的端口与并发） |
| 4 | `inventory host_vars/<host>` | 单台主机的个性化覆盖（如某台高配机器的独立参数） |
| 5 | Play 级 `vars` / `vars_files` | 当前 Playbook 专用变量 |
| 6 | `set_fact` / `register` | 运行时动态计算或捕获的事实变量（**作用域持续到整个 Playbook 结束**） |
| 7（最高） | 命令行 `-e` / `--extra-vars` | **最高权威，压倒一切**（适合 CI/CD 传入版本号 `app_version=2.4.1`） |

> **生产踩坑**：`role vars/main.yml` 的优先级**高于** `group_vars` 和 `host_vars`！因此，凡是希望允许不同环境通过 `group_vars` 定制的参数，**必须写在 `defaults/main.yml` 而不是 `vars/main.yml`**；`vars/main.yml` 仅用于存放不希望被外部随意篡改的内部常量（如按发行版映射的包名）。

---

## 三、条件（`when`）、循环（`loop`）与状态捕获（`register`）

### 1. 条件判断 `when` 与多条件组合

```yaml
- name: 仅在 Debian 系且内存大于 4GB 时启用大页缓冲
  ansible.builtin.template:
    src: hugepages.conf.j2
    dest: /etc/sysctl.d/60-hugepages.conf
    mode: "0644"
  when:
    - ansible_os_family == "Debian"         # 列表形式默认表示逻辑 AND，可读性远优于单行 and
    - ansible_memtotal_mb >= 4096
    - enable_hugepages | default(false) | bool
```

### 2. 循环 `loop` 与 `loop_control`

现代 Ansible 统一使用 `loop` 替代老旧的 `with_items`。遍历敏感列表或大字典时，务必配合 `loop_control.label` 精简终端输出，防止满屏刷屏或泄露密文：

```yaml
- name: 批量创建应用运行目录
  ansible.builtin.file:
    path: "{{ item.path }}"
    owner: "{{ item.owner | default('app') }}"
    mode: "{{ item.mode | default('0755') }}"
    state: directory
  loop:
    - { path: /data/app/bin, mode: "0755" }
    - { path: /data/app/logs, mode: "0750" }
    - { path: /data/app/secrets, owner: root, mode: "0700" }
  loop_control:
    label: "{{ item.path }}"
```

### 3. `block` / `rescue` / `always` 事务级异常兜底

```yaml
- name: 数据库配置变更与自动回滚保护
  block:
    - name: 备份原配置并下发新配置
      ansible.builtin.template:
        src: my.cnf.j2
        dest: /etc/mysql/my.cnf
        backup: true
        mode: "0644"
      register: cfg_result

    - name: 校验并重载服务
      ansible.builtin.systemd_service:
        name: mysql
        state: reloaded
  rescue:
    - name: 变更失败自动还原备份文件
      ansible.builtin.copy:
        src: "{{ cfg_result.backup_file }}"
        dest: /etc/mysql/my.cnf
        remote_src: true
        mode: "0644"
      when: cfg_result.backup_file is defined

    - name: 显式抛出失败中止后续批次
      ansible.builtin.fail:
        msg: "MySQL 配置重载失败，已自动回滚原配置，请检查日志！"
  always:
    - name: 清理临时校验文件
      ansible.builtin.file:
        path: /tmp/mysql_check.tmp
        state: absent
```

---

## 四、Handlers 触发机制与幂等性设计铁律

### 1. Handlers 的三大特性
- **去重合并**：即使 5 个 Task 都 `notify: Reload Nginx`，Handler 在本 Play 末尾也**只执行一次**，避免服务被反复重启。
- **仅在 `changed` 时触发**：若配置文件内容未发生变化，Handler 不会执行。
- **强制立即触发**：若后续 Task 依赖前序配置已生效，可插入 `- name: 立即刷新 Handlers` + `ansible.builtin.meta: flush_handlers`。
- **多 Handler 解耦**：使用 `listen: "restart web stack"` 可让一个 `notify` 同时触发多个关联服务（如 Nginx + PHP-FPM）。

### 2. 根治非幂等 `command`/`shell` 的三板斧

原生模块（`copy`/`template`/`systemd`/`user`）天然幂等，但一旦用到 `command`/`shell`，Ansible 默认每次都标记 `changed=True`（黄色）。必须使用以下手段补齐幂等性：

```yaml
# 1. 利用 creates / removes 跳过已完成的初始化动作
- name: 初始化应用本地数据目录
  ansible.builtin.command:
    cmd: /opt/app/bin/init-db --dir /data/app/db
    creates: /data/app/db/.initialized

# 2. 只读探测命令必须声明 changed_when: false（防止污染幂等报告和误触发 Handlers）
- name: 获取当前已安装的二进制版本
  ansible.builtin.command: /usr/local/bin/myapp --version
  register: current_ver
  changed_when: false
  failed_when: false

# 3. 根据标准输出或退出码精确判定 changed_when / failed_when
- name: 执行数据库 Schema 迁移
  ansible.builtin.command: /opt/app/bin/migrate up
  register: migrate_out
  changed_when: "'Applied' in migrate_out.stdout"
  failed_when: migrate_out.rc != 0 and 'already up to date' not in migrate_out.stderr
```

---

## 五、Playbook 上线前校验清单

```bash
# 1. YAML 与 Playbook 静态语法检查
ansible-playbook -i inventories/prod/hosts.yml site.yml --syntax-check

# 2. 规范与反模式扫描（检测 FQCN、mode 引号、非幂等 shell、风险变量）
ansible-lint site.yml

# 3. 预览将要执行的任务清单与标签过滤结果
ansible-playbook -i inventories/prod/hosts.yml site.yml --tags config --list-tasks

# 4. 生产变更前强制 Dry-Run 差异预览（结合单台 --limit 演练）
ansible-playbook -i inventories/prod/hosts.yml site.yml --limit prod-web-01 --check --diff
```
