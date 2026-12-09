## Redis 6/7 ACL 最小权限模型与实战配置

在 Redis 6.0 之前，Redis 仅有单一全局密码 `requirepass`，所有业务方、运维脚本、监控采集器共用最高权限，一旦某个边缘服务泄露密码或误执行 `FLUSHALL`，整个实例即遭毁灭性打击。Redis 6.0 引入 **ACL（Access Control List）**，并在 Redis 7.0 进一步支持按 Key 区分读/写权限（`%R~` / `%W~`）与多组选择器（Selectors），实现真正的生产最小权限隔离。

### 核心 ACL 语法速查

| 规则类别 | 语法示例 | 含义说明 |
| :--- | :--- | :--- |
| **启用/密码** | `on` / `off` / `>Secret#2026` / `nopass` | 启用或禁用用户；`>` 添加明文密码（自动 SHA-256 哈希存储）；`<` 删除指定密码 |
| **命令分类** | `+@read` `-@dangerous` `+@string` `+evalsha` | 按官方分类批量授权或禁止（用 `ACL CAT` 查看所有分类，`ACL CAT dangerous` 查看高危命令） |
| **Key 空间** | `~order:*` `~cart:*` `%R~config:*` `%W~log:*` | 限制可访问的 Key 前缀；Redis 7.0+ 支持只读前缀 `%R~` 与只写前缀 `%W~` |
| **Pub/Sub 频道** | `&notify:*` `resetchannels` | 限制允许订阅/发布的频道前缀（Redis 6.2+ 默认关闭所有频道，需显式放行） |

### 生产多角色最小权限划分实战

切忌把业务应用挂在内置 `default` 用户上。推荐按“业务应用只读写自有前缀 + 监控采集只读指标 + 运维独占管理账号”拆分角色：

```bash
# 1. 创建订单服务账号：仅允许读写 order:* 与 idemp:*，开放常规读写命令，禁止全部危险与管理命令
ACL SETUSER svc_order on >Ord#9xK2!mP8q \
  ~order:* ~idemp:* \
  +@read +@write +@hash +@set +@sortedset +@scripting \
  -@dangerous -@admin -@blocking \
  -keys -flushdb -flushall -config -debug

# 2. 创建报表只读账号（Redis 7.0+）：仅允许读取 report:* 前缀，杜绝任何写入
ACL SETUSER svc_report on >Rpt#4vL7!nQ2z \
  %R~report:* \
  +@read -@dangerous -keys

# 3. 创建 Prometheus Exporter 监控账号：仅允许 INFO / PING / SLOWLOG / CONFIG GET（不可改配置）
ACL SETUSER monitor_prom on >Mon#8tW3!bR5x \
  nocommands +ping +info +slowlog|get +slowlog|len +latency|latest +cluster|info +cluster|nodes

# 4. 收敛并加固内置 default 用户：取消免密登录并禁止危险操作（或直接 off 彻底停用）
ACL SETUSER default on >Adm#7cY9!zH4v -@dangerous +@read +@write
# 若全部客户端均支持 AUTH username password（RESP2/RESP3），最安全做法是直接禁用 default：
# ACL SETUSER default off nopass nocommands

# 5. 验证用户权限并持久化到外部 ACL 文件
ACL GETUSER svc_order
ACL SAVE
```

---

## `aclfile` 持久化与业务无停机密码轮换

在 `redis.conf` 中配置独立 `aclfile` 后，在线通过 `ACL SETUSER` 修改的权限不会自动写回磁盘，**必须执行 `ACL SAVE`** 才会落盘，否则实例重启后所有变更全部丢失（注意：`aclfile` 与 `redis.conf` 内联 `user` 指令互斥，不可混用）。

```conf
# redis.conf 中配置外部 ACL 文件（权限必须设为 0600，属主 redis:redis）
aclfile /etc/redis/users.acl
# 限制 ACL 认证失败日志长度，便于审计暴力破解
acllog-max-len 256
```

### 零停机在线轮换密码标准 SOP

Redis ACL 天生支持**单个用户同时拥有多个有效密码**，利用这一特性可在零报错、零中断的前提下安全完成密码轮换：

```bash
# 第一步：为业务账号追加新密码（此时旧密码和新密码同时有效）
redis-cli --user admin --pass "$ADMIN_PASS" ACL SETUSER svc_order '>NewPass#2026Q4!'
redis-cli --user admin --pass "$ADMIN_PASS" ACL SAVE

# 第二步：更新配置中心（Nacos/Vault/K8s Secret）并滚动重启业务 Pod，全部切至新密码
# 第三步：观察服务端客户端连接与 ACL LOG 确认旧密码已无流量（等待至少一个连接池最大生命周期）
redis-cli --user admin --pass "$ADMIN_PASS" ACL LOG 20

# 第四步：移除旧密码并持久化
redis-cli --user admin --pass "$ADMIN_PASS" ACL SETUSER svc_order '<Ord#9xK2!mP8q'
redis-cli --user admin --pass "$ADMIN_PASS" ACL SAVE
```

> **主从与集群同步避坑**：**ACL 变更不会通过主从复制自动同步到从库或 Cluster 其它分片！** 每次执行 `ACL SETUSER` / `ACL SAVE` 必须通过 Ansible/自动化运维平台同步推送到所有主从节点，同时主从复制账号本身也需配置独立 `masteruser` / `masterauth` 且拥有 `+psync +replconf +ping` 权限。

---

## 高危命令禁用策略：ACL vs `rename-command`

以下高危命令一旦在生产误触发或被利用，将直接导致全库清空、主线程假死或提权写磁盘（如经典的利用 `CONFIG SET dir /root/.ssh` 写公钥入侵）：

