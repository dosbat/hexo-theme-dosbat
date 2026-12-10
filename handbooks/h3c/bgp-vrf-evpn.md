## BGP 选路原则与核心属性调优

BGP 面向自治系统互联、多运营商双归属与数据中心 Spine-Leaf（Underlay/Overlay）架构。Comware BGP 遵循严谨的选路优先级，工程上最常干预的属性排序如下：

| 优先级 | 路径属性 | 生效范围 | 比较原则 | 典型调优手段 |
| :--- | :--- | :--- | :--- | :--- |
| 1 | `PrefVal`（首选值） | **仅本设备有效**（华三/华为私有） | 越大越优（默认 `0`） | 精细控制单台边界路由器出向首选 |
| 2 | `Local_Pref`（本地优先级） | 本 AS 内所有 iBGP 路由器 | 越大越优（默认 `100`） | **控制全网出向流量主备出口（最推荐）** |
| 3 | 路由起源 | 本机路由优先 | 本地聚合/重分布/network > 对等体学习 | 区分本地宣告与远端学习 |
| 4 | `AS_Path` | 全网 eBGP 传播 | 长度越短越优 | **加长 AS_Path（Prepend）引导公网回程入向选路** |
| 5 | `Origin` | 全网传播 | `IGP (i) > EGP (e) > Incomplete (?)` | 优先用 `network` 而非直接 `import-route` |
| 6 | `MED`（Multi-Exit Discriminator） | 相邻两个 AS 之间 | 越小越优（默认 `0`） | 同运营商双专线互联时引导对端优选主链路 |

## Route-Policy 路由过滤与 BGP 生产配置

生产 BGP **严禁无过滤裸跑**（防止误宣告内网明细或成为运营商中转 AS 引发流量灾难），必须通过 `ip prefix-list` + `route-policy` 双向把关：

```text
# 1. 定义前缀列表（仅允许向外宣告自有公网段，入向拒绝私网与默认超长前缀）
system-view
ip prefix-list PL_SELF_EXPORT index 10 permit 203.0.113.0 24
ip prefix-list PL_ISP_IMPORT index 10 deny 10.0.0.0 8 greater-equal 8 less-equal 32
ip prefix-list PL_ISP_IMPORT index 20 deny 172.16.0.0 12 greater-equal 12 less-equal 32
ip prefix-list PL_ISP_IMPORT index 30 permit 0.0.0.0 0 less-equal 24

# 2. 编排 Route-Policy：主运营商提升 Local-Pref，备运营商出口 Prepend 加长 AS_Path
route-policy RP_ISP_MAIN_IN permit node 10
 if-match ip address prefix-list PL_ISP_IMPORT
 apply local-preference 200
quit
route-policy RP_ISP_BAK_OUT permit node 10
 if-match ip address prefix-list PL_SELF_EXPORT
 apply as-path 65001 65001 additive
quit

# 3. BGP 进程配置（开启 BFD 快速感知、最大路由数保护防内存打爆）
bgp 65001
 router-id 10.255.0.1
 peer 202.100.1.1 as-number 4134
 peer 202.100.1.1 password cipher BgpMain@2026
 peer 202.100.1.1 bfd
 peer 218.85.1.1 as-number 4837
 peer 218.85.1.1 bfd
 # iBGP 内部邻居使用 Loopback 建邻
 peer 10.255.0.2 as-number 65001
 peer 10.255.0.2 connect-interface LoopBack0

 address-family ipv4 unicast
  network 203.0.113.0 255.255.255.0
  peer 202.100.1.1 enable
  peer 202.100.1.1 route-policy RP_ISP_MAIN_IN import
  peer 202.100.1.1 route-limit 500000 80 alert-only
  peer 218.85.1.1 enable
  peer 218.85.1.1 route-policy RP_ISP_BAK_OUT export
  peer 10.255.0.2 enable
  peer 10.255.0.2 next-hop-local
 quit
quit
```

> **策略生效提醒**：修改 BGP 的 `route-policy` 后不会自动立即重算全部历史路由，需在用户视图执行软复位 **`refresh bgp all import/export ipv4 unicast`**（依赖 Route-Refresh 能力，不中断 BGP 会话），切勿在生产环境随意执行 `reset bgp all`！

## VPN-Instance（VRF）多租户路由隔离

