## 源 NAT 三种模式深度对比与配置实战

企业内网私网地址访问公网时，华为 USG 防火墙通过 `nat-policy` 执行源地址转换。生产中需根据公网 IP 数量与并发连接数合理选型：

| 源 NAT 模式 | 端口复用（PAT） | 公网地址来源 | 典型适用场景与注意事项 |
| :--- | :--- | :--- | :--- |
| **Easy-IP** | 是 | 直接借用**出接口当前公网 IP** | 拨号 PPPoE / 动态公网 IP / 仅 1 个公网出口地址的小型分支 |
| **NAPT（地址池）** | 是 | 独立配置的 `nat address-group` 公网池 | **中大型企业主力方案**，多公网 IP 轮询转换，避免单公网 IP 65535 端口耗尽 |
| **No-PAT（一对一）** | 否 | 独立 `nat address-group`（选 `no-pat`） | 特殊应用要求源端口不可变或需要固定公网 IP 独占映射（公网地址消耗大） |

```text
# 1. 定义公网 NAT 地址池（生产建议开启 route enable 自动生成黑洞路由防环！）
[USG6000E] nat address-group AG_ISP1
[USG6000E-address-group-AG_ISP1] mode pat
[USG6000E-address-group-AG_ISP1] section 0 202.96.10.10 202.96.10.15
[USG6000E-address-group-AG_ISP1] route enable                  # 自动下发 Null0 黑洞路由防环路！
[USG6000E-address-group-AG_ISP1] quit

# 2. 配置源 NAT 策略（切记：同时必须存在对应的 Security-Policy 放行 Trust -> Untrust！）
[USG6000E] nat-policy
[USG6000E-policy-nat] rule name SNAT_OFFICE_OUT
[USG6000E-policy-nat-rule-SNAT_OFFICE_OUT] source-zone trust
[USG6000E-policy-nat-rule-SNAT_OFFICE_OUT] destination-zone untrust
[USG6000E-policy-nat-rule-SNAT_OFFICE_OUT] source-address 10.10.0.0 16
[USG6000E-policy-nat-rule-SNAT_OFFICE_OUT] action source-nat address-group AG_ISP1
# 若为单公网动态口，将上行替换为：action source-nat easy-ip
[USG6000E-policy-nat-rule-SNAT_OFFICE_OUT] quit
```

## NAT Server 公网发布与“黑洞路由防环”核心机制

通过 `nat server` 将 DMZ 内网服务器（如 `172.16.10.10:443`）映射到公网地址（如 `202.96.10.20:443`）时，**必须警惕两种经典生产故障**：

1. **公网地址段非接口直连导致路由环路**：运营商常分配一个独立的 `/29` 公网业务段路由指到我方防火墙公网口，而防火墙出接口默认路由又指回运营商网关。当公网扫描器访问该段中某个**未使用的公网 IP 或未开放的端口**时，防火墙查不到 Server-Map 就会按默认路由把包原路踢回运营商，运营商再踢回来，直到 TTL 耗尽瞬间打满带宽！
   - **根治解法**：配置 `nat server` 时务必追加 `no-reverse`（按需）并显式配置指向 `NULL 0` 的**黑洞路由**（或开启地址池 `route enable`）。
2. **内网用户通过公网域名/IP 访问 DMZ 服务器失败（域内回流/双向 NAT）**：内网 PC（`10.10.20.5`）访问公网映射 IP（`202.96.10.20`）时，防火墙做完目的 NAT 把包送给同域或 DMZ 服务器 `172.16.10.10`，若服务器看到源 IP 是内网 `10.10.20.5`，回包会直接走内网交换机绕过防火墙返回给 PC，PC 收到非公网 IP 的回包直接丢弃！
   - **根治解法**：要么内网做 **DNS 视图分流（Split-DNS）**直接解析内网 IP（推荐），要么在防火墙配置**域内双向源 NAT（Hairpin NAT）**将源地址转换为防火墙接口 IP，强迫回包经由防火墙。

```text
# 公网发布 HTTPS 服务（端口级精准映射，禁止无脑映射整个 protocol ip！）
[USG6000E] nat server WEB_HTTPS_443 zone untrust protocol tcp global 202.96.10.20 443 inside 172.16.10.10 443 no-reverse

# 配置黑洞路由彻底根治公网业务段扫描环路
[USG6000E] ip route-static 202.96.10.20 32 NULL 0

# 安全策略放行 Untrust -> DMZ（注意：USG 策略中的目的地址写映射后的【内网私网真实 IP】！）
[USG6000E] security-policy
[USG6000E-policy-security] rule name P30_IN_TO_WEB
[USG6000E-policy-security-rule-P30_IN_TO_WEB] source-zone untrust
[USG6000E-policy-security-rule-P30_IN_TO_WEB] destination-zone dmz
[USG6000E-policy-security-rule-P30_IN_TO_WEB] destination-address 172.16.10.10 32
[USG6000E-policy-security-rule-P30_IN_TO_WEB] service https
[USG6000E-policy-security-rule-P30_IN_TO_WEB] action permit
```

> **USG 策略书写铁律**：因为报文处理顺序是**先执行 NAT Server 转换目的 IP，再匹配安全策略**，所以发布服务的 `security-policy` 中 `destination-address` 必须填写**内网真实私网 IP（`172.16.10.10`）**，填写公网 IP 会导致策略永远无法命中！

