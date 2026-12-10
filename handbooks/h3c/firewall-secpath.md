## SecPath 转发流水线与安全域模型

![华三 SecPath 防火墙转发与安全策略流水线](/manual-assets/diagrams/h3c-secpath-flow.svg)

华三 SecPath F1000 / F5000 系列新一代防火墙基于 Comware V7/V9 状态检测引擎，采用 **首包慢转（Slow Path）+ 后续包会话快转（Fast Path）** 架构。所有接口默认不属于任何安全域且跨安全域流量默认全部拒绝（隐式 `Deny Any`），必须显式划分 **Security-Zone** 并下发策略放行。

| 内置安全域 | 典型绑定接口 | 安全信任级别 | 常见放行方向 |
| :--- | :--- | :--- | :--- |
| `Local` | 防火墙设备本身（所有本机接口 IP） | 最高（不可手工添加物理口） | OSPF/BGP/IKE/SSH/SNMP 管控流量必须放行至/自 `Local` 域 |
| `Management` | 带外管理口 `M-GigabitEthernet0/0/0` | 高 | 仅允许跳板机与监控平台访问 `Local` 域 |
| `Trust` | 内网核心互联口、办公网三层口 | 较高 | 允许访问 `DMZ` 与 `Untrust` 特定业务 |
| `DMZ` | 对外发布的 Web/API/堡垒机区 | 中 | 严格最小化：仅允许被访问指定端口，禁止主动直连内网核心 |
| `Untrust` | 运营商互联网出口、外联专线 | 最低 | 仅允许访问 `DMZ` 已发布服务的映射端口（禁止直通 `Trust`） |

```text
# 将三层物理口或子接口加入对应安全域（未加域的接口无法正常转发跨区流量）
system-view
security-zone name Trust
 import interface GigabitEthernet1/0/1
quit
security-zone name DMZ
 import interface GigabitEthernet1/0/2
quit
security-zone name Untrust
 import interface GigabitEthernet1/0/3
quit
```

## 对象组（Object-Group）与精细化 Security-Policy

Comware V7/V9 全面推行统一 **Security-Policy（安全策略）** 取代早期 V5 的 `zone-pair security` + `packet-filter`。生产规范要求**严禁在策略中散写裸 IP 与裸端口**，一律通过地址对象组与服务对象组解耦，便于批量变更与审计：

```text
# 1. 创建 IP 地址对象组与服务对象组
object-group ip address OG_OFFICE_NET
 description Office User Subnets
 network subnet 10.10.0.0 255.255.0.0
quit
object-group ip address OG_DMZ_WEB
 description External HTTPS Web Cluster
 network host address 10.20.10.11
 network host address 10.20.10.12
quit
object-group service OG_WEB_PORTS
 service tcp destination eq 80
 service tcp destination eq 443
quit

# 2. 编排安全策略（按自上而下顺序首条命中，细粒度放行在上、宽泛拒绝在下）
security-policy ip
 # 放行内网到 DMZ Web 服务并开启命中计数与日志
 rule 10 name PERMIT_TRUST_TO_DMZ_WEB
  source-zone Trust
  destination-zone DMZ
  source-ip OG_OFFICE_NET
  destination-ip OG_DMZ_WEB
  service OG_WEB_PORTS
  action pass
  counting enable
  logging enable
 quit

 # 放行互联网访问 DMZ（注意：DNAT 先于安全策略，目的 IP 必须写内网真实 IP！）
 rule 20 name PERMIT_UNTRUST_TO_DMZ_HTTPS
  source-zone Untrust
  destination-zone DMZ
  destination-ip OG_DMZ_WEB
  service OG_WEB_PORTS
  action pass
  counting enable
  logging enable
 quit

 # 放行防火墙与内网核心运行 OSPF 与网管 SSH（切勿漏配 Local 域！）
 rule 30 name PERMIT_OSPF_LOCAL
  source-zone Trust
  source-zone Local
  destination-zone Trust
  destination-zone Local
  service ospf
  action pass
 quit

 # 兜底拒绝规则并记录日志，方便故障期间快速揪出被拦截的五元组
 rule 999 name DENY_ALL_LOG
  action drop
  counting enable
  logging enable
 quit
quit
```

> **踩坑预警（三大高频翻车点）**：
> 1. **DNAT 与安全策略顺序**：SecPath 流水线先执行 `NAT Server`（DNAT），再查路由定出域，最后匹配 `Security-Policy`！因此放行外网访问发布服务时，`destination-ip` **必须填写转换后的内网真实 IP**，而非公网映射 IP。
> 2. **策略调整不踢已建会话**：修改或删除一条 `pass` 改为 `drop` 后，**已建立的长连接（如数据库/SSH/恶意隧道）在老化前仍会走快转会话表继续通信**！止血封禁攻击源时，必须紧接着执行 `reset session ipv4 source-ip <IP>` 强杀存量会话，或在策略下开启 `session-aging` 联动。
> 3. **漏放 `Local` 域**：防火墙上配完 OSPF/BGP/IPsec/BFD 死活起不来，90% 是忘了放行 `Trust/Untrust ↔ Local` 之间的协议端口（OSPF 89、BGP TCP 179、IKE UDP 500/4500、BFD UDP 3784/4784）。

## 状态会话表、长连接与非对称路由处理

SecPath 作为状态防火墙，默认会严格检查 TCP 报文的 `SYN` 首包与三向握手序列号：

- **长连接超时（如金融专网/数据库空闲断连）**：Comware 默认 TCP Established 会话老化时间为 `3600s`（部分低版本为 `1200s`）。对于长时间无心跳的核心业务，可通过 ACL 绑定**长连接策略**延长老化时间而不拉大全局会话内存压力：

```text
# 针对特定数据库网段开启长连接（空闲 24 小时不老化）
acl advanced 3050
 rule 10 permit tcp source 10.10.20.0 0.0.0.255 destination 10.30.10.50 0 destination-port eq 3306
quit
session persistent acl 3050 aging-time 24
```

- **非对称路径导致丢包**：若来回路径只经过单台防火墙（或双机未做主备状态同步），防火墙只看到回包 `SYN+ACK` 或纯 `ACK` 却未见过首包 `SYN`，会直接丢弃。正确做法是**修正路由保证对称转发**或部署 **IRF/RBM 双机热备同步会话表**；万不得已应急排障时可临时放宽状态检测：`undo session state-machine strict-check`（定位后务必恢复）。

## SecPath 会话与安全策略诊断命令

```text
display security-zone                             # 检查所有接口归属的安全域是否正确
display security-policy ip hit-count              # 核对各条安全策略的命中次数（判断流量是否落到预期规则）
display security-policy ip active                 # 验证策略实际生效顺序与关联对象组
display session table ipv4 source-ip 10.10.1.5 verbose  # 核查五元组状态、NAT 转换前后地址、老化倒计时及出接口
display session statistics summary                # 监控整机当前活跃会话数、新建速率（CPS）及会话上限占比
reset session ipv4 source-ip 203.0.113.88         # 紧急阻断恶意源 IP 的存量长连接会话
```
