## RGOS NAT 类型选型与多运营商出口映射实战

在锐捷 RSR 系列出口路由器及 RG-WALL 防火墙上，NAT 负责将企业私有地址（RFC 1918）转换为合法公网地址，并把内部 DMZ 服务发布至互联网。主流 NAT 模式适用场景对比如下：

| NAT 类型 | 端口复用（PAT） | 典型应用场景 | 核心配置要点 |
| :--- | :--- | :--- | :--- |
| **Easy IP（接口复用）** | 是（复用出接口 IP） | 拨号宽带或单公网 IP 动态出口 | `ip nat inside source list <ACL> interface <WAN> overload` |
| **NAT Pool Overload** | 是（多公网 IP 池轮询） | **中大型园区高并发上网**（单 IP 约 6 万端口易耗尽） | 绑定公网地址池 + `overload` 防止源端口枯竭 |
| **Static NAT / 端口映射** | 一对一或单端口映射 | 对外发布 Web/HTTPS/VPN/邮件服务器 | `ip nat inside source static tcp <私网> <端口> <公网> <端口>` |
| **多出口 Route-Map NAT** | 是（按出接口分流转换） | **电信 + 联通双线出口**（避免错用对方运营商公网 IP） | 必须用 `route-map` 匹配 `interface` + ACL 绑定各出口 |

### 双运营商出口 NAT + 静态端口映射 + 源进源出模板

```cisco
! 1. 明确标记内网（inside）与双外网（outside）接口方向
interface GigabitEthernet 0/0
 ip address 10.0.0.2 255.255.255.252
 ip nat inside

interface GigabitEthernet 0/1
 ip address 113.108.1.2 255.255.255.248
 ip nat outside
 ! 开启反向路由（源进源出），保证外部经此口访问的映射流量回包原路返回
 ip route-reverse
 description WAN1-Telecom

interface GigabitEthernet 0/2
 ip address 218.104.1.2 255.255.255.248
 ip nat outside
 ip route-reverse
 description WAN2-Unicom

! 2. 匹配允许上网的内网流量（重要：提前 deny IPsec VPN 互访网段实现 NAT 豁免！）
ip access-list extended ACL-NAT-OUT
 10 deny ip 10.10.0.0 0.0.255.255 10.20.0.0 0.0.255.255
 20 permit ip 10.10.0.0 0.0.255.255 any

! 3. 使用 Route-Map 将不同出接口的流量精准绑定到对应运营商公网池
ip nat pool POOL-CT 113.108.1.3 113.108.1.5 netmask 255.255.255.248
ip nat pool POOL-CU 218.104.1.3 218.104.1.5 netmask 255.255.255.248

route-map RM-NAT-CT permit 10
 match ip address ACL-NAT-OUT
 match interface GigabitEthernet 0/1

route-map RM-NAT-CU permit 10
 match ip address ACL-NAT-OUT
 match interface GigabitEthernet 0/2

ip nat inside source route-map RM-NAT-CT pool POOL-CT overload
ip nat inside source route-map RM-NAT-CU pool POOL-CU overload

! 4. 静态端口映射发布内部 HTTPS 服务器（permit-inside 支持内网直连公网域名回流 Hairpin NAT）
ip nat inside source static tcp 172.16.10.50 443 113.108.1.6 443 permit-inside
```

> **Hairpin NAT（内网访问公网映射域名不通）**：当办公区 PC（`10.10.10.10`）通过公网 IP（`113.108.1.6:443`）访问同处内网的服务器（`172.16.10.50`）时，若不做源地址双向回流转换，服务器直接二层回包给 PC 会因源 IP 不一致被丢弃。在静态映射末尾加 `permit-inside`（或在防火墙配域内双向 NAT / 内网 Split-DNS 解析至私网 IP）即可彻底解决。

## 站点到站点 IPsec VPN（IKEv1 / IKEv2）生产配置

