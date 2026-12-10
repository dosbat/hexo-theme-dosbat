## StackWise Virtual 与 Nexus vPC 双活架构选型

![思科 StackWise Virtual 与 Nexus vPC 双活架构](/manual-assets/diagrams/cisco-vpc-ha.svg)

思科在园区核心与数据中心高可用双活领域提供两套截然不同的架构：**Catalyst 9400/9500/9600 的 StackWise Virtual（SVL，原 VSS 演进）** 与 **Nexus 5K/7K/9K 的 vPC（Virtual Port Channel）**。选错架构往往导致运维升级窗不可控或故障半径失控：

| 对比维度 | StackWise Virtual（Catalyst 9500/9600） | Nexus vPC（Nexus 9000 / 7000） |
| :--- | :--- | :--- |
| 控制平面架构 | **控制面合一**（Active/Standby 合并为单台逻辑设备、统一管理 IP 与路由进程） | **控制面独立**（两台独立配置、独立 OSPF/BGP 进程，通过 Peer-Link 同步 MAC/ARP/IGMP） |
| 互联链路组成 | **SVL**（多条 10G/40G/100G 业务口）+ **DAD**（Dual-Active Detection 双主检测） | **vPC Peer-Link**（2×40G/100G 二层 Trunk）+ **vPC Peer-Keepalive**（独立三层心跳） |
| 软件升级体验 | 支持 ISSU 但有版本矩阵约束，跨大版本仍可能触发整机重启 | **天然零中断逐台升级**（先升级 Secondary，业务无缝走 Primary，再升 Primary） |
| 脑裂与孤儿口影响 | SVL 全断靠 DAD 关停原 Active 全部业务口进入 Recovery | Peer-Link 断由 Keepalive 仲裁，Secondary 挂起所有 vPC 成员口（**注意孤儿口 Orphan Port 风险**） |
| 典型落地场景 | **企业园区核心/汇聚双活**（配置极简，消除 HSRP/STP 复杂调优） | **生产数据中心 Leaf/汇聚、服务器双归 Bond4**（严格故障域隔离） |

## Catalyst 9500 StackWise Virtual（SVL + DAD）实战

部署 SVL 必须先配 `stackwise-virtual` 域号、SVL 链路与 DAD 链路，**保存配置后两台交换机同时冷重启**才能合并成功。生产务必启用 **Dual-Active Detection（优先直连专用光纤 `dual-active-detection`，或跨框 EtherChannel `pagp` 检测）**，杜绝双主冲突：

```cisco
! === Switch 1（配置为 Active 主机，优先级设高，默认 1，范围 1-15）===
C9500-1# switch 1 priority 15
C9500-1(config)# stackwise-virtual
C9500-1(config-stackwise-virtual)# domain 10               ! 两台必须相同 domain ID
C9500-1(config-stackwise-virtual)# exit

! 至少绑定 2 条跨板/独立高速光纤作为 SVL 堆叠链路（仅支持点对点直连）
C9500-1(config)# interface range TwentyFiveGigE1/0/47 - 48
C9500-1(config-if-range)# stackwise-virtual link 1
C9500-1(config-if-range)# exit

! 必须单独拉一条独立光纤/网线做 DAD 双主检测（严禁与 SVL 共用端口或走业务口）
C9500-1(config)# interface TwentyFiveGigE1/0/46
C9500-1(config-if)# stackwise-virtual dual-active-detection
C9500-1(config-if)# end
C9500-1# write memory
C9500-1# reload                                            ! Switch 2 配 domain 10 + 对应口后同步重启
```

> **SVL 生产铁律**：切忌仅配 1 条 SVL 链路！单根光模块老化闪断就会触发脑裂，DAD 会直接将原 Active 全部业务口置为 `Recovery` 停机；务必双光口起步且分走不同物理光缆路由。

## Nexus 9000 vPC 双活完整部署与一致性避坑

Nexus vPC 是数据中心最核心的跨框聚合技术，理解**四件套**（`vPC Domain`、`Peer-Keepalive`、`Peer-Link`、`vPC Member Port`）和**孤儿口（Orphan Port）**行为是避免生产事故的关键：

