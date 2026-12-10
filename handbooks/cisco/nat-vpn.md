## ASA 8.3+ Auto NAT 与 Twice NAT 优先级剖析

思科 ASA 8.3 及后续版本（含 FTD Lina 引擎）采用基于对象的 NAT 架构，所有 NAT 规则严格按照 **三大优先级分段（Section 1 → Section 2 → Section 3）** 顺序匹配，一旦命中即停止：

| 匹配顺序 | NAT 类型 | 配置位置 | 典型用途 |
| :---: | :--- | :--- | :--- |
| **Section 1** | **Manual NAT (Twice NAT)** | 全局模式 `nat (src,dst) source ... destination ...` | **最优先**：同时转换源和目的、**IPsec VPN Identity NAT 豁免**、策略性分流 NAT |
| **Section 2** | **Auto NAT (Object NAT)** | `object network` 对象视图内部 | 常规内网上网 PAT（Dynamic PAT）、单台 DMZ 服务器 Static 1:1 映射 |
| **Section 3** | **Manual NAT `after-auto`** | 全局模式加 `after-auto` 关键字 | 兜底默认上网 PAT 规则，避免抢占上方精确 Static 映射 |

### ASA 生产三大高频 NAT 实战（上网 PAT、VPN 豁免与 Hairpin 回流）

```cisco
! === 1. Section 1（最优先）：IPsec VPN 流量 Identity NAT（免 NAT 豁免，防被上网 PAT 误转换！）===
ASA(config)# object network OBJ-LOCAL-LAN
ASA(config-network-object)# subnet 10.10.0.0 255.255.0.0
ASA(config)# object network OBJ-REMOTE-BRANCH
ASA(config-network-object)# subnet 10.20.0.0 255.255.0.0
ASA(config)# nat (inside,outside) 1 source static OBJ-LOCAL-LAN OBJ-LOCAL-LAN destination static OBJ-REMOTE-BRANCH OBJ-REMOTE-BRANCH no-proxy-arp route-lookup

! === 2. Section 2（Auto NAT）：DMZ 服务器公网发布 + 内网上网 Dynamic PAT ===
ASA(config)# object network OBJ-DMZ-WEB1
ASA(config-network-object)# host 172.16.10.10
ASA(config-network-object)# nat (dmz,outside) static 203.0.113.12 service tcp 443 443

ASA(config)# object network OBJ-CORP-OUTBOUND
ASA(config-network-object)# subnet 10.10.0.0 255.255.0.0
ASA(config-network-object)# nat (inside,outside) dynamic interface

! === 3. NAT Hairpin（内网用户通过公网 IP 访问同接口内网服务器回流，必开 intra-interface！）===
ASA(config)# same-security-traffic permit intra-interface
ASA(config)# object network OBJ-PUB-WEB1
ASA(config-network-object)# host 203.0.113.12
ASA(config)# nat (inside,inside) source dynamic OBJ-LOCAL-LAN interface destination static OBJ-PUB-WEB1 OBJ-DMZ-WEB1
```

> **ASA NAT 致命暗坑**：Identity NAT（VPN 豁免）务必加上 **`no-proxy-arp route-lookup`**！否则 ASA 会针对 `OBJ-LOCAL-LAN` 在 `outside` 接口开启 Proxy ARP 劫持无关流量，甚至忽略路由表强行把包往 `outside` 扔。

## IOS-XE Route-Based IPsec VPN（IKEv2 + VTI）实战

现代站点到站点 VPN 强烈推荐淘汰老旧的 Crypto Map（ACL 驱动、无法跑动态路由），改用 **IKEv2 + 静态虚拟隧道口（sVTI / `tunnel mode ipsec ipv4`）**：配置干净、可直接起 OSPF/BGP + BFD，且与云厂商（AWS/阿里云/Azure）VPN 网关完美兼容：

```cisco
! === 1. IKEv2 阶段一：加密提案、策略、Keyring 与 Profile ===
Router(config)# crypto ikev2 proposal IKEV2-PROP
Router(config-ikev2-proposal)# encryption aes-gcm-256       ! AEAD 算法兼具加密与完整性校验，性能更优
Router(config-ikev2-proposal)# prf sha256
Router(config-ikev2-proposal)# group 19                    ! ECP-256 椭圆曲线 DH 组（远强于老旧 Group 2/5）
Router(config-ikev2-proposal)# exit

Router(config)# crypto ikev2 policy IKEV2-POL
Router(config-ikev2-policy)# proposal IKEV2-PROP
Router(config-ikev2-policy)# exit

Router(config)# crypto ikev2 keyring KR-BRANCH
Router(config-ikev2-keyring)# peer BRANCH-1
Router(config-ikev2-keyring-peer)# address 198.51.100.2
Router(config-ikev2-keyring-peer)# pre-shared-key StrongIkeV2Key#2026!
Router(config-ikev2-keyring-peer)# exit

Router(config)# crypto ikev2 profile IKEV2-PROF
Router(config-ikev2-profile)# match identity remote address 198.51.100.2 255.255.255.255
Router(config-ikev2-profile)# authentication remote pre-share
Router(config-ikev2-profile)# authentication local pre-share
Router(config-ikev2-profile)# keyring local KR-BRANCH
Router(config-ikev2-profile)# dpd 10 3 on-demand           ! 10s 探测 3 次，快速感知对端掉线
Router(config-ikev2-profile)# exit

! === 2. IPsec 阶段二：Transform-Set 与 IPsec Profile ===
Router(config)# crypto ipsec transform-set TS-GCM esp-gcm 256
Router(config-crypto-trans)# mode tunnel
Router(config-crypto-trans)# exit

Router(config)# crypto ipsec profile IPSEC-PROF
Router(config-ipsec-profile)# set transform-set TS-GCM
Router(config-ipsec-profile)# set ikev2-profile IKEV2-PROF
Router(config-ipsec-profile)# set pfs group19
Router(config-ipsec-profile)# exit

! === 3. 创建 VTI 隧道接口（切记调整 MTU 与 TCP MSS 防大包黑洞！）===
Router(config)# interface Tunnel100
Router(config-if)# ip address 169.254.100.1 255.255.255.252
Router(config-if)# ip mtu 1400
Router(config-if)# ip tcp adjust-mss 1360                  ! 黄金参数：防加密封装后超 1500 分片导致网页/SSH 卡死
Router(config-if)# tunnel source GigabitEthernet0/0/0
Router(config-if)# tunnel destination 198.51.100.2
Router(config-if)# tunnel mode ipsec ipv4
Router(config-if)# tunnel protection ipsec profile IPSEC-PROF
Router(config-if)# ip ospf 1 area 0                        ! 可直接运行 OSPF/BGP 动态路由
Router(config-if)# exit
```