总部与分支机构间通过公网建立加密隧道，推荐使用 **AES-256 + SHA-256 + DH Group 14** 强加密套件，并务必配置 **NAT 豁免** 与 **TCP MSS 钳制**（否则小包能通、`ping` 能通，但打开网页/传大文件卡死）：

```cisco
! 1. IKE Phase 1 策略（协商管理通道 SA，两端加密/认证/DH 组/生存期必须一致）
crypto isakmp policy 10
 encryption aes 256
 hash sha256
 authentication pre-share
 group 14
 lifetime 86400
 exit

! 配置对端公网 IP 与预共享密钥（生产建议 20 位以上高强度随机串）
crypto isakmp key 0 Ipsec#PskKey!2026 address 218.104.99.2
! 开启 DPD（对等体死亡检测），防止对端掉线后隧道假活形成黑洞
crypto isakmp keepalive 10 3 periodic

! 2. 定义感兴趣流 ACL（精确匹配总部 10.10.0.0/16 与分支 10.20.0.0/16 互访网段）
ip access-list extended ACL-IPSEC-BRANCH
 10 permit ip 10.10.0.0 0.0.255.255 10.20.0.0 0.0.255.255

! 3. IPsec Phase 2 转换集与加密图（保护实际业务数据）
crypto ipsec transform-set TS-AES256 esp-aes 256 esp-sha256-hmac
 mode tunnel
 exit

crypto map CMAP-WAN1 10 ipsec-isakmp
 set peer 218.104.99.2
 set transform-set TS-AES256
 set pfs group14
 match address ACL-IPSEC-BRANCH
 exit

! 4. 挂载至公网出口，并调整 MTU 与 TCP MSS 防止 ESP 封装分片丢包
interface GigabitEthernet 0/1
 ip mtu 1400
 ip tcp adjust-mss 1360
 crypto map CMAP-WAN1
```

> **IPsec 三大高频踩坑点**：
> 1. **漏配 NAT 豁免**：RGOS 上 NAT 处理优先于 IPsec 加密，若 `ACL-NAT-OUT` 未提前 `deny` 总部到分支流量，报文先被 PAT 成公网 IP 后将彻底无法命中 `ACL-IPSEC-BRANCH`，隧道永远建不起来！
> 2. **未钳制 TCP MSS**：ESP + 外层 IP 头会额外增加约 56~76 字节开销，未配 `ip tcp adjust-mss 1360` 会导致大包超 1500 字节且带 DF 位被运营商丢弃（典型症状：`ping` 正常，SSH/HTTP 卡死）。
> 3. **两端 ACL 镜像不对称**：总部感兴趣流为 `A -> B`，分支必须严格镜像配置为 `B -> A`，子网掩码差一位都会卡在 Phase 2（Quick Mode）协商失败。

## 远程移动办公接入：L2TP over IPsec 与 SSL VPN 选型

- **L2TP over IPsec**：利用操作系统原生客户端免装软件，依赖公网 UDP `500/4500/1701` 端口，适合少量运维人员临时接入；但在酒店/运营商多层 NAT 环境下偶发协商受阻。
- **SSL VPN（RG-WALL / RG-RSR WebVPN）**：基于标准 HTTPS（TCP `443`）穿透力最强，支持客户端隧道模式（L3VPN）与无客户端 Web 代理模式，可直接对接企业 AD/LDAP/双因素短信令牌，是中大型企业远程移动办公的绝对主力。

## NAT 与 VPN 状态验证命令

```cisco
! 检查 NAT 实时会话转换表与地址池利用率（关注 miss/exhausted 端口耗尽告警）
show ip nat translations
show ip nat statistics

! 检查 IPsec 第一阶段（QM_IDLE 表示成功）与第二阶段加解密包计数（pkts encaps/decaps 递增即业务通）
show crypto isakmp sa
show crypto ipsec sa

! 异常重协商时按对等体精准重置，避免清全部隧道影响其他分支
clear crypto sa peer 218.104.99.2
```
