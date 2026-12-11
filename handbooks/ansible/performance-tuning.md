Ansible 默认配置非常保守（`forks=5`、无 Pipelining、每次全量采集 Facts、默认 `linear` 强同步策略）。管理 10 台机器时感知不强，但一旦节点规模达到 **200~1,000+ 台**，一次简单的配置更新可能耗时 15~30 分钟。通过系统性调优传输层、调度层与缓存层，通常无需改造架构即可获得 **5~10 倍** 的端到端提速。

---

## 一、六大核心加速杠杆与收益量化对比

| 优化手段 | 默认值 | 生产推荐值 | 典型提速幅度 | 适用前提与注意事项 |
| :--- | :--- | :--- | :--- | :--- |
| **SSH ControlPersist** | 60s | `ControlPersist=120s~300s` | 2x ~ 3x | 复用单条 TCP/SSH 加密通道，消除重复密钥握手 |
| **SSH Pipelining** | `False` | `True` | **2x ~ 4x** | 免去 SFTP 上传临时脚本步骤；**必须关闭受控端 sudo `requiretty`** |
| **并发数 `forks`** | `5` | `20` ~ `100` | 线性提升 | 受控制节点 CPU/内存（每 Fork 约 30~50MB）与堡垒机 `MaxStartups` 约束 |
| **Facts 缓存 / 关闭** | 每次全量采集 | `gathering=smart` + Redis/JSON 缓存 | 省 2~5s/批 | 不需要主机系统信息的 Play 直接设 `gather_facts: false` |
| **执行策略 `strategy`** | `linear` | `free`（无依赖批处理） | 1.5x ~ 2x | 消除木桶效应（慢节点不再拖累快节点等待） |
| **异步任务 `async/poll`** | 同步阻塞 | `async: 600` + `poll: 0` | 消除超时卡死 | 适合大包解压、数据库备份、源码编译等长耗时任务 |

---

## 二、高并发 `ansible.cfg` 性能调优完整配置

```ini
# 面向 200~1000 台规模集群的加速段配置
[defaults]
forks                   = 50
internal_poll_interval  = 0.005       # 降低轮询间隔（默认 0.001 CPU 占用略高，0.005 平衡吞吐与 CPU）
gathering               = smart       # 仅在缓存缺失或过期时才采集 Facts
fact_caching            = redis       # 多控制节点共享推荐 redis；单机推荐 jsonfile
fact_caching_connection = 127.0.0.1:6379:0
fact_caching_timeout    = 7200        # 缓存 2 小时
callbacks_enabled       = ansible.posix.profile_tasks, ansible.posix.timer

[ssh_connection]
pipelining              = True
# 开启压缩与长连接复用；调大超时防弱网误判
ssh_args                = -C -o ControlMaster=auto -o ControlPersist=300s -o PreferredAuthentications=publickey
control_path_dir        = /dev/shm/ansible_cp   # 控制 Socket 放内存盘 /dev/shm 降低磁盘 I/O
control_path            = %(directory)s/%%C     # %C 为连接哈希，彻底避免主机名过长触发 Unix Socket 108 字节上限
retries                 = 2
```

> **生产踩坑**：务必使用 `control_path = %(directory)s/%%C`！在云环境中主机名常带有长域名后缀（如 `prod-ap-southeast-1-order-api-01.internal.company.com`），传统的 `%%h-%%p-%%r` 极易超过 Linux Unix Domain Socket 路径 **108 字节** 硬限制，导致 ControlPersist 静默失效甚至直接报错 `ControlPath too long`。

---

## 三、精细化裁剪 Facts 与 `strategy: free`

### 1. 按需采集 Facts 子集（`gather_subset`）

全量 `setup` 会扫描所有挂载点、网卡、PCI 设备和 LVM 信息，在挂载了大量 NFS/容器卷的宿主机上单次 `gather_facts` 就能卡住 20 秒以上！如果 Playbook 只用到 IP 和操作系统版本，应显式裁剪：

```yaml
- name: 仅采集基础网络与系统发行版 Facts（跳过耗时的硬件/挂载点扫描）
  hosts: all
  gather_facts: true
  gather_subset:
    - "!all"
    - "!min"
    - network
    - distribution
```

### 2. `linear` vs `free` 执行策略

- **`strategy: linear`**（默认）：所有主机必须全部完成 Task 1，才能一起进入 Task 2。若集群里有 1 台节点网络抖动慢了 30 秒，其余 99 台全部干等。
- **`strategy: free`**：每台主机各自以最快速度独立跑完整个 Play，互不阻塞。**适用场景**：大规模独立节点软件安装、补丁修复、配置下发（**注意**：涉及主从顺序依赖或 `run_once` 协同的剧本仍需保持 `linear`）。

---

## 四、异步并发（`async` / `poll`）突破 SSH 超时与长任务瓶颈

对于数据库逻辑备份、大镜像拉取、全量安全扫描等超过 2 分钟的任务，直接同步执行容易被防火墙/NAT 掐断空闲 SSH 连接。应采用 **Fire-and-Forget + 统一轮询回收** 模式：

```yaml
- name: 异步并发拉取大型基础容器镜像（不阻塞当前批次）
  ansible.builtin.command: docker pull registry.internal.com/base/ml-runtime:4.2
  async: 900              # 允许最长执行 15 分钟
  poll: 0                 # 立即返回，不等待完成，直接下发下一批或下一任务
  register: pull_job

- name: 并行执行其他不依赖该镜像的轻量配置任务
  ansible.builtin.template:
    src: agent.conf.j2
    dest: /etc/agent/agent.conf
    mode: "0644"

- name: 统一等待异步拉取任务全部完成并检查结果
  ansible.builtin.async_status:
    jid: "{{ pull_job.ansible_job_id }}"
  register: job_result
  until: job_result.finished
  retries: 60
  delay: 15
```

---

## 五、Mitogen 加速引擎评估与注意事项

**Mitogen for Ansible** 通过替换 Ansible 默认的传输层，在受控端通过单条持久化 Python 进程多路复用后续所有模块调用（免去重复 `fork` Python 解释器与传输 AnsiballZ），在数百个小 Task 的场景下可再提速 **3~7 倍**。

```ini
# ansible.cfg 启用 Mitogen（需提前 pip install mitogen）
[defaults]
strategy_plugins = /opt/ansible-venv/lib/python3.11/site-packages/ansible_mitogen/plugins/strategy
strategy         = mitogen_linear
```

> **生产选型警示**：Mitogen 并非 Ansible 官方维护，对新版 `ansible-core`（如 2.16/2.17+）的适配往往存在滞后，且在极少数自定义连接插件或复杂 `become` 切换场景下可能出现兼容性问题。**生产建议**：优先用原生 `Pipelining + ControlPersist + Forks + Facts 缓存`（已能满足 90% 场景），确需 Mitogen 时务必先锁定匹配版本并在 Staging 完整回归测试。

---

## 六、性能瓶颈定位与压测核验命令

优化前切忌拍脑袋，先开启 `profile_tasks` 精准量化每一秒花在哪里：

```bash
# 1. 临时开启任务耗时排行榜运行一次 Playbook，精确找出 Top 10 最慢 Task
ANSIBLE_CALLBACKS_ENABLED=ansible.posix.profile_tasks,ansible.posix.timer \
  ansible-playbook -i inventories/prod/hosts.yml playbooks/site.yml

# 2. 检查控制节点 ControlPersist 复用 Socket 是否真正建立生效
ls -la /dev/shm/ansible_cp/

# 3. 调整控制节点本地打开文件描述符上限，防止高 forks 时控制端报 Too many open files
ulimit -n 65535
```
