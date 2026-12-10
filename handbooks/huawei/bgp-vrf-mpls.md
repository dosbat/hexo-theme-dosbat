## 华为 BGP 13 条选路原则完整剖析

当 BGP 路由器对同一目的前缀收到多条**有效且下一跳可达（`NextHop` 可迭代）**的路由时，华为 VRP 严格按照以下 **13 条顺序**逐级决胜（前一条分出胜负即停止比较）：

| 顺序 | 比较属性 | 优选规则 | 传播范围与生产常用调优手段 |
| :--- | :--- | :--- | :--- |
| **1** | **Preferred-Value（协议首选值）** | **越大越优**（默认 `0`） | **华为私有属性，仅本地有效**，不传递给任何对等体；单台边界出口最快选路抓手 |
| **2** | **Local_Preference（本地优先级）** | **越大越优**（默认 `100`） | 在**本 AS 内部（IBGP）传播**，控制整个 AS 出网选路 |
| **3** | **路由生成方式** | 手动聚合 > 自动聚合 > `network` > `import-route` > 从对等体学习 | 本地始发路由优先于学来的路由 |
| **4** | **AS_Path 长度** | **越短越优** | 控制外部 AS 回程入网流量时，常用 `apply as-path xxx additive` 人为拉长备线路径 |
| **5** | **Origin（起源类型）** | `IGP (i)` > `EGP (e)` > `Incomplete (?)` | 优先 `network` 宣告的路由而非 `import` 引入的路由 |
| **6** | **MED（多出口鉴别器）** | **越小越优**（默认 `0`） | 仅比较**来自同一相邻 AS** 的路由（可通过 `compare-different-as-med` 放宽），影响对端 AS 入向选路 |
| **7** | **对等体类型** | **EBGP 优于 IBGP** | 遵循“热土豆原则”尽快将流量送出本 AS |
| **8** | **到下一跳的 IGP Cost** | **越小越优** | 依赖底层 OSPF/IS-IS 到达 `BGP Next_Hop` 的度量值 |
| — | *负载分担插入点* | 前 8 条完全相同且配置 `maximum load-balancing` 时 | 执行等价多路径（ECMP）负载分担 |
| **9** | **Cluster_List 长度** | **越短越优** | 经过路由反射器（RR）跳数更少者优先 |
| **10** | **Originator_ID** | **越小越优** | RR 反射场景下由始发者 Router-ID 决胜（无则比 Router-ID） |
| **11** | **对等体 Router-ID** | **越小越优** | 比较发送该路由的 BGP 设备 Router-ID |
| **12** | **对等体 IP 地址** | **越小越优** | 最终兜底（比较 `peer <ip>` 地址数值） |
| **13** | *(注：VRP 传统编号常将 Cluster_List 与 Router-ID/Peer-IP 及负载分担细拆为 13 条，核心决胜序以上述为准)* | — | 生产调优 95% 以上集中在第 1、2、4、6 条属性 |

> **关键认知误区**：在入向流量调度中，**AS_Path 预加（Prepend）**对多运营商有效，但对端运营商若在其入向策略里强行改大了 `Local_Pref`，你的 `AS_Path` 加得再长也不会生效——此时需与运营商协商通过 **BGP Community（团体属性）**通知对端下调备线的 `Local_Pref`。

## IBGP 全互联难题与路由反射器（RR）部署

IBGP 水平分割规则规定：**从 IBGP 对等体学到的路由绝不再通告给其他 IBGP 对等体**。在大规模园区/数据中心核心网中，维护 $N(N-1)/2$ 条 IBGP 全互联会话难以扩展，标准解法是部署**双路由反射器（RR）冗余组**。

- **RR 反射规则（非非不传）**：从 Client 学到的路由反射给所有 Client 与 Non-Client；从 Non-Client 学到的路由仅反射给所有 Client；从 EBGP 学到的路由发给全部 IBGP 邻居。
- **RR 防环双保险**：
  - `Originator_ID`：由首个 RR 生成，填入路由始发者的 Router-ID；若设备收到包含自身 Router-ID 的路由则直接丢弃。
  - `Cluster_List`：每经过一个 RR 将自身 `cluster-id` 压入列表；若 RR 收到包含自身 `cluster-id` 的路由则丢弃。

```text
# 在核心 Spine/RR 节点配置双 RR（两台 RR 可设相同 cluster-id 省内存，或不同 cluster-id 提高容灾）
[SPINE-RR1] bgp 65001
[SPINE-RR1-bgp] router-id 10.255.0.11
[SPINE-RR1-bgp] group LEAF_CLIENTS internal
[SPINE-RR1-bgp] peer LEAF_CLIENTS connect-interface LoopBack 0
[SPINE-RR1-bgp] peer LEAF_CLIENTS bfd enable
[SPINE-RR1-bgp] peer 10.255.1.1 group LEAF_CLIENTS
[SPINE-RR1-bgp] peer 10.255.1.2 group LEAF_CLIENTS
[SPINE-RR1-bgp] ipv4-family unicast
[SPINE-RR1-bgp-af-ipv4] reflect cluster-id 10.255.0.11
[SPINE-RR1-bgp-af-ipv4] peer LEAF_CLIENTS reflect-client
[SPINE-RR1-bgp-af-ipv4] peer LEAF_CLIENTS next-hop-local   # 对自身从 EBGP 学到的路由必须改下一跳为本地！
[SPINE-RR1-bgp-af-ipv4] quit
```

