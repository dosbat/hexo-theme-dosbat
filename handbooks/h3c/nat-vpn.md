## NAT Outbound、NAT Server 与 NAT Hairpin 回流

华三路由器与 SecPath 防火墙在出口网关场景下承担源地址转换（SNAT）、目的服务发布（DNAT）及内网通过公网 IP 互访回流（Hairpin）三大核心任务：

| NAT 类型 | Comware 典型命令 | 适用场景 | 关键注意事项 |
| :--- | :--- | :--- | :--- |
| **Easy IP（SNAT）** | `nat outbound 3000` | 仅 1 个拨号或固定公网 IP 出口 | 直接复用出接口公网 IP，端口上限约 6 万并发 |
| **地址池 PAT（SNAT）** | `nat outbound 3000 address-group 1` | 中大型企业多公网 IP 出口 | 搭配 `address-group` 扩展端口容量，避免 PAT 端口耗尽 |
| **NAT Server（DNAT）** | `nat server protocol tcp global ... inside ...` | 将内网 Web/邮件/API 服务发布至公网 | **安全策略目的 IP 写内网实 IP**；避免暴露 22/3389 管理口 |
| **NAT Hairpin（回流）** | `nat hairpin enable`（内网口） | 内网用户直接访问公网域名/公网 IP 映射的 DMZ 服务 | 解决内网直连回包导致的**三角非对称路由丢包** |

```text
# 1. 定义公网地址池与允许上网的内网 ACL（排除内网互访与 VPN 隧道流量！）
system-view
nat address-group 1
 address 202.100.1.10 202.100.1.15
quit
acl advanced 3000
 rule 5 deny ip source 10.0.0.0 0.255.255.255 destination 10.0.0.0 0.255.255.255
 rule 10 permit ip source 10.0.0.0 0.255.255.255
quit

# 2. 在外网口（Untrust）配置 SNAT 与 DNAT 发布
interface GigabitEthernet1/0/3
 ip address 202.100.1.2 255.255.255.248
 nat outbound 3000 address-group 1
 nat server protocol tcp global 202.100.1.10 443 inside 10.20.10.11 443
quit

# 3. 开启内网口 NAT Hairpin 回流（内网用户通过 202.100.1.10:443 访问同网段/DMZ 服务器）
interface GigabitEthernet1/0/1
 nat hairpin enable
quit
```

> **踩坑预警**：内网有 IPSec VPN 互访时，若 `nat outbound` 匹配了广义的 `permit ip` 而未在前面加 `deny` 排除对端分支私网网段，内网流量在进入加密前就会先被 SNAT 成公网 IP，直接导致 VPN 无法匹配感兴趣流而彻底不通！

## IKEv2 + IPsec VPN（推荐 Tunnel 路由模式）

相比老旧的策略模式（Policy-based ACL 加密，难以运行动态路由协议且扩展繁琐），生产总部-分支互联强烈建议采用 **IKEv2 + IPsec Tunnel 路由模式**：为每个分支建立独立逻辑隧道口，直接跑静态路由或 OSPF/BGP + BFD 切换。

