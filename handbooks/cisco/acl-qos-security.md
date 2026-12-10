## 思科扩展/命名 ACL 规范与精细控制

思科 IOS-XE 与 NX-OS 强烈推荐使用**命名扩展 ACL（Named Extended ACL）**替代数字 ACL（`1-99` 标准、`100-199` 扩展），支持按序列号（Sequence Number）热插拔单条规则、添加 `remark` 注释以及基于 `object-group` 批量维护。

- **标准 ACL 靠近目的端部署，扩展 ACL 靠近源端部署**（减少无用流量横穿骨干带宽）。
- **每条 ACL 末尾均存在隐式 `deny ip any any`**，生产务必在末尾显式写出 `deny ip any any log` 以便审计与排障。
- **使用 `ip access-list resequence` 重排步长**：当中间插入空间不足时可随时一键重排为步长 10，不影响业务。

```cisco
! === IOS-XE 命名扩展 ACL（允许访客仅访问互联网与 DNS/DHCP，严禁访问内网 RFC1918 私网）===
Switch(config)# object-group network OG-RFC1918
Switch(config-network-group)# 10.0.0.0 255.0.0.0
Switch(config-network-group)# 172.16.0.0 255.240.0.0
Switch(config-network-group)# 192.168.0.0 255.255.0.0
Switch(config-network-group)# exit

Switch(config)# ip access-list extended ACL-GUEST-IN
Switch(config-ext-nacl)# 10 remark Allow DHCP and corporate DNS only
Switch(config-ext-nacl)# 20 permit udp any eq bootpc any eq bootps
Switch(config-ext-nacl)# 30 permit udp 10.99.0.0 0.0.0.255 host 10.10.1.53 eq domain
Switch(config-ext-nacl)# 40 remark Block all internal private networks
Switch(config-ext-nacl)# 50 deny ip 10.99.0.0 0.0.0.255 object-group OG-RFC1918 log
Switch(config-ext-nacl)# 60 remark Permit Internet outbound
Switch(config-ext-nacl)# 70 permit ip 10.99.0.0 0.0.0.255 any
Switch(config-ext-nacl)# exit

Switch(config)# interface Vlan99
Switch(config-if)# ip access-group ACL-GUEST-IN in
Switch(config-if)# exit
```

## MQC 三段式 QoS（LLQ 语音优先、CBWFQ 与 Policing 限速）

思科全平台统一采用 **MQC（Modular QoS CLI）** 三段式架构：**`class-map`（识别业务流）→ `policy-map`（定义队列调度/限速/重标记动作）→ `service-policy`（绑定至接口入/出方向）**。

- **入向（Ingress）做分类、信任边界校验（Trust DSCP）与 Policing 限速**；
- **出向（Egress）做拥塞管理（LLQ 严格低延迟队列保障语音 `EF`，CBWFQ 保障视频 `AF41`/核心业务 `AF21`，WRED 随机早丢弃防 TCP 全局同步）与 Shaping 整形**。

```cisco
! === 1. 流分类（Class-Map）：按 DSCP 或 ACL 划分业务优先级 ===
Router(config)# class-map match-any CM-VOICE
Router(config-cmap)# match dscp ef                         ! 语音 RTP（DSCP 46），严格低延迟
Router(config)# class-map match-any CM-VIDEO-CONF
Router(config-cmap)# match dscp af41 cs4                   ! 视频会议（Teams/Zoom/Webex）
Router(config)# class-map match-any CM-BIZ-CRITICAL
Router(config-cmap)# match dscp af21 af22                  ! ERP / 数据库 / 核心办公业务
Router(config)# class-map match-any CM-GUEST-BULK
Router(config-cmap)# match access-group name ACL-GUEST-IN
Router(config-cmap)# exit

! === 2. 出向调度策略（Policy-Map）：LLQ + CBWFQ + 访客硬限速 ===
Router(config)# policy-map PM-WAN-OUT
Router(config-pmap)# class CM-VOICE
Router(config-pmap-c)# priority percent 15                 ! LLQ 严格优先队列（自带 15% 限速防饿死其他队列）
Router(config-pmap-c)# exit
Router(config-pmap)# class CM-VIDEO-CONF
Router(config-pmap-c)# bandwidth percent 25                ! CBWFQ 最小带宽保障
Router(config-pmap-c)# random-detect dscp-based            ! 启用 WRED 缓解拥塞抖动
Router(config-pmap-c)# exit
Router(config-pmap)# class CM-BIZ-CRITICAL
Router(config-pmap-c)# bandwidth percent 35
Router(config-pmap-c)# random-detect dscp-based
Router(config-pmap-c)# exit
Router(config-pmap)# class CM-GUEST-BULK
Router(config-pmap-c)# police cir 20000000 bc 625000 conform-action transmit exceed-action drop
Router(config-pmap-c)# exit
Router(config-pmap)# class class-default
Router(config-pmap-c)# fair-queue                          ! 默认流公平队列，防止单下载连接霸占全部剩余带宽
Router(config-pmap-c)# exit

! === 3. 绑定至运营商广域网出口（若实际带宽小于物理口速率，外层嵌套 Parent Shaping 策略！）===
Router(config)# policy-map PM-WAN-SHAPER-100M
Router(config-pmap)# class class-default
Router(config-pmap-c)# shape average 100000000             ! 先整形成 100Mbps，触发内层子队列精准调度
Router(config-pmap-c)# service-policy PM-WAN-OUT
Router(config-pmap-c)# exit
Router(config)# interface GigabitEthernet0/0/0
Router(config-if)# service-policy output PM-WAN-SHAPER-100M
```

