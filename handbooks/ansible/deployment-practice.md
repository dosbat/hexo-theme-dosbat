![Ansible 零中断滚动发布与健康检查流水线](/manual-assets/diagrams/ansible-rolling-deploy.svg)

自动化工具的价值最终要落到**真实生产变更的零事故交付**上。本章串联生产最核心的三大实战场景：**Linux 系统基线加固、Nginx + Docker 容器化编排，以及基于 `serial` / `max_fail_percentage` / LB 摘挂与健康探活的零中断滚动发布（Rolling Update）**。

---

## 一、实战一：Linux 系统基线加固（Sysctl + SSH + 时区/NTP）

新购云主机或物理机交付后，接入业务前必须先跑一遍幂等的系统基线 Playbook，消除默认系统的安全与高并发隐患：

```yaml
# playbooks/baseline_hardening.yml
---
- name: 生产 Linux 系统安全与高并发内核基线加固
  hosts: all
  become: true
  vars:
    sysctl_baseline:
      net.core.somaxconn: 65535
      net.ipv4.tcp_max_syn_backlog: 65535
      net.ipv4.ip_local_port_range: "10240 65535"
      net.ipv4.tcp_tw_reuse: 1
      net.ipv4.tcp_fin_timeout: 15
      net.core.default_qdisc: fq
      net.ipv4.tcp_congestion_control: bbr
      vm.swappiness: 10
      fs.file-max: 2097152

  tasks:
    - name: 统一系统时区为 Asia/Shanghai
      community.general.timezone:
        name: Asia/Shanghai

    - name: 批量持久化并即时生效内核网络参数
      ansible.posix.sysctl:
        name: "{{ item.key }}"
        value: "{{ item.value }}"
        sysctl_file: /etc/sysctl.d/99-prod-baseline.conf
        sysctl_set: true
        reload: true
      loop: "{{ sysctl_baseline | dict2items }}"
      loop_control:
        label: "{{ item.key }}={{ item.value }}"

    - name: 加固 OpenSSH 配置（禁用 root 登录与密码认证）
      ansible.builtin.lineinfile:
        path: /etc/ssh/sshd_config
        regexp: "^#?{{ item.key }}\\b"
        line: "{{ item.key }} {{ item.value }}"
        validate: "/usr/sbin/sshd -t -f %s"
      loop:
        - { key: PermitRootLogin, value: "no" }
        - { key: PasswordAuthentication, value: "no" }
        - { key: MaxAuthTries, value: "4" }
        - { key: ClientAliveInterval, value: "300" }
      notify: Reload SSHD

    - name: 提升系统全局文件描述符软硬上限
      community.general.pam_limits:
        domain: "*"
        limit_type: "{{ item }}"
        limit_item: nofile
        value: "1048576"
      loop: [soft, hard]

  handlers:
    - name: Reload SSHD
      ansible.builtin.systemd_service:
        name: sshd
        state: reloaded
```

---

## 二、实战二：Nginx 边缘网关与 Docker 容器化编排

利用 `community.docker` Collection 与原生 `template` 模块，实现 Docker 引擎标准化配置（日志轮转防打爆磁盘！）与业务容器声明式启停：

```yaml
# tasks/docker_and_app.yml
- name: 下发 Docker daemon.json 生产基线（强制日志限额防磁盘满）
  ansible.builtin.copy:
    dest: /etc/docker/daemon.json
    mode: "0644"
    validate: "python3 -m json.tool %s"
    content: |
      {
        "log-driver": "json-file",
        "log-opts": { "max-size": "100m", "max-file": "5" },
        "live-restore": true,
        "exec-opts": ["native.cgroupdriver=systemd"]
      }
  notify: Restart Docker

- name: 拉取并启动指定版本业务容器（严禁使用 latest 标签！）
  community.docker.docker_container:
    name: order-api
    image: "registry.internal.com/prod/order-api:{{ app_version | mandatory }}"
    state: started
    restart_policy: unless-stopped
    pull: true
    published_ports:
      - "127.0.0.1:8080:8080"
    env:
      APP_ENV: "{{ env_name }}"
      DB_PASS: "{{ vault_mysql_app_password }}"
    memory: "2g"
    cpus: "2.0"
  no_log: true
```

