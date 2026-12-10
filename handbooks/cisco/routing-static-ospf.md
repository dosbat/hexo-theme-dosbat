## 思科路由管理距离（AD）与浮动静态路由 + IP SLA / Track

当设备通过多种协议学习到同一前缀路由时，先比**最长前缀匹配**，再比**管理距离（Administrative Distance，越小越优）**。常用默认值务必烂熟于心：直连 `0` < 静态 `1` < eBGP `20` < EIGRP 内部 `90` < OSPF `110` < IS-IS `115` < EIGRP 外部 `170` < iBGP `200`。

静态路由默认只能感知直连物理口 Down，无法感知运营商中间链路黑洞。生产双线出口必须使用 **IP SLA + Enhanced Object Tracking** 实现端到端连通性探测与自动主备切换：

```cisco
! === 1. 定义 ICMP Echo 探针，强制从主出口接口/源 IP 探测运营商稳定网关或公网 DNS ===
Router(config)# ip sla 10
Router(config-ip-sla)# icmp-echo 203.0.113.1 source-interface GigabitEthernet0/0/0
Router(config-ip-sla-echo)# frequency 5                    ! 每 5 秒探测一次
Router(config-ip-sla-echo)# timeout 2000                   ! 单次超时 2 秒
Router(config-ip-sla-echo)# exit
Router(config)# ip sla schedule 10 life forever start-time now

! === 2. 将 IP SLA 绑定到 Track 对象，并加防抖延迟（连续 10s 失败切走，稳定 30s 再切回）===
Router(config)# track 10 ip sla 10 reachability
Router(config-track)# delay down 10 up 30
Router(config-track)# exit

! === 3. 写指向探针目标的明细主机静态路由（关键：防止主线断后探针走备线误判恢复！）===
Router(config)# ip route 203.0.113.1 255.255.255.255 GigabitEthernet0/0/0 203.0.113.1

! === 4. 主默认路由联动 Track 10，备默认路由设高 AD（10）作为浮动路由 ===
Router(config)# ip route 0.0.0.0 0.0.0.0 203.0.113.1 track 10
Router(config)# ip route 0.0.0.0 0.0.0.0 198.51.100.1 10
```

> **IP SLA 经典死循环坑**：如果探测目标是公网 `8.8.8.8` 而未绑定 `source-interface` 或主机明细静态路由，主默认路由撤销后，探针会自动沿着备用线路把 `8.8.8.8` Ping 通 → Track 立刻变 UP → 主路由恢复 → 再次断网 → **每 30 秒剧烈震荡**！生产务必给探针目标配明细路由指向主出接口（或在失败时指向 `Null0` 防漂移）。

## 策略路由（PBR `route-map`）精准分流实战

传统路由只看目的 IP，当需要“研发网段走电信专线、访客网段走联通宽带”或“把特定业务引流至清洗设备”时，在**入方向三层接口**部署 **PBR（Policy-Based Routing）**，且务必配合 `verify-availability`（Track 检测下一跳存活）防黑洞：

```cisco
! 1. 定义感兴趣流（切忌用标准 ACL 误伤内网互访！必须先 deny 内网私网互通再 permit 出网）
Router(config)# ip access-list extended ACL-PBR-RD
Router(config-ext-nacl)# deny ip 10.10.20.0 0.0.0.255 10.0.0.0 0.255.255.255
Router(config-ext-nacl)# deny ip 10.10.20.0 0.0.0.255 172.16.0.0 0.15.255.255
Router(config-ext-nacl)# permit ip 10.10.20.0 0.0.0.255 any
Router(config-ext-nacl)# exit

! 2. 编写 route-map，联动 Track 10；若下一跳失效则自动回退正常路由表查表
Router(config)# route-map RM-ISP-SPLIT permit 10
Router(config-route-map)# match ip address ACL-PBR-RD
Router(config-route-map)# set ip next-hop verify-availability 203.0.113.1 10 track 10
Router(config-route-map)# exit

! 3. 在内网流量进入的三层接口入方向应用 PBR
Router(config)# interface Vlan20
Router(config-if)# ip policy route-map RM-ISP-SPLIT
Router(config-if)# exit
```

## EIGRP Named Mode 与 Feasible Successor 毫秒切换

在纯思科广域网/园区网中，**EIGRP** 以亚秒级 DUAL 收敛（只要满足可行条件 `Reported Distance < Feasible Distance`，备份路径即成为 **Feasible Successor**，主链断时**零计算瞬间切换**）和极简配置著称。IOS-XE 推荐采用 **Named Mode**（统一管理 IPv4/IPv6、64-bit Wide Metrics 与 SHA-256 认证）：