> **QoS 生产头号误区**：在千兆物理口接百兆宽带时，如果直接把 `PM-WAN-OUT` 挂在 `GigabitEthernet0/0/0` 上而**不套外层 `shape average 100M`**，路由器认为千兆口永远没拥塞，**LLQ 与 CBWFQ 队列将完全不会生效**，数据包照旧在运营商侧被粗暴尾丢弃！

## 园区接入层四大二层安全防线与 CoPP 控制面保护

为彻底根治接入层私接小路由（伪造 DHCP）、ARP 中间人欺骗、私改静态 IP 冲突以及终端泛洪攻击，生产接入交换机标配 **DHCP Snooping + DAI + IP Source Guard + Port-Security** 联动体系：

```cisco
! === 1. 全局开启 DHCP Snooping（建立合法 IP-MAC-VLAN-Port 绑定表）===
Access(config)# ip dhcp snooping
Access(config)# ip dhcp snooping vlan 10,20
Access(config)# no ip dhcp snooping information option     ! 关键！接入层不加 Option 82，防直连核心 DHCP 拒发地址
Access(config)# ip dhcp snooping database bootflash:dhcpsnoop.db

! === 2. 全局开启 DAI（动态 ARP 检测，基于 Snooping 表拦截 ARP 欺骗）===
Access(config)# ip arp inspection vlan 10,20
Access(config)# ip arp inspection validate src-mac dst-mac ip

! === 3. 上联核心 Trunk 口必须设为 Trust（切忌漏配，否则全楼无法获取 IP 且网关 ARP 全断！）===
Access(config)# interface Port-channel10
Access(config-if)# ip dhcp snooping trust
Access(config-if)# ip arp inspection trust
Access(config-if)# exit

! === 4. 普通终端接入端口：限速 + Port-Security + IP Source Guard ===
Access(config)# interface range GigabitEthernet1/0/1 - 24
Access(config-if-range)# ip dhcp snooping limit rate 15    ! 防 DHCP 耗尽攻击（15 pps）
Access(config-if-range)# ip arp inspection limit rate 30   ! 防 ARP 泛洪（超限自动 err-disable）
Access(config-if-range)# ip verify source                  ! 开启 IPSG：严格校验源 IP+MAC，禁私改 IP
Access(config-if-range)# switchport port-security
Access(config-if-range)# switchport port-security maximum 2
Access(config-if-range)# switchport port-security violation restrict   ! 违规丢包告警但不直接断口
Access(config-if-range)# switchport port-security aging time 5 type inactivity
Access(config-if-range)# exit

! === 5. CoPP（Control Plane Policing）：保护核心设备主控 CPU 免受洪泛攻击 ===
Core(config)# control-plane
Core(config-cp)# service-policy input system-cpp-policy    ! Catalyst 9K 默认内置硬件分级 CPP 策略
```

> **静态 IP 服务器接入避坑**：如果启用了 DAI 或 IPSG 的 VLAN 中存在手动配静态 IP 的打印机/服务器，由于它们不发 DHCP 请求不会出现在 Snooping 表中，必须手工补录 **`ip source binding <mac> vlan <id> <ip> interface <if>`** 或关联 `arp access-list` 白名单，否则立刻断网！

## 验证与排障命令清单

```cisco
! ACL 与 MQC QoS 核验
Router# show access-lists ACL-GUEST-IN                     ! 核对各序列号命中计数 (matches)
Router# show policy-map interface GigabitEthernet0/0/0     ! 核对每个队列的 Offered/Drop rate 与 WRED 统计

! 二层安全与 CoPP 核验
Access# show ip dhcp snooping binding                      ! 查看动态学习到的终端 IP-MAC-端口绑定表
Access# show ip arp inspection statistics vlan 10          ! 核对 Forwarded vs Dropped（拦截欺骗包数量）
Access# show ip verify source                              ! 查看 IPSG 硬件滤表下发状态
Access# show port-security interface GigabitEthernet1/0/1  ! 查违例计数与当前学习 MAC
Core# show policy-map control-plane                        ! 排查是否有合法协议或攻击包触发 CoPP 丢弃
```
