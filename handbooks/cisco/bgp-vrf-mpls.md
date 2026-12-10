## 思科 BGP 选路原则与多出口调优实战

BGP 本质是“策略路由协议”，所有可用且下一跳可达（Next-Hop Reachable）的路由按思科经典选路顺序逐条裁决（经典助记：**WLLA OMNI**）：

| 顺序 | 属性 | 作用范围 | 优选方向 | 生产调优典型用途 |
| :---: | :--- | :--- | :--- | :--- |
| 1 | **Weight**（思科私有） | 仅本机有效，不传递 | **越大越优**（本地起源默认 32768，学来默认 0） | 单台边缘路由器快速指定出站优先出口 |
| 2 | **Local Preference** | 全 AS 内部 iBGP 传递 | **越大越优**（默认 100） | **全网控制出站流量（Outbound）**主备 ISP 首选 |
| 3 | **Locally Originated** | 本机 | 本地 `network`/`aggregate` 优于对端学来 | 确保本地宣告汇总优先 |
| 4 | **AS_PATH 长度** | 跨 AS 全局传递 | **越短越优** | **影响入站流量（Inbound）**：备线出向 `as-path prepend` 拉长 |
| 5 | **Origin** | 全局传递 | `i` (IGP) < `e` (EGP) < `?` (Incomplete) | 优先 `network` 宣告而非重分发 |
| 6 | **MED** | 相邻两 AS 间传递 | **越小越优**（默认 0） | 同运营商双互联口控制入站主备（跨 ISP 默认不比较） |
| 7 | **eBGP 优于 iBGP** | 全 AS | eBGP 路径优于 iBGP（热土豆路由） | 就近出网 |
| 8 | **IGP Metric to Next-Hop** | 全 AS | 到下一跳的 OSPF/IS-IS 度量越小越优 | 选最近的出口边缘路由器 |

### 双线 eBGP + 路由反射器（RR）与防泄露配置

```cisco
! === 边缘路由器（AS 65001）对接主备运营商与内网 RR ===
Edge(config)# ip prefix-list PL-OUR-PUBLIC seq 10 permit 198.51.100.0/24
Edge(config)# ip prefix-list PL-DEFAULT-ONLY seq 10 permit 0.0.0.0/0
Edge(config)# ip route 198.51.100.0 255.255.255.0 Null0    ! 静态黑洞确保 BGP network 稳定宣告

! 入向给主运营商加高 Local-Pref；出向仅放行本企业公网段（严禁把 ISP-A 路由转给 ISP-B 变中转！）
Edge(config)# route-map RM-ISP1-IN permit 10
Edge(config-route-map)# match ip address prefix-list PL-DEFAULT-ONLY
Edge(config-route-map)# set local-preference 200
Edge(config-route-map)# exit

Edge(config)# route-map RM-ISP2-OUT permit 10
Edge(config-route-map)# match ip address prefix-list PL-OUR-PUBLIC
Edge(config-route-map)# set as-path prepend 65001 65001    ! 备线拉长 AS_PATH 降低入站优先级
Edge(config-route-map)# exit

Edge(config)# router bgp 65001
Edge(config-router)# bgp router-id 10.255.0.1
Edge(config-router)# bgp log-neighbor-changes
Edge(config-router)# no bgp default ipv4-unicast           ! 生产强烈建议关闭默认 IPv4 激活，按 AF 显式管控
! eBGP 对接主 ISP（加最大前缀上限防运营商误发全表打爆内存）
Edge(config-router)# neighbor 203.0.113.1 remote-as 64512
Edge(config-router)# neighbor 203.0.113.1 password BgpMd5Key#2026
Edge(config-router)# neighbor 203.0.113.1 fall-over bfd    ! BFD 亚秒级拆链
! iBGP 对接核心路由反射器 RR（使用 Loopback0 建邻）
Edge(config-router)# neighbor 10.255.0.10 remote-as 65001
Edge(config-router)# neighbor 10.255.0.10 update-source Loopback0

Edge(config-router)# address-family ipv4 unicast
Edge(config-router-af)# network 198.51.100.0 mask 255.255.255.0
Edge(config-router-af)# neighbor 203.0.113.1 activate
Edge(config-router-af)# neighbor 203.0.113.1 route-map RM-ISP1-IN in
Edge(config-router-af)# neighbor 203.0.113.1 prefix-list PL-OUR-PUBLIC out
Edge(config-router-af)# neighbor 203.0.113.1 maximum-prefix 5000 80 restart 5
Edge(config-router-af)# neighbor 10.255.0.10 activate
Edge(config-router-af)# neighbor 10.255.0.10 next-hop-self ! 关键：向 iBGP 反射时改写下一跳为本机
Edge(config-router-af)# exit-address-family
```

> **Route-Reflector（RR）核心防环机制**：为解决 iBGP 水平分割（不向其他 iBGP 邻居转发从 iBGP 学到的路由）导致的 $N(N-1)/2$ 全互联爆炸，在双核心部署 RR，只需在 RR 侧为客户端加 `neighbor <ip> route-reflector-client`。RR 自动写入 `ORIGINATOR_ID`（防单簇内环路）与 `CLUSTER_LIST`（防多簇间环路）；**双 RR 冗余时建议配置不同的 `bgp cluster-id`**，避免彼此丢弃对方反射的路由导致双活失效。

## VRF-Lite 多租户隔离与 MPLS L3VPN（MP-BGP）