> **生产踩坑**：Docker 容器切勿漏配 `"live-restore": true` 和 `log-opts`！前者保证 `dockerd` 升级或重载时业务容器不中断；后者防止高并发应用 stdout 疯狂打印日志，几天就把 `/var/lib/docker` 根分区彻底写满。

---

## 三、实战三：零中断滚动发布（`serial` + `max_fail_percentage` + 探活门禁）

全集群同时更新重启会导致业务瞬间全站 502。生产级滚动发布必须遵循 **“金丝雀首台验证 → 渐进扩面 → 每批先摘 LB 再更新、探活通过再挂回 LB → 失败率超阈值自动熔断”** 的黄金流程：

```yaml
# playbooks/rolling_deploy.yml
---
- name: 业务集群零中断渐进式滚动发布
  hosts: app_servers
  become: true
  # 第 1 批仅发布 1 台金丝雀，随后按 25%、50% 渐进扩面
  serial:
    - 1
    - "25%"
    - "50%"
  # 单批次内失败主机占比超过 20% 立即熔断中止后续批次（锁定爆炸半径）
  max_fail_percentage: 20

  pre_tasks:
    - name: "[1/5] 从前置 Nginx/HAProxy 摘除当前批次节点流量"
      ansible.builtin.uri:
        url: "http://{{ lb_api_host }}/upstream/app_backend/servers/{{ ansible_host }}"
        method: PATCH
        body_format: json
        body: { down: true }
        status_code: [200, 204]
      delegate_to: localhost
      become: false

    - name: 等待存量在途请求优雅排空（Connection Drain）
      ansible.builtin.pause:
        seconds: 5

  tasks:
    - name: "[2/5] 更新业务容器至目标版本 {{ app_version }}"
      community.docker.docker_container:
        name: order-api
        image: "registry.internal.com/prod/order-api:{{ app_version | mandatory }}"
        state: started
        recreate: true
        pull: true
        published_ports:
          - "0.0.0.0:8080:8080"
      register: deploy_result

  post_tasks:
    - name: "[3/5] 探测业务监听端口 TCP 就绪"
      ansible.builtin.wait_for:
        host: "{{ ansible_host }}"
        port: 8080
        delay: 2
        timeout: 45
        state: started
      delegate_to: localhost
      become: false

    - name: "[4/5] 轮询业务 /healthz 接口返回 HTTP 200（严格健康门禁）"
      ansible.builtin.uri:
        url: "http://{{ ansible_host }}:8080/healthz"
        method: GET
        status_code: 200
        return_content: true
      register: health
      until: health.status == 200 and '"status":"ok"' in health.content
      retries: 12
      delay: 3
      delegate_to: localhost
      become: false

    - name: "[5/5] 探活通过，将节点重新挂载回负载均衡接管流量"
      ansible.builtin.uri:
        url: "http://{{ lb_api_host }}/upstream/app_backend/servers/{{ ansible_host }}"
        method: PATCH
        body_format: json
        body: { down: false }
        status_code: [200, 204]
      delegate_to: localhost
      become: false
```

---

## 四、发布执行与版本核验命令

```bash
# 1. 生产发版（通过 -e 显式注入经 CI 构建验签的不可变镜像版本号）
ansible-playbook -i inventories/prod/hosts.yml playbooks/rolling_deploy.yml \
  -e "app_version=2.14.3"

# 2. 发布完成后一键核验全集群生效版本是否 100% 收敛一致
ansible app_servers -i inventories/prod/hosts.yml -o -m ansible.builtin.command \
  -a "docker inspect -f '{{.Config.Image}} {{.State.Status}}' order-api"
```
