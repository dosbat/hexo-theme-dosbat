## RG-WALL 安全域模型与报文处理流水线

![锐捷 RG-WALL 防火墙报文处理与源进源出流水线](/manual-assets/diagrams/ruijie-wall-flow.svg)

锐捷 **RG-WALL 1600-Z / 1600-M / Z 系列下一代防火墙**基于状态检测（Stateful Inspection）与硬件加速引擎工作。所有三层接口必须加入对应的安全域（Security Zone），**默认域间策略为全拒绝（Implicit Deny All）**，且首包走慢路径（查路由、匹配域间安全策略、执行 DNAT/IPS/SNAT 并创建会话），后续报文命中会话表直接走快路径线速转发：

| 默认安全域 | 典型信任级别与角色 | 典型接入接口 | 策略管控基线 |
| :--- | :--- | :--- | :--- |
| `local` | 防火墙设备自身控制平面 | 所有接口本机 IP（管理/BGP/OSPF/IPsec） | 仅放行运维管理网段 SSH/HTTPS 与互联协议，严禁对公网开放 |
| `trust` | 内部可信办公/核心区 | 下联核心交换机互联口 | 允许按最小端口访问 DMZ 与外网，默认拒绝高危横向端口 |
| `dmz` | 对外服务隔离区 | Web/邮件/堡垒机服务器网段 | 允许外部访问指定 80/443 端口；**严禁 DMZ 主动发起访问 Trust** |
| `untrust` | 外部不可信互联网 | 电信/联通等公网 WAN 出口 | 强制开启抗 DDoS、源进源出与 IPS，仅放行明确映射业务 |

## 安全域绑定、地址/服务对象与安全策略实战

现代 RG-WALL（RGOS 11.x/12.x 安全架构）推荐采用**对象化（Address/Service Object）+ 域间统一 `security-policy`** 模式编写策略，便于审计与批量变更；同时在放行内网或外网规则时必须精确到五元组并开启命中日志：

```cisco
! 1. 创建自定义安全域并将物理/聚合接口绑定至对应安全域
zone security trust
zone security dmz
zone security untrust

interface GigabitEthernet 0/0
 ip address 10.0.0.2 255.255.255.252
 zone-member security trust
 description To-Core-VSU

interface GigabitEthernet 0/1
 ip address 172.16.10.1 255.255.255.0
 zone-member security dmz
 description To-DMZ-Servers

interface GigabitEthernet 0/2
 ip address 113.108.1.2 255.255.255.248
 zone-member security untrust
 ! 多运营商出口开启源进源出（记录入接口与下一跳，保障回包走原路）
 reverse-route
 description WAN1-Telecom

! 2. 定义地址对象与服务对象（避免策略中散落裸 IP 难以维护）
object network OBJ-OFFICE-NET
 subnet 10.10.0.0 255.255.0.0
object network OBJ-DMZ-WEB
 host 172.16.10.50

object service OBJ-TCP-8443
 service tcp destination eq 8443

! 3. 配置细粒度安全策略（自上而下按顺序匹配，首条命中即生效）
security-policy
 rule name Permit-Untrust-to-DMZ-Web
  source-zone untrust
  destination-zone dmz
  source-ip any
  destination-ip OBJ-DMZ-WEB
  service https
  service OBJ-TCP-8443
  profile ips IPS-WEB-STRICT
  action permit
  log session-start
 exit
 rule name Permit-Office-to-Internet
  source-zone trust
  destination-zone untrust
  source-ip OBJ-OFFICE-NET
  destination-ip any
  service http
  service https
  service dns
  action permit
 exit
 rule name Deny-DMZ-to-Trust
  source-zone dmz
  destination-zone trust
  source-ip any
  destination-ip any
  action deny
  log session-start
 exit
```

> **版本语法与地址匹配避坑**：RG-WALL 安全策略中若业务经过 **DNAT（公网映射至 DMZ 私网）**，在流水线中 DNAT 还原发生在安全策略匹配**之前**，因此策略中的 `destination-ip` 必须填写**转换后的 DMZ 真实内网地址（`172.16.10.50`）**，而不是公网 IP！另外，部分老旧 RGOS 路由器内置防火墙模式采用 `zone-pair security` + `inspect` 语法，上线前务必通过 `show version` 与 `?` 核对当前平台语法。

## 会话表分析、非对称路由与长连接调优

防火墙排错的核心抓手是**实时会话表（Session Table）**。正常建立的双向连接会在会话表中同时记录正反两个方向流向、NAT 前后地址以及剩余老化时间（TTL）：

- **非对称路由断流排查**：若内网去程流量经过防火墙（`SYN`），但回程流量经由三层交换机直连或另一条路由绕过防火墙（`SYN-ACK` 未过墙），防火墙在收到后续 `ACK/Data` 时因缺失完整三次握手状态会直接丢包。解决之道是严格保证路由对称，或对多线入口开启 **`reverse-route`（源进源出）**。
- **数据库/SSH 长连接空闲断连调优**：防火墙默认 TCP 会话空闲老化时间通常为 `1800~3600` 秒，若 ERP/数据库客户端存在长时间无心跳的静默连接，会被防火墙主动回收会话导致业务报错 `Connection Reset`。除在应用层开启 Keepalive 外，可针对特定服务调整老化超时。

```cisco
! 按源/目的 IP 或协议精准检索会话表（定位是否命中策略、NAT 转换结果及出接口）
show session source-ip 10.10.10.88
show session destination-ip 172.16.10.50 detail
show session count

! 调整特定协议会话老化时间（如将 TCP 长连接延长至 7200 秒，加快半开连接回收防耗尽）
session aging-time tcp 7200
session aging-time tcp-syn 15
session aging-time udp 60

! 修改安全策略后若需立刻阻断已建立的违规长连接，必须手工清理对应会话
clear session source-ip 10.10.10.88
```

## IPS 入侵防御与抗 DDoS 攻击防护基线

面向互联网暴露的 `untrust` 边界接口必须叠加**抗 DDoS 泛洪清洗 + IPS 特征防御**，兼顾安全与业务低误报：

```cisco
! 1. 开启抗 DDoS 防护（SYN Proxy 抵御半开攻击，阈值按出口带宽压测调整）
ddos-protect enable
ddos-protect syn-flood threshold 5000 action syn-proxy
ddos-protect udp-flood threshold 10000 action drop
ddos-protect icmp-flood threshold 2000 action drop
ddos-protect port-scan threshold 500 action drop
ddos-protect ip-scan threshold 500 action drop

! 2. 创建 IPS 防护模板（新上线建议先设 alert 观察 3~7 天排除业务误报，再切 block）
ips profile IPS-WEB-STRICT
 signature-set severity critical action block
 signature-set severity high action block
 signature-set severity medium action alert
 exit

! 3. 检查特征库版本、IPS 拦截统计与抗 DDoS 实时告警
show ips version
show ips statistics
show ddos-protect statistics
show security-policy hit-count
```

> **IPS 投产防误杀原则**：切勿在未评估的情况下直接对核心业务流量开启全量 `block` 动作。标准投产流程为：**先绑定 `alert` 旁路审计一周 → 导出高频触发签名确认是否存在自研业务/扫描器误报 → 对误报签名添加例外白名单 → 正式切换关键漏洞（高危/严重）为 `block` 拦截**。
