## ASA 与 FTD 报文处理流水线与安全级别模型

![思科 ASA/FTD 报文处理流水线与 packet-tracer 排障](/manual-assets/diagrams/cisco-asa-packet-flow.svg)

思科企业安全边界主力分为传统 **ASA（Adaptive Security Appliance）** 与下一代防火墙 **FTD（Firepower Threat Defense，底层由 ASA `Lina` 引擎处理状态会话/NAT/VPN，串联 `Snort` 引擎做 IPS/应用识别/URL/恶意软件检测）**。理解 ASA/Lina 数据包检查顺序，是精准排障与读懂 `packet-tracer` 输出的核心：

1. **查现有会话表（Connection Table）**：若为已建连流的**后续报文**，直接跳过 ACL 与路由查表，执行快速转发（Fast Path）与 TCP 序列号校验。
2. **首包入向安全检查（Ingress ACL）**：未命中会话表的首包，先检查入接口绑定的 ACL；若未绑定 ACL，则依据 **Security-Level 默认规则**放行“高→低”、拒绝“低→高”。
3. **目的地址转换与路由查找（UN-NAT / Route Lookup）**：先根据 NAT 规则将目的映射 IP 还原为真实私网 IP（**关键：ASA 8.3+ 版本的 ACL 永远匹配真实私网 IP，而非公网映射 IP！**），再查路由表确定出接口。
4. **源 NAT 与 MPF 应用层检测（Inspection）**：执行源地址转换并命中 MPF `policy-map` 对 FTP/SIP/ICMP 等协议做状态跟踪与多通道预开洞。
5. **写入会话表（Conn Table）并转发**：FTD 模式下在最终出接口前将明文流送入 **Snort** 引擎进行深度威胁检测，通过后放行。

### ASA Security-Level（安全级别 0~100）黄金规则

| 接口名（`nameif`） | 典型 `security-level` | 默认访问规则（未显式配 ACL 时） |
| :--- | :---: | :--- |
| `inside` | `100` | 可主动访问 `dmz`（50）和 `outside`（0），回包由状态会话表自动放行 |
| `dmz` | `50` | 可主动访问 `outside`（0），**默认禁止**访问 `inside`（100） |
| `outside` | `0` | **默认禁止**访问任何更高级别接口（必须配入向 ACL 精确放行发布端口） |
| **同级别接口**（如两个 50） | 相同 | **默认互相禁止**，除非显式配置 `same-security-traffic permit inter-interface` |

> **两大高频误解**：
> 1. **一旦给 `inside` 接口绑定了入向 `access-group`，Security-Level 的“高→低默认放行”即立刻失效**，改由该 ACL 末尾隐式 `deny ip any any` 接管！
> 2. **ASA 默认不检测 ICMP 回包**：从 `inside` 直接 Ping `outside` 时，如果没有在 `global_policy` 中开启 `inspect icmp`，回来的 ICMP Echo-Reply 会因为无状态会话而被 `outside` 直接丢弃！

## Object-Group 精细化 ACL 与 MPF 应用层检测

生产 ASA 必须全部使用 **Object / Object-Group** 编排对象与 ACL，并借助 **MPF（Modular Policy Framework：`class-map` → `policy-map` → `service-policy`）** 启用 ICMP/DNS/FTP 协议检测、连接数限制（防 SYN 泛洪）以及 TCP 归一化（TCP Normalization）：