Comware 将 VRF 命名为 `ip vpn-instance`，实现单台物理核心路由器/交换机内多套完全独立且允许 IP 地址重叠的路由与转发表（如办公网、生产网、外联区、带外管理网隔离）：

```text
# 1. 创建独立租户 VPN-Instance 并分配 RD 与 RT
ip vpn-instance VRF_PROD
 route-distinguisher 65001:100
 vpn-target 65001:100 export-extcommunity
 vpn-target 65001:100 import-extcommunity
quit

# 2. 将三层接口绑定至 VRF（注意：执行绑定会瞬间清空该接口原有的 IP 配置！）
interface Vlan-interface 100
 ip binding vpn-instance VRF_PROD
 ip address 10.100.0.1 255.255.255.0
quit

# 3. 在 VRF 内运行独立静态路由或 OSPF/BGP 实例
ip route-static vpn-instance VRF_PROD 0.0.0.0 0 10.100.0.254
ospf 100 router-id 10.255.100.1 vpn-instance VRF_PROD
 area 0.0.0.0
  network 10.100.0.0 0.0.0.255
 quit
quit
```

> **踩坑预警**：在已承载流量的接口上执行 `ip binding vpn-instance` 或 `undo ip binding vpn-instance` 时，Comware 会**自动清除该接口的 IP 地址及依赖它的三层特性**，务必提前在变更脚本中紧接着重新下发 `ip address`。跨 VRF 诊断连通性必须带参数：`ping -vpn-instance VRF_PROD 10.100.0.254`。

## 数据中心 VXLAN + BGP EVPN 分布式网关实战

在现代 Spine-Leaf 数据中心（如 H3C S6850 / S9850），采用 **BGP EVPN 作为控制面 + VXLAN 作为数据面**替代传统 Flood-and-Learn，彻底消除大二层泛洪，并实现 Anycast 分布式网关（虚拟机跨 Leaf 迁移无需改网关）：

```text
# 1. 全局开启 L2VPN 与分布式网关 MAC 一致性配置
l2vpn enable
evpn mac-duplication suppress

# 2. 配置业务租户 VRF（L3 VNI = 5000）并映射至 EVPN
ip vpn-instance VRF_TENANT_A
 route-distinguisher 65001:5000
 vpn-target 65001:5000 both
 vpn-target 65001:5000 both evpn
quit

# 3. 创建 VSI 绑定 L2 VNI = 1010 并开启 EVPN 封装
vsi VSI_1010
 gateway vsi-interface 1010
 vxlan 1010
 evpn encapsulation vxlan
  route-distinguisher auto
  vpn-target 65001:1010 export-extcommunity
  vpn-target 65001:1010 import-extcommunity
 quit
quit

# 4. 配置分布式网关 Vsi-interface（所有 Leaf 配相同 IP 与 MAC 实现 Anycast）
interface Vsi-interface 1010
 ip binding vpn-instance VRF_TENANT_A
 ip address 10.10.10.254 255.255.255.0
 mac-address 0001-0001-1010
 distributed-gateway local
quit

# 5. 下联服务器接口通过 Service-Instance 接入 VSI
interface Ten-GigabitEthernet1/0/1
 port link-type trunk
 service-instance 1010
  encapsulation s-vid 10
  xconnect vsi VSI_1010
 quit
quit

# 6. BGP EVPN 地址族对接 Spine 路由反射器（RR）
bgp 65001
 peer 10.255.0.100 as-number 65001
 peer 10.255.0.100 connect-interface LoopBack0
 address-family l2vpn evpn
  peer 10.255.0.100 enable
 quit
 ip vpn-instance VRF_TENANT_A
  address-family ipv4 unicast
   advertise l2vpn evpn
  quit
 quit
quit
```

## BGP / VRF / EVPN 验证与排错命令

```text
display bgp peer ipv4                         # 检查 BGP 会话是否 Established 及收发路由数
display bgp routing-table ipv4 203.0.113.0    # 查看某前缀的详细路径属性与最优/次优原因
display ip vpn-instance verbose               # 核对 VRF 绑定的接口、RD 与 RT 集合
display ip routing-table vpn-instance VRF_PROD # 查看指定 VRF 独立路由表
display l2vpn vsi verbose                     # 核对 VSI、VXLAN VNI、AC 接口与远端 VTEP 隧道
display bgp routing-table l2vpn evpn          # 核查 EVPN Type-2（MAC/IP）与 Type-3/Type-5 路由
```
