## 认证授权体系与 SCRAM-SHA-256 强制启用

MongoDB 默认安装时**未开启访问控制（Authentication）**，历史上大量勒索拖库事故均源于未开启认证且直接暴露 `27017` 端口至公网。生产环境上线前，必须在所有节点启用 **RBAC（基于角色的访问控制）** 与 **SCRAM-SHA-256** 强认证机制。

### 生产初始化管理员与最小权限业务账号

在首次启用认证前，先在本地连接无认证实例创建 `root` / `userAdminAnyDatabase` 超级管理员，随后按业务库拆分最小权限账号：

```javascript
// 1. 创建全局超级运维账号（仅限 DBA 离线/堡垒机使用，严禁配置给业务应用）
use admin;
db.createUser({
  user: "dba_root",
  pwd: passwordPrompt(), // 交互式安全输入，避免明文落入 shell 历史
  roles: [
    { role: "root", db: "admin" }
  ],
  mechanisms: ["SCRAM-SHA-256"]
});

// 2. 为订单微服务创建严格限定单库的最小读写账号
use order_db;
db.createUser({
  user: "app_order_rw",
  pwd: "Complex!Order#2026Pass",
  roles: [
    { role: "readWrite", db: "order_db" }
  ],
  mechanisms: ["SCRAM-SHA-256"]
});

// 3. 为只读分析、备份与监控分配专属角色账号
use admin;
db.createUser({
  user: "backup_bot",
  pwd: "Complex!Backup#2026Pass",
  roles: [
    { role: "backup", db: "admin" },
    { role: "read", db: "local" }
  ],
  mechanisms: ["SCRAM-SHA-256"]
});

db.createUser({
  user: "monitor_exporter",
  pwd: "Complex!Monitor#2026Pass",
  roles: [
    { role: "clusterMonitor", db: "admin" },
    { role: "read", db: "local" }
  ],
  mechanisms: ["SCRAM-SHA-256"]
});
```

常见内置角色权限边界速查：

| 内置角色 | 授权库 | 权限边界与适用对象 |
| :--- | :--- | :--- |
| `read` | 指定业务库 | 只读查询与聚合，适合 BI 报表、只读分析微服务 |
| `readWrite` | 指定业务库 | 单库读写及建索引，**日常业务微服务标准上限** |
| `dbAdmin` | 指定业务库 | 索引管理、集合统计与 Compact，不含数据读写权限 |
| `backup` / `restore` | `admin` | 专用于 `mongodump` / `mongorestore` 全实例备份恢复 |
| `clusterMonitor` | `admin` | 只读采集 `serverStatus`、`rs.status()`、`sh.status()`，专供 Prometheus Exporter |

## 副本集与分片节点间互信：`keyFile` 与 x.509 双向认证

只要在副本集或分片集群中开启了 `security.authorization: enabled`，集群内部所有成员（`mongod`、`mongos`、CSRS）之间也**必须配置内部身份认证（Internal Membership Authentication）**，否则成员间无法同步 Oplog 或通信。

### 方式一：`keyFile` 共享密钥（中小型集群最常用）

```bash
# 1. 生成 756 字节（Base64 后约 1024 字符）高强度随机 keyFile
openssl rand -base64 756 > /etc/mongodb/mongo-cluster.key

# 2. 严格收敛文件属主与权限为 400（若权限非 400/600，mongod 将直接拒绝启动！）
chown mongod:mongod /etc/mongodb/mongo-cluster.key
chmod 400 /etc/mongodb/mongo-cluster.key

# 3. 安全分发至副本集/分片集群的全部成员节点（每台节点内容与权限必须完全一致）
```

### 方式二：x.509 双向证书认证（金融/等保高安全基线）

在高等级合规环境中，推荐使用企业私有 CA 签发的 **x.509 客户端/服务端证书** 替代静态 `keyFile`，实现节点互信与轮换免重启：
- 每个集群成员证书的 `DN`（Distinguished Name）中，`O`（Organization）与 `OU`（Organizational Unit）必须完全一致，仅 `CN`（Common Name）对应各自节点的域名或 IP。
- 通过 `security.clusterAuthMode: x509` 启用，结合证书管理系统实现定期无感平滑轮换。

## 传输加密 TLS 与网络隔离 `mongod.conf` 生产模板

明文传输数据在内网抓包或跨机房专线场景下存在严重泄密风险。生产环境必须同时开启 **TLS 1.2+ 全链路加密** 并收紧网络监听地址：

```yaml
# /etc/mongod.conf 安全加固核心配置
net:
  port: 27017
  bindIp: 127.0.0.1,10.0.1.11             # 严禁绑定 0.0.0.0 或公网网卡 IP！
  tls:
    mode: requireTLS                       # 强制客户端与集群内部全部使用 TLS 加密
    certificateKeyFile: /etc/mongodb/tls/node11.pem
    CAFile: /etc/mongodb/tls/internal-ca.crt
    disabledProtocols: TLS1_0,TLS1_1       # 禁用存在漏洞的老旧 TLS 协议
    allowConnectionsWithoutCertificates: true  # 允许普通业务用 SCRAM 认证，仅加密链路

security:
  authorization: enabled
  keyFile: /etc/mongodb/mongo-cluster.key  # 若使用 x.509 互信，改为 clusterAuthMode: x509
  javascriptEnabled: false                 # 禁用服务端 JS 执行（$where/MapReduce），封堵注入与 CPU 滥用
```

## 安全加固与审计避坑清单

- **严禁裸露公网与关闭默认无密监听**：云安全组 / iptables 仅允许业务所在 VPC 子网与跳板机访问 `27017` 端口，坚决杜绝 `0.0.0.0/0` 入站放行。
- **禁用服务端 JavaScript（`javascriptEnabled: false`）**：`$where` 与旧版 MapReduce 会在服务端启动 JS 解释器，不仅无法走索引拖垮性能，更存在 NoSQL 注入执行任意逻辑的高危隐患。
- **平滑过渡 TLS 零停机**：存量明文集群升级至 `requireTLS` 时，遵循官方四步滚动法：`preferTLS`（服务端兼容明文与密文）→ 客户端陆续切换开启 TLS → 核验日志确认无明文连接 → 服务端滚动切换为 `requireTLS`。
- **定期轮换账号密码与清理离职凭证**：利用 MongoDB 支持同时并存新旧账号的特性，先创建新账号灰度切换应用配置，确认旧账号在日志中零登录记录后再 `dropUser()`。