```cisco
! === Nexus 9000-A（vPC Primary，NX-OS）完整生产模板 ===
N9K-A(config)# feature vpc
N9K-A(config)# feature lacp
N9K-A(config)# feature interface-vlan

! 1. 配置 vPC Domain（Peer-Keepalive 必须走独立带外 mgmt0 VRF 或专用三层心跳线，绝不能走 Peer-Link！）
N9K-A(config)# vpc domain 10
N9K-A(config-vpc-domain)# role priority 100                ! 越小越优先成为 Primary（N9K-B 设 200）
N9K-A(config-vpc-domain)# peer-keepalive destination 10.254.0.2 source 10.254.0.1 vrf management
N9K-A(config-vpc-domain)# peer-switch                      ! 必须开启：两端呈现统一 STP 根桥 ID，防拓扑抖动
N9K-A(config-vpc-domain)# peer-gateway                     ! 必配：允许本地转发发往对端网关 MAC 的回包（防 NAS/F5 丢包）
N9K-A(config-vpc-domain)# auto-recovery                    ! 双机同断电仅单台先起时，240s 后自动拉起 vPC
N9K-A(config-vpc-domain)# ip arp synchronize               ! 同步 ARP 表，故障恢复毫秒收敛
N9K-A(config-vpc-domain)# delay restore 150                ! Peer-Link 恢复后延迟 150s 拉起业务口，待路由收敛
N9K-A(config-vpc-domain)# exit

! 2. 配置 vPC Peer-Link（必须至少 2 条 40G/100G 物理链路，LACP active，Trunk 放行所有 vPC VLAN）
N9K-A(config)# interface Ethernet1/49 - 50
N9K-A(config-if-range)# switchport mode trunk
N9K-A(config-if-range)# channel-group 1 mode active
N9K-A(config-if-range)# no shutdown
N9K-A(config)# interface port-channel 1
N9K-A(config-if)# switchport mode trunk
N9K-A(config-if)# vpc peer-link
N9K-A(config-if)# spanning-tree port type network          ! 启用 Bridge Assurance 保护 Peer-Link
N9K-A(config-if)# exit

! 3. 配置面向双归服务器/下游交换机的 vPC 成员口（两端 vpc ID 必须完全一致！）
N9K-A(config)# interface Ethernet1/10
N9K-A(config-if)# switchport mode trunk
N9K-A(config-if)# switchport trunk allowed vlan 100,200
N9K-A(config-if)# channel-group 11 mode active
N9K-A(config-if)# no shutdown
N9K-A(config)# interface port-channel 11
N9K-A(config-if)# switchport mode trunk
N9K-A(config-if)# switchport trunk allowed vlan 100,200
N9K-A(config-if)# vpc 11
N9K-A(config-if)# exit

! 4. 关键加固：单归连接到 Secondary 的孤儿口（Orphan Port）务必配 suspend，防 Peer-Link 断后形成流量黑洞！
N9K-B(config)# interface Ethernet1/20
N9K-B(config-if)# vpc orphan-port suspend
```

> **vPC 两大头号生产坑**：
> 1. **Type-1 一致性冲突（`Consistency Check Failed`）**：如果两台 Nexus 的 STP 模式、MTU、原生 VLAN、链路速率或接口模式存在 Type-1 差异，**vPC 会直接把 Secondary 对应端口置为 `down (vPC type-1 inconsistency)`**；如果只是放行 VLAN 列表不一致（Type-2），则仅挂起缺失的那个 VLAN。
> 2. **绝不通过 vPC 建立三层动态路由邻居（或走 Peer-Link 跑网关路由）**：如果需要让上行防火墙/核心路由器与一对 vPC Leaf 跑 OSPF/BGP，必须使用**独立非 vPC 三层点对点链路**（或确认开启 `layer3 peer-router` 且满足硬件要求）。

## HSRP 网关冗余与上行 Track 联动

在非堆叠双核或 vPC 网关层部署 **HSRP v2**（注：vPC 下两台设备即使处于 HSRP Active/Standby 状态，数据面也**天然双活转发**，不需要额外配置 GLBP）：

```cisco
! === Core-A（VLAN 100 HSRP 主网关，联动上行接口与 IP SLA Track）===
Core-A(config)# track 1 interface TenGigabitEthernet1/0/1 line-protocol
Core-A(config)# interface Vlan100
Core-A(config-if)# ip address 10.100.0.252 255.255.255.0
Core-A(config-if)# standby version 2                       ! 支持 0-4095 组号与 IPv6
Core-A(config-if)# standby 100 ip 10.100.0.254
Core-A(config-if)# standby 100 priority 120
Core-A(config-if)# standby 100 preempt delay minimum 30    ! 故障恢复后延迟 30s 抢占，防路由未收敛丢包
Core-A(config-if)# standby 100 timers msec 250 msec 750    ! 毫秒级切换（或直接联动 BFD）
Core-A(config-if)# standby 100 track 1 decrement 30        ! 上行断则优先级降至 90，平滑让位 Core-B (100)
Core-A(config-if)# standby 100 authentication md5 key-string HsrpKey#2026
```

## 验证与巡检命令清单

```cisco
! StackWise Virtual 核验
C9500# show stackwise-virtual                              ! 核对 Domain、SVL 与 DAD 接口绑定
C9500# show stackwise-virtual link                         ! 确认 SVL Protocol 状态为 READY
C9500# show stackwise-virtual dual-active-detection        ! 确认 DAD 链路为 UP 且未触发冲突
C9500# show switch                                         ! 确认 1 台 Active + 1 台 Standby Ready

! Nexus vPC 核心巡检（变更前后必跑！）
N9K-A# show vpc                                            ! 一览 Peer-Link、Keepalive、一致性与所有 vPC 口状态
N9K-A# show vpc consistency-parameters global              ! 排查全局 Type-1/Type-2 差异项
N9K-A# show vpc consistency-parameters vpc 11              ! 排查单接口级一致性冲突
N9K-A# show vpc orphan-ports                               ! 盘点所有单归孤儿口，评估 Peer-Link 故障影响面

! HSRP 巡检
Core-A# show standby brief                                 ! 核对 Active/Standby 角色、虚拟 IP 与 Track 扣分状态
```