## 基于 Tunnel 口与 IKEv2 的路由模式 IPsec VPN 实战

相比传统的策略模式（ACL 感兴趣流绑定物理口，难以跑动态路由、维护成本高），生产环境**强烈推荐采用基于 Tunnel 虚拟隧道接口（Route-Based IPsec）+ IKEv2** 架构：可以直接在 Tunnel 口上跑静态路由、OSPF 或 BGP，轻松实现双线主备与 ECMP 负载分担。

```text
# 1. IKE 安全提议（第一阶段：推荐 AES-256 + SHA2-256 + DH Group 14）
[USG-HQ] ike proposal 10
[USG-HQ-ike-proposal-10] encryption-algorithm aes-256
[USG-HQ-ike-proposal-10] integrity-algorithm hmac-sha2-256
[USG-HQ-ike-proposal-10] dh group14
[USG-HQ-ike-proposal-10] prf hmac-sha2-256
[USG-HQ-ike-proposal-10] quit

# 2. IKE Peer 对等体配置（采用 IKEv2 并开启 DPD 死亡对等体检测）
[USG-HQ] ike peer PEER_BRANCH1
[USG-HQ-ike-peer-PEER_BRANCH1] undo version 1
[USG-HQ-ike-peer-PEER_BRANCH1] ike-proposal 10
[USG-HQ-ike-peer-PEER_BRANCH1] pre-shared-key HwIpsec@2026#Key!
[USG-HQ-ike-peer-PEER_BRANCH1] remote-address 119.145.20.2
[USG-HQ-ike-peer-PEER_BRANCH1] dpd type periodic idle-time 30 retransmit-interval 5 retry-limit 3
[USG-HQ-ike-peer-PEER_BRANCH1] quit

# 3. IPsec 安全提议与模板（第二阶段：ESP 加密认证）
[USG-HQ] ipsec proposal PROP_ESP
[USG-HQ-ipsec-proposal-PROP_ESP] transform esp
[USG-HQ-ipsec-proposal-PROP_ESP] esp encryption-algorithm aes-256
[USG-HQ-ipsec-proposal-PROP_ESP] esp authentication-algorithm sha2-256
[USG-HQ-ipsec-proposal-PROP_ESP] quit

[USG-HQ] ipsec profile PROF_BRANCH1
[USG-HQ-ipsec-profile-PROF_BRANCH1] ike-peer PEER_BRANCH1
[USG-HQ-ipsec-profile-PROF_BRANCH1] proposal PROP_ESP
[USG-HQ-ipsec-profile-PROF_BRANCH1] pfs dh-group14
[USG-HQ-ipsec-profile-PROF_BRANCH1] quit

# 4. 创建 IPsec Tunnel 口，调优 TCP MSS 防大包分片卡顿，并加入安全区域
[USG-HQ] interface Tunnel 1
[USG-HQ-Tunnel1] ip address 169.254.1.1 255.255.255.252
[USG-HQ-Tunnel1] tunnel-protocol ipsec
[USG-HQ-Tunnel1] source 202.96.10.2
[USG-HQ-Tunnel1] destination 119.145.20.2
[USG-HQ-Tunnel1] ipsec profile PROF_BRANCH1
[USG-HQ-Tunnel1] tcp adjust-mss 1360                           # 必配！防止 IPsec 封装后超 MTU 1500 导致网页/数据库打不开
[USG-HQ-Tunnel1] quit

[USG-HQ] firewall zone dmz
[USG-HQ-zone-dmz] add interface Tunnel 1
[USG-HQ-zone-dmz] quit
[USG-HQ] ip route-static 10.20.0.0 16 Tunnel 1
```

> **IPsec 建连放行要点**：务必在 `Untrust ↔ Local` 域间安全策略中放行 **UDP 500（IKE）**、**UDP 4500（NAT-T 穿透）**与 **ESP（IP 协议号 50）**；同时若内网存在默认源 NAT 规则，在策略模式中还必须对站点互访流量配 `action no-nat` 豁免源转换（Tunnel 路由模式下源 NAT 若按出接口区分则天然规避）。

## 移动办公 SSL VPN 架构要点

面向员工居家/出差接入，USG6000E 内置 **SSL VPN（基于 TLS 加密，默认 TCP 443 或自定义高位端口如 8443）**，支持 **网络扩展（Network Extension，虚拟网卡全三层接入，最常用）**、Web 代理与端口转发三种模式：
- **关键加固**：强制启用 **TLS 1.2/1.3** 禁用弱加密套件，绑定企业 **AD/LDAP + 短信/OTP 双因素认证（MFA）**，采用**分流隧道（Split Tunneling）**仅将内网网段路由下发至客户端，避免全员外网视频流量挤爆总部出口带宽，并将 `SSL VPN 虚拟接口（Virtual-if）` 纳入独立安全区域实施精细 ACL 管控。

## 验证与排错命令

```text
# NAT 映射与命中检查
display nat-policy hit-count
display firewall server-map type nat

# IPsec 一二阶段 SA 协商与加解密包计数（判断隧道是否真正通流量）
display ike sa verbose
display ipsec sa brief
display ipsec statistics esp                                   # 观察 In/Out 加密包数是否同步增长
```
