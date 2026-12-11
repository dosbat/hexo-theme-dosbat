配置文件的动态生成是 Ansible 最核心的生产力场景。借助 `ansible.builtin.template` 与 **Jinja2** 模板引擎，运维团队只需维护一份 `.j2` 模板，就能根据每台主机的 CPU 核数、内存、所属分组和环境变量，精准渲染出千机千面的 Nginx、Redis、Systemd Unit 或 Prometheus 配置，并在落盘前通过 **`validate`** 拦截语法错误，彻底杜绝“改错一个分号搞挂全站”的事故。

---

## 一、Jinja2 核心语法与空白控制

Jinja2 模板仅包含三种界定符：
- `{{ ... }}`：输出变量或表达式结果
- `{% ... %}`：逻辑控制语句（`if`、`for`、`set`、`macro`）
- `{# ... #}`：模板注释（渲染后不会出现在目标配置文件中）

### 空白控制（Whitespace Control）避免渲染出海量空行

在 `{% for %}` 或 `{% if %}` 标签内侧加上减号 **`-`**（如 `{%- ... -%}`），可自动去除标签前后的多余换行与缩进，让生成的配置文件干净整齐、易于 `--diff` 审计：

```jinja2
{# templates/nginx_upstream.conf.j2 #}
# {{ ansible_managed }}
upstream {{ app_name }}_backend {
    least_conn;
{% for host in groups['app_servers'] | sort %}
    server {{ hostvars[host]['ansible_host'] }}:{{ hostvars[host]['app_port'] | default(8080) }} max_fails=3 fail_timeout=15s;
{% endfor %}
    keepalive {{ nginx_upstream_keepalive | default(64) }};
}

server {
    listen 80;
    server_name {{ app_domains | join(' ') }};

{% if enable_gzip | default(true) | bool %}
    gzip on;
    gzip_min_length 1k;
{% endif %}

    location / {
        proxy_pass http://{{ app_name }}_backend;
        proxy_http_version 1.1;
        proxy_set_header Connection "";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
    }
}
```

> **生产踩坑**：注意上例中 `groups['app_servers'] | sort`！如果不加 `| sort`，某些动态 Inventory 返回的主机顺序每次可能微调，会导致 `upstream` 里的 `server` 行顺序抖动，触发不必要的 `changed` 状态与服务 `reload`。同样，遍历字典时建议 `dict2items | sort(attribute='key')`。

---

## 二、SRE 高频 Jinja2 过滤器（Filters）实战速查

掌握以下 10 个核心过滤器，可覆盖 95% 以上的生产模板与变量转换需求：

| 过滤器 | 语法示例 | 生产作用 |
| :--- | :--- | :--- |
| **`default` / `d`** | `{{ port \| default(8080, true) }}` | 变量未定义或为空（第二参 `true`）时给兜底默认值 |
| **`mandatory`** | `{{ db_password \| mandatory('必须提供 db_password') }}` | 强制要求关键变量必须存在，缺失时立刻阻断发布 |
| **`bool` / `int`** | `{{ enable_tls \| bool }}` | 将字符串 `"true"`/`"yes"` 安全转为布尔，或将端口转为整数 |
| **`combine`** | `{{ base_cfg \| combine(env_cfg, recursive=True) }}` | 深度递归合并默认字典与环境定制字典 |
| **`to_nice_yaml`** | `{{ prometheus_config \| to_nice_yaml(indent=2) }}` | 直接将 Ansible 字典渲染为标准 YAML 配置文件 |
| **`to_nice_json`** | `{{ docker_daemon_cfg \| to_nice_json(indent=2) }}` | 渲染 `/etc/docker/daemon.json` 等 JSON 配置 |
| **`join` / `split`** | `{{ dns_servers \| join(', ') }}` | 列表拼装为逗号/空格分隔字符串 |
| **`map` / `selectattr`** | `{{ users \| selectattr('active', 'equalto', true) \| map(attribute='name') \| list }}` | 从复杂对象列表中过滤并提取特定字段 |
| **`regex_replace`** | `{{ version \| regex_replace('^v', '') }}` | 正则清洗版本号或主机名后缀 |
| **`ansible.utils.ipaddr`** | `{{ cidr \| ansible.utils.ipaddr('address') }}` | 网段、掩码、子网校验与 IP 提取（需 `netaddr` 库） |