```cisco
Router(config)# router eigrp CORP-EIGRP
Router(config-router)# address-family ipv4 unicast autonomous-system 100
Router(config-router-af)# eigrp router-id 10.255.0.1
Router(config-router-af)# network 10.0.0.0 0.255.255.255
Router(config-router-af)# af-interface default
Router(config-router-af-interface)# passive-interface       ! 默认全接口静默，仅对核心互联口放行
Router(config-router-af-interface)# exit
Router(config-router-af)# af-interface GigabitEthernet0/0/1
Router(config-router-af-interface)# no passive-interface
Router(config-router-af-interface)# bfd                    ! 联动 BFD 实现 <150ms 故障感知
Router(config-router-af-interface)# authentication mode hmac-sha-256 EigrpShaKey#2026
Router(config-router-af-interface)# exit
Router(config-router-af)# topology base
Router(config-router-af-topology)# maximum-paths 4
Router(config-router-af-topology)# variance 2              ! 如需不等价负载均衡（默认 1 仅等价）
Router(config-router-af-topology)# exit
! 分支路由器强烈建议配 eigrp stub connected summary，缩小 SIA 查询边界！
```

## OSPF 多区域、Stub/NSSA 路由精简与 BFD 加速

企业多厂商互联首选 **OSPFv2/v3**。核心调优要点包括：固定 `router-id`、全网统一调整万兆/百G **参考带宽**（默认 `100 Mbps` 会把 1G/10G/100G 全部算成 Cost=1 导致选路完全失真）、点对点以太网互联改 `network point-to-point`（跳过 40s DR/BDR 选举并减少 Type-2 LSA），以及对非骨干分支区域启用 **Totally Stub / Totally NSSA** 隔离外部路由震荡。

```cisco
! === 核心 ABR 路由器 OSPF 标准配置（IOS-XE）===
Core(config)# router ospf 1
Core(config-router)# router-id 10.255.0.1
Core(config-router)# auto-cost reference-bandwidth 100000  ! 100G 基准（全网所有设备必须一致！）
Core(config-router)# passive-interface default
Core(config-router)# no passive-interface TenGigabitEthernet1/0/1
Core(config-router)# no passive-interface TenGigabitEthernet1/0/2
Core(config-router)# bfd all-interfaces                    ! 所有活跃 OSPF 接口启用 BFD 毫秒检测
Core(config-router)# area 10 stub no-summary               ! Totally Stubby：仅向 Area 10 下发默认路由
Core(config-router)# area 20 nssa no-summary               ! Totally NSSA：允许分支引入外部路由且精简骨干路由
Core(config-router)# area 10 range 10.10.0.0 255.255.0.0   ! ABR 域间汇总，屏蔽下游明细震荡
Core(config-router)# log-adjacency-changes detail
Core(config-router)# exit

! 接口下配置 BFD 计时器、P2P 网络类型与 MD5 认证（比在进程下配 network 更精准）
Core(config)# interface TenGigabitEthernet1/0/1
Core(config-if)# ip address 10.255.1.1 255.255.255.252
Core(config-if)# bfd interval 50 min_rx 50 multiplier 3    ! 150ms 故障收敛
Core(config-if)# ip ospf 1 area 0
Core(config-if)# ip ospf network point-to-point
Core(config-if)# ip ospf authentication message-digest
Core(config-if)# ip ospf message-digest-key 1 md5 OspfKey#2026
Core(config-if)# exit
```

### OSPF 特殊区域 LSA 放行对照表

| 区域类型 | 允许 LSA 1/2 | 允许 LSA 3 | 允许 LSA 4/5 | 允许 LSA 7 | 适用场景 |
| :--- | :---: | :---: | :---: | :---: | :--- |
| **Standard Area** | 是 | 是 | 是 | 否 | 骨干 Area 0 或需全量外部路由的枢纽区 |
| **Stub Area** | 是 | 是 | 否（ABR 注入默认 LSA 3） | 否 | 常规纯内网分支，无外部路由重分发 |
| **Totally Stubby** (`stub no-summary`) | 是 | 仅默认 | 否 | 否 | **最推荐的接入/分支区**，路由表最小 |
| **NSSA / Totally NSSA** | 是 | 是 / 仅默认 | 否 | 是（ABR 7 转 5） | 分支出口需 `redistribute static/bgp` 的场景 |

## 验证与排障命令清单

```cisco
! IP SLA / Track 与 PBR 核验
Router# show ip sla statistics 10                          ! 核对 RTT、成功/失败计数与 Return code
Router# show track 10                                      ! 查看当前 Up/Down 状态与变化历史
Router# show route-map RM-ISP-SPLIT                        ! 查看 PBR Policy routing matches 命中计数

! EIGRP 与 OSPF / BFD 核验
Router# show eigrp address-family ipv4 neighbors
Router# show eigrp address-family ipv4 topology            ! 核对 Successor 与 Feasible Successor (FD/RD)
Router# show ip ospf neighbor                              ! 正常应全为 FULL/-（P2P）或 FULL/DR
Router# show ip ospf interface brief                       ! 一眼核对 Area、Cost、网络类型与邻居数
Router# show ip ospf database summary                      ! 检查 LSA 数量与是否异常泛洪
Router# show bfd neighbors details                         ! 核对 BFD 状态 Up 及硬件卸载状态
```
