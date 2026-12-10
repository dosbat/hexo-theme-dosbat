## USG6000E 报文处理流水线与安全区域架构

![华为 USG 防火墙报文处理与安全策略流水线](/manual-assets/diagrams/huawei-usg-security-flow.svg)

华为 USG6000E（下一代防火墙 NGFW）采用**“首包建立状态会话，后续包查会话表硬件快转”**的流水线引擎。深入理解数据包的完整检查顺序，是精准排查防火墙莫名丢包与策略不命中的核心前提：

1. **接口入站与黑名单/DoS 防护**：丢弃命中黑名单、畸形包或异常攻击探测的流量。
2. **查会话表（Session Table）**：若为已建连流的**后续报文**，直接跳过路由与安全策略，按会话表项的出接口、下一跳及 NAT 转换规则高速转发。
3. **首包查询 Server-Map 表**：若未命中会话表，先查动态/静态 Server-Map（如 NAT Server 映射或 ASPF 为 FTP 数据通道预开的临时放行通道）。
4. **目的 NAT（NAT Server）与路由查表**：先完成目的地址转换，再查路由表确定出接口与目的安全区域（Destination Zone）。
5. **域间安全策略匹配（Security-Policy）**：根据源/目区域、源/目 IP、服务/应用、用户与时间段自顶向下首次匹配；默认兜底策略 `default` 为 **Deny**。
6. **源 NAT 与内容安全检测（UTM）**：策略放行后执行源地址转换，并按需送入 IPS/AV/URL 过滤引擎检测，最终写入五元组会话表并转发。

### 四大内置安全区域（Security Zone）优先级

防火墙接口**必须加入某个安全区域**后才能收发业务流量，未加区域的接口默认丢弃所有经过的数据包：

| 安全区域 | 默认优先级 | 典型绑定接口与用途 | 关键特性 |
| :--- | :--- | :--- | :--- |
| **Local** | `100` | 防火墙**自身所有接口的本机流量**（无需手工加口） | 凡发往防火墙自身（Ping/SSH/BGP/OSPF/IPsec IKE）的流量均属与 Local 域通信 |
| **Trust** | `85` | 内网核心互联口、办公网/生产内网侧接口 | 高可信内部网络 |
| **DMZ** | `50` | 对外发布 Web/API/邮件服务的隔离区接口 | 介于内网与互联网之间的半可信缓冲带 |
| **Untrust** | `5` | 互联网运营商公网出口、第三方不可信接入 | 最低可信度，严禁直接对内网全放行 |

> **防火墙高频新手坑**：在 USG6000E 上给接口配完 IP 后却发现 **Ping 不通防火墙自身接口、OSPF/BGP 建不起邻居、SSH 连不上**——99% 是因为漏了两条关键配置：一是该接口未开启 `service-manage ping/ssh permit`（管理访问控制开关），二是未放行 `Trust/Untrust ↔ Local` 域间安全策略（或未允许协议端口如 TCP 179 / 协议号 89）。

## 精细化 Security-Policy 生产实战

USG6000E 采用统一化 `security-policy` 视图（替代早期包过滤与域间旧写法），遵循**最小权限原则**：必须细化到具体地址对象组（Address-Set）、服务对象组（Service-Set），禁止写 `source-address any + action permit` 裸奔策略。