### 利用 `to_nice_json` 优雅渲染 `/etc/docker/daemon.json`

与其手写容易漏逗号的 JSON 模板，不如在 `group_vars` 中定义标准 YAML 字典，模板文件只需 **1 行**：

```jinja2
{# templates/daemon.json.j2 #}
{{ docker_daemon_config | to_nice_json(indent=2) }}
```

---

## 三、`validate` 安全校验钩子：拦截配置语法炸弹

`ansible.builtin.template`（以及 `copy`/`lineinfile`）内置 `validate` 参数：Ansible 会先将渲染结果写入受控端临时文件 `%s`，运行校验命令，**只有返回码为 0 时才会原子替换目标文件**；一旦校验失败，原生产配置文件纹丝不动！

| 常见组件 | 生产 `validate` 命令写法 |
| :--- | :--- |
| **Nginx（主配置）** | `validate: "/usr/sbin/nginx -t -c %s"` |
| **SSH (`sshd_config`)** | `validate: "/usr/sbin/sshd -t -f %s"` |
| **Sudoers** | `validate: "/usr/sbin/visudo -cf %s"` |
| **HAProxy** | `validate: "/usr/sbin/haproxy -c -f %s"` |
| **Prometheus** | `validate: "/usr/local/bin/promtool check config %s"` |
| **JSON 文件** | `validate: "python3 -m json.tool %s"` |

```yaml
- name: 下发 sudoers 最小权限策略并强制 visudo 校验
  ansible.builtin.template:
    src: templates/sudoers_ops.j2
    dest: /etc/sudoers.d/90-ops-policy
    owner: root
    group: root
    mode: "0440"
    validate: "/usr/sbin/visudo -cf %s"
```

> **生产踩坑**：Nginx 的子配置文件（如 `/etc/nginx/conf.d/app.conf`）无法直接用 `nginx -t -c %s` 单独校验，因为它缺少外层 `http {}` 上下文！对于子配置，应采用 **`block` 落地 + `nginx -t` 全量校验 + `rescue` 自动回滚 `backup_file`** 的组合模式，切忌直接对子文件强写 `nginx -t -c %s` 导致校验必然报错。

---

## 四、`ansible_managed` 警示头与转义技巧

在 `ansible.cfg` 中自定义 `ansible_managed = Managed by Ansible - DO NOT EDIT MANUALLY`，并在每个 `.j2` 文件首行加上 `# {{ ansible_managed }}`，提醒值班人员切勿手工 `vim` 修改受控配置。

### 避开 `{{ }}` 冲突（如 Go Template / Prometheus / Docker `--format`）

如果配置文件本身也包含 `{{ }}`（例如 Prometheus 告警模板或 Docker Go 模板），必须使用 `{% raw %}...{% endraw %}` 包裹，防止 Jinja2 误解析报错：

```jinja2
{# templates/alert_rules.yml.j2 #}
groups:
  - name: host-alerts
    rules:
      - alert: HighCpuUsage
        expr: 100 - (avg by(instance) (irate(node_cpu_seconds_total{mode="idle"}[5m])) * 100) > {{ cpu_alert_threshold | default(85) }}
        annotations:
          summary: "{% raw %}实例 {{ $labels.instance }} CPU 使用率过高{% endraw %}"
```

---

## 五、本地离线调试与差异预览命令

在推送到真实集群前，可在控制节点本地直接预览渲染结果或对比线上差异：

```bash
# 1. 使用 --check --diff 对单台机器进行“零落盘”模板渲染差异比对（高亮显示 +/- 变动行）
ansible-playbook -i inventories/prod/hosts.yml deploy_nginx.yml --limit prod-web-01 --tags config --check --diff

# 2. 在本地快速验证 Jinja2 过滤器表达式是否符合预期（无需连任何远端主机）
ansible localhost -m ansible.builtin.debug -a 'msg="{{ ["10.0.1.2", "10.0.1.1"] | sort | join(",") }}"'

# 3. 将模板直接渲染到本地 /tmp 目录人工肉眼审查
ansible localhost -i inventories/prod/hosts.yml -m ansible.builtin.template \
  -a "src=templates/nginx_upstream.conf.j2 dest=/tmp/rendered_upstream.conf"
```
