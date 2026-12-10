## 静态路由联动 RNS / Track 与 BFD 毫秒级切换

园区双运营商出口（如主用电信、备用联通）仅配置普通浮动静态路由存在致命缺陷：当中间光猫/传输设备不断电但公网链路已黑洞中断时，出口物理端口仍保持 `UP`，主路由不会失效导致业务持续黑洞。锐捷 RGOS 提供 **RNS（Ruijie Network Sensor）+ Track** 端到端探活与 **BFD** 毫秒级链路检测两种联动方案：

| 联动方案 | 检测周期与切换耗时 | 适用场景 | 核心优势与局限 |
| :--- | :--- | :--- | :--- |
| **RNS + Track** | 秒级（典型 `5s × 2 = 10s`） | **运营商互联网出口、跨三层非直连探测** | 无需对端配合，支持 ICMP/DNS/TCP 探测；切换速度为秒级 |
| **静态路由 + BFD** | **毫秒级（如 `50ms × 3 = 150ms`）** | 专线点对点互联、核心交换机与防火墙直连 | 硬件级亚秒收敛；要求链路两端均启用 BFD 协商 |

### RNS + Track 联动双线静态默认路由模板

```cisco
! 1. 定义 RNS 探测实例：绑定指定出接口与下一跳，避免探测包误走备用路由
ip rns 1
 icmp-echo 223.5.5.5 out-interface GigabitEthernet 0/1 next-hop 113.108.1.1
 frequency 5000
 timeout 2000
 exit
ip rns schedule 1 life forever start-time now

! 2. 创建 Track 绑定 RNS 1，并设置防抖延迟（避免单次丢包引发路由频繁震荡）
track 1 rns 1
 delay down 10 up 15
 exit

! 3. 配置主用路由联动 Track 1 + 备用高管理距离（AD=100）浮动路由
ip route 0.0.0.0 0.0.0.0 GigabitEthernet 0/1 113.108.1.1 track 1
ip route 0.0.0.0 0.0.0.0 GigabitEthernet 0/2 218.104.1.1 100
```

### 静态路由与 BFD 毫秒级联动配置

```cisco
! 在互联物理口开启 BFD 参数（50ms 发送间隔，3 次超时即 150ms 触发倒换）
interface GigabitEthernet 0/3
 no switchport
 ip address 10.0.12.1 255.255.255.252
 bfd interval 50 min_rx 50 multiplier 3
 no bfd echo

! 绑定静态路由至 BFD 会话（对端设备须配相同 BFD 对等检测）
ip route static bfd GigabitEthernet 0/3 10.0.12.2
ip route 172.16.0.0 255.255.0.0 GigabitEthernet 0/3 10.0.12.2
```

## PBR 策略路由实现多业务分流选路

当园区需要让**办公网段走电信专线、访客无线走联通宽带**，且任一出口故障时能自动逃生回退到另一条出口，必须结合 `ACL + Route-Map + Track` 部署入方向 PBR（Policy-Based Routing）：

```cisco
! 1. 匹配需分流的业务网段（严禁匹配内网互访流量！务必先 deny 内网网段）
ip access-list extended ACL-PBR-OFFICE
 10 deny ip 10.10.0.0 0.0.255.255 10.0.0.0 0.255.255.255
 20 deny ip 10.10.0.0 0.0.255.255 172.16.0.0 0.15.255.255
 30 permit ip 10.10.10.0 0.0.0.255 any

ip access-list extended ACL-PBR-GUEST
 10 deny ip 10.10.30.0 0.0.0.255 10.0.0.0 0.255.255.255
 20 permit ip 10.10.30.0 0.0.0.255 any

! 2. 编写 Route-Map 并使用 verify-availability 联动 Track（Track Down 时自动回退路由表）
route-map PBR-DUAL-ISP permit 10
 match ip address ACL-PBR-OFFICE
 set ip next-hop verify-availability 113.108.1.1 1 track 1

route-map PBR-DUAL-ISP permit 20
 match ip address ACL-PBR-GUEST
 set ip next-hop verify-availability 218.104.1.1 1 track 2

! 3. 在内网流量进入网关的入接口应用策略路由
interface VLAN 10
 ip policy route-map PBR-DUAL-ISP
interface VLAN 30
 ip policy route-map PBR-DUAL-ISP
```

> **PBR 头号生产事故**：PBR 的优先级**高于普通路由表**！如果在 ACL 中直接写 `permit ip 10.10.10.0 0.0.0.255 any` 而未先 `deny` 内部其他网段，会导致办公区访问内网服务器或无线网段的流量全部被强行丢给外网下一跳，造成内网全断。

## OSPF 多区域设计、路由汇总、特殊区域与安全认证

中大型园区或企业内网部署 OSPF 时，核心原则是：**固定 Router-ID、骨干 Area 0 居中、边缘接入划为 Stub/NSSA 减少 LSA 泛洪、ABR/ASBR 强制汇总、全网静音被动接口并启用 MD5 认证与 BFD 联动**：

```cisco
! 1. 创建稳定 Loopback0 作为 OSPF Router-ID
interface Loopback 0
 ip address 10.255.0.1 255.255.255.255

! 2. 互联三层口配置点对点网络类型（免 DR/BDR 选举加速收敛）、MD5 认证与 BFD
interface AggregatePort 1
 no switchport
 ip address 10.0.0.1 255.255.255.252
 ip ospf network point-to-point
 ip ospf authentication message-digest
 ip ospf message-digest-key 1 md5 0 Ospf#AuthKey2026
 bfd interval 50 min_rx 50 multiplier 3
 ip ospf bfd

! 3. 核心 ABR OSPF 进程完整生产模板
router ospf 10
 router-id 10.255.0.1
 auto-cost reference-bandwidth 100000
 ! 默认静默所有业务网关接口，禁止向用户网段发 Hello 包，仅放行设备互联口
 passive-interface default
 no passive-interface AggregatePort 1
 no passive-interface AggregatePort 2

 ! 精准宣告网段（反掩码匹配）
 network 10.255.0.1 0.0.0.0 area 0
 network 10.0.0.0 0.0.0.3 area 0
 network 10.10.0.0 0.0.255.255 area 1

 ! 在 ABR 上对 Area 1 执行域间汇总，隐藏内部明细震荡
 area 1 range 10.10.0.0 255.255.0.0
 ! 将边缘分支 Area 1 设为 Totally Stub（屏蔽 3/4/5 类 LSA，仅下发一条默认路由）
 area 1 stub no-summary

 ! 若需引入外部路由，在 ASBR 上做外部汇总与 NSSA 区域隔离
 summary-address 172.16.0.0 255.255.0.0
```

> **参考带宽陷阱**：RGOS OSPF 默认参考带宽仍为 `100 Mbps`，导致千兆、万兆、四万兆链路的 Cost 全被算成 `1`，从而产生次优路径。全网所有 OSPF 路由器必须统一配置 **`auto-cost reference-bandwidth 100000`**（100G 基准），否则会产生选路偏差。

## 路由排错与状态核验命令

```cisco
! 核对 RNS 探测结果、Track 状态与 BFD 会话是否 Up
show ip rns statistics
show track
show bfd neighbors details

! 核对 PBR 策略命中计数与路由表生效条目
show route-map PBR-DUAL-ISP
show ip route

! 核对 OSPF 邻接状态（Full）、LSDB 数据库与接口认证/网络类型
show ip ospf neighbor
show ip ospf interface brief
show ip ospf database
```