> **经典断流坑点**：RR 默认**不修改反射路由的 `Next_Hop`**。如果边界路由器向 RR 通告 EBGP 路由时忘记配置 `peer <RR> next-hop-local`，内网 Leaf 收到路由后其下一跳仍是运营商公网/互联 IP，在 IGP 中不可达，路由表显示无 `>` 优选标记（不可用）。

## VRF（VPN-Instance）多租户路由隔离

华为设备中 VRF 称为 **VPN-Instance**，可在单台物理路由器/交换机上逻辑虚拟出多张完全独立的路由表与转发表（例如隔离“生产业务网”、“办公网”、“安全带外管理网”甚至地址空间重叠的不同租户）。

```text
# 1. 创建生产区与研发区独立 VRF（配置 RD 区分路由，RT 控制跨 VRF/MP-BGP 互引）
[CORE-PE] ip vpn-instance VRF_PROD
[CORE-PE-vpn-instance-VRF_PROD] ipv4-family
[CORE-PE-vpn-instance-VRF_PROD-af-ipv4] route-distinguisher 65001:100
[CORE-PE-vpn-instance-VRF_PROD-af-ipv4] vpn-target 65001:100 export-extcommunity
[CORE-PE-vpn-instance-VRF_PROD-af-ipv4] vpn-target 65001:100 import-extcommunity
[CORE-PE-vpn-instance-VRF_PROD-af-ipv4] quit
[CORE-PE-vpn-instance-VRF_PROD] quit

# 2. 将三层接口绑定至 VRF（注意：绑定会清除该接口原有 IP，需重新配置！）
[CORE-PE] interface Vlanif 100
[CORE-PE-Vlanif100] ip binding vpn-instance VRF_PROD
[CORE-PE-Vlanif100] ip address 10.100.1.254 24
[CORE-PE-Vlanif100] quit

# 3. 绑定 VRF 内的静态路由或动态路由协议
[CORE-PE] ip route-static vpn-instance VRF_PROD 0.0.0.0 0 10.100.254.1
[CORE-PE] bgp 65001
[CORE-PE-bgp] ipv4-family vpn-instance VRF_PROD
[CORE-PE-bgp-VRF_PROD] import-route direct
```

## MPLS L3VPN 向数据中心 VXLAN EVPN 演进

传统广域网骨干大量使用 **MPLS L3VPN**（底层 LDP/RSVP-TE 分发外层公网标签 + MP-BGP `vpnv4` 分发内层私网标签实现多租户转发）；而在现代华为 CloudEngine 数据中心（Underlay + Overlay 架构）中，已全面演进为 **BGP EVPN + VXLAN**：

| 演进维度 | MPLS L3VPN（广域骨干/多分支） | VXLAN + BGP EVPN（数据中心/大二层园区） |
| :--- | :--- | :--- |
| 数据面封装 | 双层 MPLS 标签（外层 LSP + 内层 VPN） | MAC-in-UDP（UDP 4789，24-bit VNI 支持 1600 万租户） |
| 控制面协议 | MP-BGP `ipv4-family vpnv4` | MP-BGP `l2vpn-family evpn`（Type-2 传 MAC/IP，Type-3 建 BUM 隧道，Type-5 传前缀路由） |
| 大二层跨机柜迁移 | 需额外叠加 VPLS，易受广播泛洪影响 | **原生支持分布式网关（Anycast GW）+ ARP 广播抑制**，虚拟机跨 Leaf 热迁移无感 |

```text
# CloudEngine VRP 8 开启 BGP EVPN 邻居核心片段
[~CE6865] evpn-overlay enable
[~CE6865] bgp 65001
[~CE6865-bgp] l2vpn-family evpn
[~CE6865-bgp-af-evpn] peer 10.255.0.11 enable
[~CE6865-bgp-af-evpn] peer 10.255.0.11 advertise irb       # 同时通告 MAC+IP 路由支持三层互访
[~CE6865-bgp-af-evpn] commit
```

## 高频验证与排错命令

```text
# BGP 邻居与路由策略核验
display bgp peer                                          # 关注 State 是否 Established 及 PrefRcv 数量
display bgp routing-table 192.168.10.0 24                 # 查看完整属性及 Not advertised / Not preferred 原因
display bgp routing-table peer 10.0.12.2 advertised-routes
display bgp routing-table peer 10.0.12.2 received-routes

# VRF 隔离连通性与路由表检查（切记带 -vpn-instance 参数！）
display ip routing-table vpn-instance VRF_PROD
ping -vpn-instance VRF_PROD -a 10.100.1.254 10.100.2.10
display bgp evpn all routing-table
```