```cisco
! === 1. 接口命名、安全级别与同级互访控制 ===
ASA(config)# interface GigabitEthernet0/0
ASA(config-if)# nameif outside
ASA(config-if)# security-level 0
ASA(config-if)# ip address 203.0.113.10 255.255.255.248 standby 203.0.113.11
ASA(config-if)# no shutdown
ASA(config)# interface GigabitEthernet0/1
ASA(config-if)# nameif inside
ASA(config-if)# security-level 100
ASA(config-if)# ip address 10.10.254.1 255.255.255.252 standby 10.10.254.2
ASA(config-if)# no shutdown
ASA(config)# interface GigabitEthernet0/2
ASA(config-if)# nameif dmz
ASA(config-if)# security-level 50
ASA(config-if)# ip address 172.16.10.1 255.255.255.0 standby 172.16.10.2
ASA(config-if)# no shutdown

! === 2. 定义地址/服务对象组与最小权限 ACL（注意：写内网真实 IP 172.16.10.10！）===
ASA(config)# object network OBJ-DMZ-WEB1
ASA(config-network-object)# host 172.16.10.10
ASA(config)# object-group service OG-WEB-HTTPS tcp
ASA(config-service-object-group)# port-object eq 80
ASA(config-service-object-group)# port-object eq 443
ASA(config-service-object-group)# exit

ASA(config)# access-list ACL-OUTSIDE-IN extended permit tcp any object OBJ-DMZ-WEB1 object-group OG-WEB-HTTPS log
ASA(config)# access-list ACL-OUTSIDE-IN extended deny ip any any log
ASA(config)# access-group ACL-OUTSIDE-IN in interface outside

! === 3. MPF 模块化策略框架：开启 ICMP 状态检测 + 单服务器并发/半开连接保护 ===
ASA(config)# class-map CM-DMZ-WEB-LIMIT
ASA(config-cmap)# match access-list ACL-OUTSIDE-IN
ASA(config-cmap)# exit
ASA(config)# policy-map global_policy
ASA(config-pmap)# class inspection_default
ASA(config-pmap-c)# inspect icmp                           ! 关键：使内网能正常 Ping 通外部
ASA(config-pmap-c)# inspect icmp error                     ! 允许 traceroute 返回 TTL 超时报文
ASA(config-pmap-c)# inspect dns preset_dns_map
ASA(config-pmap-c)# inspect ftp                            ! 动态跟踪主动/被动 FTP 数据通道
ASA(config-pmap-c)# exit
ASA(config-pmap)# class CM-DMZ-WEB-LIMIT
ASA(config-pmap-c)# set connection conn-max 20000 embryonic-conn-max 2000   ! 防 SYN Flood 耗尽会话
ASA(config-pmap-c)# exit
ASA(config)# service-policy global_policy global
```

## ASA Active/Standby Failover 双机热备部署

生产防火墙必须成对部署 **Active/Standby Failover**（硬件型号、内存、License 与软件小版本需严格匹配），用独立万兆口跑 **LAN Failover（心跳与配置同步）** 与 **Stateful Link（会话状态表实时同步，切换不中断 TCP 业务）**：

```cisco
! === 主防火墙 ASA-Primary（Active）===
ASA-Pri(config)# failover
ASA-Pri(config)# failover lan unit primary
ASA-Pri(config)# failover lan interface FAILOVER-LAN GigabitEthernet0/6
ASA-Pri(config)# failover interface ip FAILOVER-LAN 169.254.1.1 255.255.255.252 standby 169.254.1.2
ASA-Pri(config)# failover link STATEFUL-SYNC GigabitEthernet0/7             ! 独立状态同步口
ASA-Pri(config)# failover interface ip STATEFUL-SYNC 169.254.2.1 255.255.255.252 standby 169.254.2.2
ASA-Pri(config)# failover key FailoverSecret#2026
ASA-Pri(config)# monitor-interface outside                 ! 监控核心业务口，故障自动切备
ASA-Pri(config)# monitor-interface inside
ASA-Pri(config)# monitor-interface dmz
! 注：备防火墙只需配好 failover lan unit secondary、心跳口 IP 与 key，开启 failover 后自动全量同步配置！
```

## 神级排障武器：`packet-tracer`、`show conn` 与 `capture`

思科 ASA/FTD 最受工程师喜爱的排障工具是 **`packet-tracer`**——无需真实发包，直接模拟一个五元组数据包穿越完整流水线（Phase 1 到最终 Action），精确标明在哪一步被哪条 ACL、NAT 或路由拦截：

```cisco
! 1. 模拟公网访问 DMZ 映射公网 IP 的 HTTPS 请求（FTD 下同样可用，进 system support diagnostic-cli）
ASA# packet-tracer input outside tcp 1.1.1.1 54321 203.0.113.12 443 detailed

! 2. 排查当前活跃状态会话与 NAT 转换表（定位长连接假死、单通与会话耗尽）
ASA# show conn address 172.16.10.10 detail                 ! 重点看 Flags: UIO（正常双向）vs SaA（仅单向 SYN）
ASA# show conn count                                       ! 核对当前并发会话数与历史峰值
ASA# show xlate local 172.16.10.10                         ! 核对实时 NAT 映射表项

! 3. 核对 Failover 双机热备健康状态与硬件抓包
ASA# show failover state                                   ! 确认 This host: Primary - Active / Other: Standby Ready
ASA# capture CAP-WEB interface outside match tcp host 1.1.1.1 host 203.0.113.12 eq 443
ASA# show capture CAP-WEB                                  ! 实时查看接口抓包（排查完务必 no capture CAP-WEB）
ASA# show asp drop                                         ! 必查！核对底层丢包原因（acl-drop/rpf-violated/no-route）
```