## DMVPN Phase 3（mGRE + NHRP）与 AnyConnect SSL VPN 架构

### 1. DMVPN Phase 3 多分支动态直连核心要点

当企业拥有数十乃至上百个分支（且分支宽带多为动态公网 IP）时，使用 **DMVPN Phase 3**（Hub 仅需 1 个 `mGRE` 隧道口 + `ip nhrp redirect`，Spoke 配置 `ip nhrp shortcut`）：控制面仅在 Hub 汇聚并下发汇总路由，一旦 Spoke-A 需要访问 Spoke-B，Hub 返回 NHRP Redirect，两分支自动触发 **Spoke-to-Spoke 动建直连 IPsec 隧道**，彻底释放总部带宽瓶颈：

```cisco
! Hub mGRE 核心差异配置（基于上方 IPSEC-PROF）
Hub(config)# interface Tunnel0
Hub(config-if)# ip address 172.31.0.1 255.255.255.0
Hub(config-if)# ip mtu 1400
Hub(config-if)# ip tcp adjust-mss 1360
Hub(config-if)# ip nhrp network-id 100
Hub(config-if)# ip nhrp authentication NhrpKey#1
Hub(config-if)# ip nhrp map multicast dynamic
Hub(config-if)# ip nhrp redirect                           ! Phase 3 关键：引导分支间直接建隧道
Hub(config-if)# tunnel source GigabitEthernet0/0/0
Hub(config-if)# tunnel mode gre multipoint
Hub(config-if)# tunnel key 1000
Hub(config-if)# tunnel protection ipsec profile IPSEC-PROF
```

### 2. ASA AnyConnect / Cisco Secure Client SSL VPN 核心骨架

远程办公采用 **AnyConnect（现更名为 Cisco Secure Client）**，支持 TLS 1.3 + DTLS（UDP 443，消除 TCP-over-TCP 拥塞抖动）与 Split-Tunnel（仅企业内网走隧道，公网视频本地直出）：

```cisco
ASA(config)# ip local pool VPN-POOL 10.250.10.1-10.250.10.254 mask 255.255.255.0
ASA(config)# access-list ACL-SPLIT-TUNNEL standard permit 10.10.0.0 255.255.0.0
ASA(config)# group-policy GP-CORP-VPN internal
ASA(config)# group-policy GP-CORP-VPN attributes
ASA(config-group-policy)# vpn-tunnel-protocol ssl-client
ASA(config-group-policy)# split-tunnel-policy tunnelspecified
ASA(config-group-policy)# split-tunnel-network-list value ACL-SPLIT-TUNNEL
ASA(config-group-policy)# dns-server value 10.10.1.53
ASA(config-group-policy)# exit
ASA(config)# tunnel-group TG-CORP-VPN type remote-access
ASA(config)# tunnel-group TG-CORP-VPN general-attributes
ASA(config-tunnel-general)# address-pool VPN-POOL
ASA(config-tunnel-general)# default-group-policy GP-CORP-VPN
ASA(config)# webvpn
ASA(config-webvpn)# enable outside
ASA(config-webvpn)# anyconnect enable
```

## 验证与排障命令清单

```cisco
! ASA NAT 与 AnyConnect 核验
ASA# show nat detail                                       ! 核对 Section 1/2/3 顺序与 translate_hits / untranslate_hits
ASA# show vpn-sessiondb anyconnect                         ! 查看在线 SSL VPN 用户、分配 IP 与 DTLS 加密协议

! IOS-XE IKEv2 / IPsec / DMVPN 核验
Router# show crypto ikev2 sa detailed                      ! 确认状态 READY、算法与 DPD 计数
Router# show crypto ipsec sa interface Tunnel100           ! 重点核对 pkts encaps 与 pkts decaps 是否双向递增
Router# show dmvpn detail                                  ! 查看所有 Spoke 注册状态与 NHRP 动态直连隧道
Router# show ip nhrp shortcut                              ! 核对 Phase 3 分支直连快捷路由是否生效
```