```text
# 1. 将物理/聚合接口加入安全区域并按需开启接口管理权限
[USG6000E] firewall zone trust
[USG6000E-zone-trust] add interface GigabitEthernet 1/0/1
[USG6000E-zone-trust] quit
[USG6000E] firewall zone dmz
[USG6000E-zone-dmz] add interface GigabitEthernet 1/0/2
[USG6000E-zone-dmz] quit
[USG6000E] firewall zone untrust
[USG6000E-zone-untrust] add interface GigabitEthernet 1/0/0
[USG6000E-zone-untrust] quit

[USG6000E] interface GigabitEthernet 1/0/1
[USG6000E-GigabitEthernet1/0/1] ip address 10.10.254.1 255.255.255.252
[USG6000E-GigabitEthernet1/0/1] service-manage ping permit
[USG6000E-GigabitEthernet1/0/1] service-manage ssh permit
[USG6000E-GigabitEthernet1/0/1] quit

# 2. 定义对象组，便于后续大规模变更维护
[USG6000E] ip address-set AS_OFFICE type object
[USG6000E-object-address-set-AS_OFFICE] address 10.10.20.0 mask 24
[USG6000E-object-address-set-AS_OFFICE] quit
[USG6000E] ip address-set AS_DMZ_WEB type object
[USG6000E-object-address-set-AS_DMZ_WEB] address 172.16.10.10 mask 32
[USG6000E-object-address-set-AS_DMZ_WEB] quit

# 3. 配置精细化安全策略（支持调用 IPS/AV 安全配置文件与命中日志）
[USG6000E] security-policy
[USG6000E-policy-security] rule name P10_OFFICE_TO_WEB
[USG6000E-policy-security-rule-P10_OFFICE_TO_WEB] source-zone trust
[USG6000E-policy-security-rule-P10_OFFICE_TO_WEB] destination-zone dmz
[USG6000E-policy-security-rule-P10_OFFICE_TO_WEB] source-address address-set AS_OFFICE
[USG6000E-policy-security-rule-P10_OFFICE_TO_WEB] destination-address address-set AS_DMZ_WEB
[USG6000E-policy-security-rule-P10_OFFICE_TO_WEB] service http
[USG6000E-policy-security-rule-P10_OFFICE_TO_WEB] service https
[USG6000E-policy-security-rule-P10_OFFICE_TO_WEB] profile ips default
[USG6000E-policy-security-rule-P10_OFFICE_TO_WEB] action permit
[USG6000E-policy-security-rule-P10_OFFICE_TO_WEB] quit

# 4. 放行内网核心与防火墙之间的 OSPF 邻居报文（涉及 Local 区域！）
[USG6000E-policy-security] rule name P05_OSPF_CORE
[USG6000E-policy-security-rule-P05_OSPF_CORE] source-zone trust local
[USG6000E-policy-security-rule-P05_OSPF_CORE] destination-zone trust local
[USG6000E-policy-security-rule-P05_OSPF_CORE] service ospf
[USG6000E-policy-security-rule-P05_OSPF_CORE] action permit
[USG6000E-policy-security-rule-P05_OSPF_CORE] quit
```

## 状态会话表（Session）与长连接超时调优

USG 默认开启状态检测（`firewall session state-inspection`），TCP 会话仅允许 **SYN 首包**创建会话；对于跨墙数据库长连接（MySQL/Oracle）、ERP 客户端或 SSH 挂机会话，若业务空闲时间超过防火墙默认 TCP 老化时间（默认 `1200s`），防火墙静默清除会话表后，后续业务包因无 SYN 标志会被防火墙直接丢弃，表现为**“连接假死卡顿”**。

```text
# 针对数据库业务网段单独拉长会话老化时间（切勿盲目调大全局 TCP 超时，防会话表被耗尽！）
[USG6000E] security-policy
[USG6000E-policy-security] rule name P20_APP_TO_DB
[USG6000E-policy-security-rule-P20_APP_TO_DB] source-zone dmz
[USG6000E-policy-security-rule-P20_APP_TO_DB] destination-zone trust
[USG6000E-policy-security-rule-P20_APP_TO_DB] service protocol tcp destination-port 3306
[USG6000E-policy-security-rule-P20_APP_TO_DB] long-link enable
[USG6000E-policy-security-rule-P20_APP_TO_DB] long-link aging-time 24    # 单位：小时
[USG6000E-policy-security-rule-P20_APP_TO_DB] action permit
```

## ASPF / ALG 多通道协议穿透机制

FTP（控制端口 21 + 动态协商随机数据端口）、SIP/H.323 语音视频等多通道协议，其数据连接端口隐藏在应用层载荷里，传统五元组安全策略无法预先放行随机端口。华为 **ASPF（针对应用层的包过滤）**与 **NAT ALG** 协同工作：

1. 深度解析应用层控制报文（如 FTP `PORT` / `PASV` 命令），提取动态协商出的 IP 与端口；
2. 若经过 NAT，ALG 自动改写应用层载荷里的私网 IP/端口为公网地址；
3. 自动下发一条临时的 **ASPF Server-Map 表项**，为紧随其后的数据连接放开一次性通道，连接建立后立刻转为正式 Session 并老化 Server-Map。

```text
# 在对应方向开启 FTP / SIP 的 ASPF 与 NAT ALG（默认通常开启，排障时务必确认）
[USG6000E] firewall detect ftp
[USG6000E] firewall detect sip
[USG6000E] nat alg ftp enable
[USG6000E] nat alg sip enable
```

## 防火墙一线排障必杀命令

```text
# 1. 按源/目 IP 或端口精准查实时会话表（确认流量有没有进来、走了哪个出接口、NAT 怎么转的）
display firewall session table verbose source inside 10.10.20.15 destination inside 172.16.10.10

# 2. 查看策略命中计数与丢包原因统计（排障第一时间看这个！）
display security-policy hit-count
display firewall statistics system discard

# 3. 查看 ASPF 与 NAT Server 生成的 Server-Map 表项
display firewall server-map
```
