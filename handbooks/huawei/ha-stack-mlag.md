## 园区 CSS/iStack 堆叠 vs 数据中心 M-LAG 架构选型

![华为双核 M-LAG 与 CSS 高可用组网架构](/manual-assets/diagrams/huawei-mlag-campus.svg)

在企业双核高可用组网中，消除生成树阻塞、实现跨设备双活链路聚合主要有两条技术路线：**纵向堆叠（CSS/iStack）**与**跨设备链路聚合（M-LAG / 旧称 E-Trunk）**。二者在控制面耦合度、升级中断时间与故障半径上有本质区别：

| 对比维度 | CSS（框式 S7700/S12700）/ iStack（盒式 S5700） | M-LAG（CloudEngine CE6800/CE8800/CE12800） |
| :--- | :--- | :--- |
| 控制平面架构 | **控制面合一**（逻辑上合并为 1 台交换机，统一管理 IP） | **控制面独立**（2 台独立配置与独立路由进程，仅同步 MAC/ARP/LACP 表项） |
| 协议与硬件要求 | 框式支持主控集群卡（CSS2）或业务口堆叠；盒式支持专用堆叠卡或业务口 | 任意标准万兆/40G/100G 业务口组成 **Peer-Link** + 三层 **DFS Keepalive** |
| 版本升级中断时间 | 传统堆叠升级需重启整套系统（秒级~分钟级中断）；ISSU 要求严苛 | **真正零业务中断升级**（先升级备端再升主端，流量全自动走存活节点） |
| 脑裂与故障域 | 堆叠线全断会分裂成两台同 IP/MAC 设备，强依赖 MAD 关停备框 | Peer-Link 断开由 Keepalive 仲裁，仅 Error-Down 备端业务口，故障面隔离极佳 |
| 典型适用场景 | **企业园区核心/汇聚/接入层**（简化拓扑、运维极简、零 STP 阻塞） | **生产数据中心 Spine/Leaf、金融核心双活机房**（严禁单控制面故障扩散） |

## CSS / iStack 堆叠与双主检测（MAD）防脑裂实战

### 堆叠组建与双主检测机制

堆叠分裂（Split-Brain）是园区网最致命的灾难之一：一旦两台成员之间的堆叠线缆全部中断，两台交换机将以**相同的管理 IP、VLANIF 网关 IP 与系统 MAC**同时对外转发，瞬间导致全网 ARP 混乱与大面积业务瘫痪。生产环境**强制部署 MAD（Multi-Active Detection）双主检测**：

- **直连检测（MAD Direct）**：两台堆叠成员之间拉一条额外直连网线/光纤（不加入堆叠口），周期发送 MAD 报文；适合机柜紧邻的两框核心。
- **代理检测（MAD Relay）**：复用与下游汇聚交换机之间的跨框 **Eth-Trunk**，由下游交换机作为代理中继检测报文，**零额外端口占用**，是园区最优雅的落地方式。

```text
# === 核心框式交换机 CSS 集群 + 代理 MAD 配置（主框 Slot 1 示例）===
[CORE-CSS] set css mode lpu                                # 业务口堆叠模式（集群卡选 css-card）
[CORE-CSS] set css id 1
[CORE-CSS] set css priority 200                            # 优先级高者成为主框（Master）
[CORE-CSS] interface css-port 1/1
[CORE-CSS-css-port1/1] port interface XGigabitEthernet 1/1/0/1 to XGigabitEthernet 1/1/0/2 enable
[CORE-CSS-css-port1/1] quit
[CORE-CSS] css enable                                      # 需保存配置并重启生效

# 在与下游汇聚对接的跨框 Eth-Trunk 10 上启用 MAD Relay 检测
[CORE-CSS] interface Eth-Trunk 10
[CORE-CSS-Eth-Trunk10] mad detect mode relay
[CORE-CSS-Eth-Trunk10] quit

# 关键保命动作：放行管理口/关键逃生接口不被 MAD 冲突关闭（保留应急登录通道！）
[CORE-CSS] mad exclude interface MEth 0/0/1

# === 下游汇聚交换机侧（开启中继代理功能即可）===
[AGG-SW] interface Eth-Trunk 10
[AGG-SW-Eth-Trunk10] mad relay
[AGG-SW-Eth-Trunk10] quit
```

> **MAD 恢复必看注意事项**：当堆叠分裂触发 MAD 冲突时，竞选失败的备框（Recovery 状态）会自动关闭除 `mad exclude` 外的所有业务端口以止血。待修复堆叠线缆后，**不可直接手工 `undo shutdown`**，而是重启故障备框使其重新加入堆叠即可自动恢复全部端口。

## VRRP 网关冗余与上行链路/BFD 联动