```text
# 1. 配置 IKEv2 提议、策略、密钥链与 Profile（强制 AES-256 + SHA256 + DH Group14）
ikev2 proposal PROP_AES256
 encryption aes-cbc-256
 integrity sha256
 prf sha256
 dh group14
quit
ikev2 policy POL_BRANCH
 proposal PROP_AES256
quit
ikev2 keychain KC_BRANCH
 peer BRANCH_SH
  address 203.0.113.2 255.255.255.255
  pre-shared-key plaintext H3cIpsec#Strong2026!
 quit
quit
ikev2 profile PROF_BRANCH
 authentication-method local pre-share
 authentication-method remote pre-share
 keychain KC_BRANCH
 identity local address 202.100.1.2
 match remote identity address 203.0.113.2 255.255.255.255
 dpd interval 10 retry 3 on-demand
quit

# 2. 配置 IPsec 安全提议与 Profile（开启 PFS 增强前向保密）
ipsec transform-set TS_ESP_256
 encapsulation-mode tunnel
 esp encryption-algorithm aes-cbc-256
 esp authentication-algorithm sha256
 pfs dh-group14
quit
ipsec profile IPSEC_PROF_SH
 transform-set TS_ESP_256
 ikev2-profile PROF_BRANCH
quit

# 3. 创建 IPsec 逻辑隧道接口并调优 TCP MSS（避免封装超 MTU 导致网页打不开！）
interface Tunnel 1 mode ipsec ipv4
 ip address 172.16.255.1 255.255.255.252
 source 202.100.1.2
 destination 203.0.113.2
 ipsec apply profile IPSEC_PROF_SH
 tcp mss 1350
quit

# 4. 将 Tunnel 接口加入安全域并指向分支网段路由
security-zone name Untrust
 import interface Tunnel 1
quit
ip route-static 10.50.0.0 255.255.0.0 Tunnel 1 172.16.255.2
```

> **MTU / TCP MSS 必调项**：IPsec ESP 封装会增加 56~76 字节头部开销。若未在 `Tunnel` 接口配置 `tcp mss 1350`，会出现极具迷惑性的现象：**小包 Ping 完全正常，但访问 HTTPS 网页、SSH 大屏输出或 ERP 系统卡死超时**！

## ADVPN 动态多点隧道与 SSL VPN 远程接入

### ADVPN（华三版 DMVPN）星型/网状多分支组网

当分支机构超过 20 个且存在动态公网 IP（PPPoE/4G/5G）时，逐一维护点对点 IPsec 运维成本极高。华三 **ADVPN** 由总部充当 VAM Server（类似 NHRP），所有分支向总部动态注册公网映射，分支之间互访时按需动态拉起 **Spoke-to-Spoke 直连隧道**，免除总部带宽瓶颈：

```text
# 总部 VAM Server 关键片段（配合 Tunnel mode advpn udp 与 IPsec Profile 使用）
vam server enable
vam server vpn CORP_ADVPN
 pre-shared-key simple AdvpnKey@2026
 authentication-method chap
 server enable
quit
interface Tunnel 10 mode advpn udp
 ip address 172.31.0.1 255.255.255.0
 source GigabitEthernet1/0/3
 vam client ADVPN_HUB
 tcp mss 1340
quit
```

### SSL VPN 移动办公安全接入

面向居家办公与出差员工，SecPath 内置 **SSL VPN** 支持通过 iNode 客户端建立加密 IP 隧道（`ip-tunnel`）或无客户端 Web 代理，天然穿透企业防火墙 443 端口：

```text
# SSL VPN 核心组件串联：Gateway（监听公网 443）→ Context（认证/地址池/路由下发）→ AC 接口
sslvpn gateway GW_CORP
 ip address 202.100.1.2 port 443
 ssl server-policy SSL_TLS12_POL
 service enable
quit
sslvpn ip address-pool SSL_POOL 10.254.0.10 10.254.0.250
sslvpn context CTX_CORP
 gateway GW_CORP
 ip-tunnel interface SSLVPN-AC 1
 ip-tunnel address-pool SSL_POOL mask 255.255.255.0
 ip-route-list RT_CORP
  include 10.10.0.0 255.255.0.0
 quit
 policy-group PG_STAFF
  ip-tunnel access-route ip-route-list RT_CORP
 quit
 service enable
quit
```

## NAT 与 VPN 诊断验证命令

```text
display nat session verbose                  # 查看当前 NAT 映射表项及转换前后 IP/端口
display nat statistics                       # 监控地址池端口利用率与端口分配失败丢包数
display ikev2 sa                             # 检查 IKEv2 第一阶段协商状态（应为 EST）
display ipsec sa                             # 核对 ESP SPI、加密算法及加解密报文计数（pkts encaps/decaps）
display vam server client verbose            # 查看 ADVPN 在线分支节点公私网映射注册表
display sslvpn session                       # 查看当前在线 SSL VPN 移动用户与分配的虚拟 IP
```