在园区多业务隔离（如办公、研发、视频监控、访客）中，**VRF-Lite** 在单机上虚拟出多张完全独立的路由转发表（RIB/FIB）；跨多台广域网 PE 路由器扩展时，则通过 **MPLS + MP-BGP（VPNv4 地址族）** 实现大规模多租户隔离，并用 **RD（Route Distinguisher，解决地址重叠）** 与 **RT（Route-Target，控制路由导入导出策略）** 灵活编排跨域互访（Route Leaking）：

```cisco
! === IOS-XE 现代 VRF Definition（支持 IPv4/IPv6 双栈）与 Route-Target 互访 ===
PE1(config)# vrf definition CORP-FINANCE
PE1(config-vrf)# rd 65001:100
PE1(config-vrf)# route-target export 65001:100
PE1(config-vrf)# route-target import 65001:100
PE1(config-vrf)# route-target import 65001:999             ! 导入共享服务区（如 DNS/AD）路由实现安全互通
PE1(config-vrf)# address-family ipv4
PE1(config-vrf-af)# exit-address-family
PE1(config-vrf)# exit

! 接口绑定 VRF（注意：绑定 VRF 会自动清除接口原有 IP，需重新配置 IP！）
PE1(config)# interface GigabitEthernet0/0/2
PE1(config-if)# vrf forwarding CORP-FINANCE
PE1(config-if)# ip address 10.100.1.1 255.255.255.0
PE1(config-if)# exit

! MP-BGP VPNv4 激活（PE 之间传递带 RD/RT 与私网标签的 VPNv4 路由）
PE1(config)# router bgp 65001
PE1(config-router)# address-family vpnv4
PE1(config-router-af)# neighbor 10.255.0.2 activate
PE1(config-router-af)# neighbor 10.255.0.2 send-community extended  ! 必须传扩展团体属性（携带 RT）
PE1(config-router-af)# exit-address-family
PE1(config-router)# address-family ipv4 vrf CORP-FINANCE
PE1(config-router-af)# redistribute connected
PE1(config-router-af)# exit-address-family
```

## Nexus 9000 数据中心 VXLAN BGP EVPN 架构速览

在现代多机房/高密虚拟化数据中心中，**VXLAN + MP-BGP EVPN** 取代了传统大二层生成树与 MPLS，在标准三层 Spine-Leaf ECMP Underlay 上构建任意大二层（L2VNI）与三层分布式任播网关（L3VNI + Anycast Gateway）：

- **Underlay（底层）**：Spine 与 Leaf 之间纯三层互联（OSPF/IS-IS/eBGP），所有 Leaf 互达 Loopback0（BGP 源）与 Loopback1（NVE VTEP 源），开启巨帧 `mtu 9216`（防 VXLAN 50 字节封装头导致分片）。
- **Overlay（控制面 EVPN）**：通过 BGP `l2vpn evpn` 同步 **Type-2（MAC/IP 主机路由，替代泛洪 ARP）**、**Type-3（IMET 组播/头端复制列表）** 与 **Type-5（IP 前缀子网路由）**。
- **Anycast Gateway（分布式网关）**：全网所有 Leaf 的同一业务 VLAN SVI 配置**完全相同的虚拟网关 IP 与统一虚拟 MAC**（`fabric forwarding anycast-gateway-mac`），虚拟机跨机柜热迁移零流量绕行。

```cisco
! === Nexus 9000 VXLAN EVPN 核心骨架片段（NX-OS）===
N9K-LEAF1(config)# nv overlay evpn
N9K-LEAF1(config)# feature bgp
N9K-LEAF1(config)# feature vn-segment-vlan-based
N9K-LEAF1(config)# feature nv overlay
N9K-LEAF1(config)# fabric forwarding anycast-gateway-mac 0000.2222.3333

N9K-LEAF1(config)# vlan 100
N9K-LEAF1(config-vlan)# vn-segment 10100                   ! VLAN 100 映射 L2VNI 10100
N9K-LEAF1(config)# interface Vlan100
N9K-LEAF1(config-if)# vrf member TENANT-A
N9K-LEAF1(config-if)# ip address 10.100.0.1/24
N9K-LEAF1(config-if)# fabric forwarding mode anycast-gateway
N9K-LEAF1(config)# interface nve1
N9K-LEAF1(config-if-nve)# host-reachability protocol bgp
N9K-LEAF1(config-if-nve)# source-interface loopback1
N9K-LEAF1(config-if-nve)# member vni 10100
N9K-LEAF1(config-if-nve-vni)# ingress-replication protocol bgp
```

## 验证与排障命令清单

```cisco
! BGP 邻居、路由接收/发送与软重置（绝不直接 clear ip bgp * 断业务！）
Edge# show ip bgp summary                                  ! 核对 State/PfxRcd，若为数字即 Established
Edge# show ip bgp neighbors 203.0.113.1 received-routes    ! 需配 soft-reconfiguration inbound
Edge# show ip bgp neighbors 203.0.113.1 advertised-routes  ! 核实发给运营商的前缀，防路由泄露
Edge# clear ip bgp 203.0.113.1 soft in                     ! Route-Refresh 无损刷新入向策略

! VRF 与 MPLS / NX-OS EVPN 核验
PE1# show ip route vrf CORP-FINANCE
PE1# ping vrf CORP-FINANCE 10.100.2.10 source 10.100.1.1
PE1# show bgp vpnv4 unicast all summary
N9K-LEAF1# show bgp l2vpn evpn summary
N9K-LEAF1# show nve peers                                  ! 核对远端 VTEP 隧道建立状态
```