| 高危命令 | 典型危害 | 推荐替代方案 |
| :--- | :--- | :--- |
| `FLUSHALL` / `FLUSHDB` | 瞬间清空全实例/当前库数据 | 仅限运维应急审批后临时开启，或改用异步清理 |
| `KEYS` | $O(N)$ 全库遍历阻塞主线程数秒 | 严格使用 `SCAN cursor MATCH pattern COUNT 100` |
| `DEBUG` | `DEBUG SEGFAULT` 直接崩溃、`DEBUG SLEEP` 卡死实例 | 生产彻底禁止（Redis 7.0 默认关闭） |
| `CONFIG` | 篡改 `dir`/`dbfilename` 结合 RDB 写任意系统文件 | 业务禁用；只读巡检仅开放 `config|get` |
| `SAVE` / `SHUTDOWN` | 同步落盘阻塞全部读写 / 直接停服 | 持久化统一用 `BGSAVE`，停服走运维编排 |

### Redis 7.0+ 原生安全开关（强烈推荐）

传统 `rename-command CONFIG ""` 在 Redis Sentinel、Redis Cluster 及部分云托管工具中极易引发兼容问题（且 Redis 7.0 已标记为废弃）。**Redis 6/7 最佳实践是结合 ACL 细粒度禁用 + Redis 7.0 保护配置开关**：

```conf
# Redis 7.0+ 禁止运行时通过 CONFIG SET 修改 dir、dbfilename、logfile、aclfile 等敏感路径
enable-protected-configs no
# 禁止所有用户执行 DEBUG 命令（即使管理员也无法误触）
enable-debug-command no
# 禁止运行时动态加载外部 .so 模块，封堵提权后门
enable-module-command no

# 若仍运行旧版 Redis 5.x，才退而使用 rename-command（注意不要在集群中禁用 CLUSTER/REPLCONF）
# rename-command FLUSHALL ""
# rename-command FLUSHDB ""
# rename-command KEYS ""
# rename-command DEBUG ""
```

---

## 网络边界隔离与 TLS 传输加密加固

### 1. 网络层三道防线

- **严禁绑定 `0.0.0.0` 暴露公网**：`bind` 仅监听内网业务网卡 IP 与 `127.0.0.1`；必须保持 `protected-mode yes`。
- **宿主机防火墙 / 云安全组白名单**：仅放通应用服务器网段与跳板机访问 `6379`（及集群总线端口 `16379`、哨兵 `26379`），彻底拒绝跨 VPC 非授权探测。
- **非 root 用户运行**：始终以独立低权限 `redis` 系统用户启动，数据目录与证书文件权限严格设为 `0700` / `0600`。

### 2. Redis 6/7 原生 TLS 与双向认证（mTLS）配置

金融、支付、政务或跨机房公网/专线传输场景，需开启原生 TLS 加密（编译时需带 `BUILD_TLS=yes`）：

```conf
# 关闭明文端口，仅开放 TLS 端口（平滑迁移期可暂时同时开启 port 6379 和 tls-port 6380）
port 0
tls-port 6380

# 服务端证书、私钥与 CA 根证书
tls-cert-file /etc/redis/tls/redis-server.crt
tls-key-file /etc/redis/tls/redis-server.key
tls-ca-cert-file /etc/redis/tls/ca.crt

# 强制双向认证（mTLS），客户端必须提供受信任 CA 签发的证书；若仅需单向加密设为 no
tls-auth-clients yes
# 仅允许安全协议版本，禁用老旧 TLSv1.0/1.1
tls-protocols "TLSv1.2 TLSv1.3"
tls-prefer-server-ciphers yes

# 开启主从复制与 Cluster 节点间通信 TLS 加密
tls-replication yes
tls-cluster yes

# 开启 TLS 会话缓存复用，大幅降低客户端重连时的握手 CPU 消耗
tls-session-caching yes
tls-session-cache-size 5000
tls-session-cache-timeout 300
```

使用 `redis-cli` 连接 mTLS 实例验证：

```bash
redis-cli --tls \
  --cert /etc/redis/tls/client.crt \
  --key /etc/redis/tls/client.key \
  --cacert /etc/redis/tls/ca.crt \
  -h 10.0.12.15 -p 6380 \
  --user svc_order --askpass PING
```

### 3. TLS 性能损耗评估与补偿策略

| 指标维度 | 明文 TCP | 开启 TLS 1.3（单线程） | TLS 1.3 + `io-threads 4` |
| :--- | :--- | :--- | :--- |
| **单实例吞吐（QPS）** | 基准 100% | 下降 **25%~35%** | 仅下降 **10%~15%** |
| **平均 RTT 延迟** | 0.25 ms | +0.08 ~ 0.15 ms | +0.06 ~ 0.12 ms |
| **新建连接耗时** | < 1 ms | 5 ~ 15 ms（完整握手） | 1 ~ 3 ms（会话复用） |

**生产减损建议**：开启 TLS 后，**客户端务必使用长连接池**（禁止短连接反复握手），并结合 4 核以上机器开启 `io-threads 4`（及 `io-threads-do-reads yes`）将加解密开销分摊到 I/O 线程；内网同机房受信 VPC 内若无合规硬要求，通常保持明文以换取最低延迟与 CPU 成本。

### 安全加固上线检查清单

- [ ] `default` 用户已禁用免密或下线，各业务使用独立 ACL 用户并限定 Key 前缀与命令集。
- [ ] `aclfile` 权限为 `0600`，所有主从及分片节点 ACL 策略保持一致。
- [ ] `enable-protected-configs`、`enable-debug-command`、`enable-module-command` 均设为 `no`。
- [ ] 定期巡检 `ACL LOG` 排查异常认证失败与越权尝试，建立证书过期前 30 天自动告警。