在未做堆叠或跨厂商/跨机房独立双核心场景下，使用 **VRRP** 提供虚拟网关，并通过 **VRRP Track 上行接口 + BFD** 解决“上行链路断但本机未死”的次优路径黑洞问题：

```text
# Core-A（VLAN 10 主网关，优先级 120；若上行口断则优先级减 30 变为 90，让位于 Core-B 的 100）
[CORE-A] interface Vlanif 10
[CORE-A-Vlanif10] ip address 10.10.10.252 24
[CORE-A-Vlanif10] vrrp vrid 10 virtual-ip 10.10.10.254
[CORE-A-Vlanif10] vrrp vrid 10 priority 120
[CORE-A-Vlanif10] vrrp vrid 10 preempt-mode timer delay 20     # 延迟 20s 抢占，待上层路由收敛完毕
[CORE-A-Vlanif10] vrrp vrid 10 track interface XGigabitEthernet 0/0/1 reduced 30
[CORE-A-Vlanif10] vrrp vrid 10 track bfd-session 101 reduced 30
[CORE-A-Vlanif10] quit
```

## 数据中心 M-LAG（CloudEngine VRP 8）标准部署规范

M-LAG 由三大部分组成：**DFS Group（动态交换服务组）**负责控制面状态同步、**Peer-Link（二层高带宽聚合口，建议双 40G/100G）**负责同步表项与单边故障时绕行数据、**双主检测心跳（Keepalive，走独立带外管理口或三层直连口，严禁走 Peer-Link！）**负责 Peer-Link 故障后的主备仲裁。

```text
# === CE6865-A（M-LAG 主节点，VRP 8）核心配置 ===
# 1. 配置 DFS Group 与双主检测心跳（走独立带外管理 VRF 或专用三层心跳口）
[~CE6865-A] dfs-group 1
[*CE6865-A-dfs-group-1] priority 150                       # 优先级高者成为 M-LAG Master
[*CE6865-A-dfs-group-1] source ip 10.254.0.1 vpn-instance _management_vpn_
[*CE6865-A-dfs-group-1] dual-active detection source ip 10.254.0.1 peer 10.254.0.2
[*CE6865-A-dfs-group-1] quit

# 2. 配置 Peer-Link（必须为二层静态 LACP Eth-Trunk 且至少 2 条高速物理链路）
[*CE6865-A] interface Eth-Trunk 0
[*CE6865-A-Eth-Trunk0] mode lacp-static
[*CE6865-A-Eth-Trunk0] trunkport 100GE 1/0/1 to 1/0/2
[*CE6865-A-Eth-Trunk0] peer-link 1
[*CE6865-A-Eth-Trunk0] quit

# 3. 配置面向服务器/下游交换机的 M-LAG 成员口（两端 dfs-group 与 m-lag id 必须相同！）
[*CE6865-A] interface Eth-Trunk 11
[*CE6865-A-Eth-Trunk11] port link-type trunk
[*CE6865-A-Eth-Trunk11] port trunk allow-pass vlan 100 200
[*CE6865-A-Eth-Trunk11] mode lacp-static
[*CE6865-A-Eth-Trunk11] trunkport 25GE 1/0/10
[*CE6865-A-Eth-Trunk11] dfs-group 1 m-lag 11
[*CE6865-A-Eth-Trunk11] quit

# 4. 配置两端统一的虚拟 STP 桥 ID（避免上游/下游生成树误判成两台独立设备）
[*CE6865-A] stp bridge-address 0001-0001-0001
[*CE6865-A] commit
```

> **M-LAG 运维黄金法则**：
> 1. 两台 M-LAG 成员设备上的 **VLAN 放行列表、STP 模式、接口速率、LACP 模式与路由策略**必须保持严格对称，可通过 `display m-lag consistency-check` 定期自动巡检一致性（Type-1 严重不一致会导致端口直接 Error-Down）。
> 2. Peer-Link 故障且双主检测生效时，M-LAG Backup 设备会自动将除 Peer-Link/管理口外的所有业务口置为 `Error-Down`；修复 Peer-Link 后等待 `dfs-group` 恢复延时（默认 180s）自动放行，确保全量 MAC/ARP 表项同步完成后再承载业务。

## 验证与巡检命令清单

```text
# CSS / iStack 与 MAD 核验
display css status                                         # 或盒式 display stack
display mad verbose                                        # 确认 MAD 状态为 Detect 且无 Multi-Active 告警

# VRRP 与 M-LAG 状态巡检
display vrrp brief
display dfs-group 1 m-lag                                  # 确认所有 M-LAG 成员口状态为 Active-Active
display dfs-group 1 node 1 m-lag brief
display m-lag consistency-check                            # 检查两端配置是否存在 Type-1/Type-2 差异
```
