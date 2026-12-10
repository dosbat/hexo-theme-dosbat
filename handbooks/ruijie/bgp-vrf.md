## BGP 邻接建立与生产基础模板

在企业多运营商 BGP 接入、数据中心叶脊（Spine-Leaf）互联或广域网专线骨干场景中，BGP 依靠 TCP `179` 端口传递可控策略的路径属性。在锐捷 RGOS 上配置 BGP 须明确区分 **eBGP**（直连接口互联、防环靠 `AS_PATH`）与 **iBGP**（建议用 `Loopback 0` 互联配合 IGP 可达，并配置 `next-hop-self` 与路由反射器 RR 消除全互联瓶颈）：

```cisco
router bgp 65001
 bgp router-id 10.255.0.1
 bgp log-neighbor-changes
 bgp graceful-restart

 ! 1. eBGP 运营商对等体（直连接口 + MD5 密码 + BFD 毫秒级检测 + 最大前缀防护防路由表打爆）
 neighbor 202.96.1.1 remote-as 4134
 neighbor 202.96.1.1 description ISP-Telecom-eBGP
 neighbor 202.96.1.1 password 0 Bgp#Telecom2026
 neighbor 202.96.1.1 fall-over bfd
 neighbor 202.96.1.1 maximum-prefix 500000 80 warning-only

 ! 2. iBGP 内部核心对等体（Loopback 建立 + 下一跳改自身 + 传递团体属性）
 neighbor 10.255.0.2 remote-as 65001
 neighbor 10.255.0.2 description Core-B-iBGP
 neighbor 10.255.0.2 update-source Loopback 0
 neighbor 10.255.0.2 next-hop-self
 neighbor 10.255.0.2 send-community both

 address-family ipv4 unicast
  ! 精确宣告自有公网段（须确保本地路由表存在完全匹配的路由，常配黑洞静态路由稳定宣告）
  network 203.0.113.0 mask 255.255.255.0
  neighbor 202.96.1.1 activate
  neighbor 10.255.0.2 activate
 exit-address-family

! 配合指向 Null0 的黑洞聚合路由，防止子网抖动导致公网 BGP 路由频繁撤回（Flapping）
ip route 203.0.113.0 255.255.255.0 Null0
```

> **eBGP 多跳与安全避坑**：当 eBGP 通过对端 Loopback 建立连接时，因默认 TTL=1 会导致无法建邻，必须配置 `neighbor <IP> ebgp-multihop 2`；而直连公网 eBGP 建议保持默认 TTL=1 或启用 GTSM（`ttl-security hops 1`）防范伪造 BGP 报文攻击。

## BGP 核心选路属性与 Prefix-List / Route-Map 调优

BGP 默认遵循严格的 13 条选路原则，生产中高频可控的 4 大属性分工明确：

| BGP 选路属性 | 生效范围 | 影响流量方向 | 优选原则 | 典型应用场景 |
| :--- | :--- | :--- | :--- | :--- |
| **Weight（权重）** | 仅本路由器局部有效（不传递） | **出向（Outbound）** | 越大越优（默认本地 `32768`，学到 `0`） | 单台双出口路由器快速指定主出链路 |
| **Local-Preference** | 整个本 AS 内所有 iBGP 同步 | **出向（Outbound）** | 越大越优（默认 `100`） | **企业多出口控制全网出站首选主运营商** |
| **AS-Path Prepend** | 跨 AS 传播给全网公网 | **入向（Inbound）** | 路径越短越优 | **双线接入时在备用运营商方向拉长 AS 路径，引导外部回程走主线** |
| **MED（Metric）** | 仅在相邻两个 AS 间传递 | **入向（Inbound）** | 越小越优（默认 `0`） | 同一个运营商有两条互联链路时，指导对方优先选主链路 |

### 双运营商出口主备选路实战配置（电信主、联通备）

```cisco
! 1. 定义前缀列表，严格限定只向外宣告本企业公网段（严防成为免费中转 AS！）
ip prefix-list PL-OWN-PUB seq 10 permit 203.0.113.0/24
! 仅接收默认路由与国内汇总前缀，过滤异常超长掩码
ip prefix-list PL-DEFAULT seq 10 permit 0.0.0.0/0

! 2. 电信入向策略：调高 Local-Preference=200，引导全网出站首选电信
route-map RM-CT-IN permit 10
 match ip address prefix-list PL-DEFAULT
 set local-preference 200

! 3. 电信出向策略：仅放行自有公网段，不做路径拉长
route-map RM-CT-OUT permit 10
 match ip address prefix-list PL-OWN-PUB

! 4. 联通入向策略：较低 Local-Preference=100 作为热备
route-map RM-CU-IN permit 10
 match ip address prefix-list PL-DEFAULT
 set local-preference 100

! 5. 联通出向策略：对自有公网段重复追加 3 次本 AS 号，降低外部回程选路优先级
route-map RM-CU-OUT permit 10
 match ip address prefix-list PL-OWN-PUB
 set as-path prepend 65001 65001 65001

! 6. 在 BGP 地址族下挂载策略（变更后执行 soft reset 无感生效）
router bgp 65001
 address-family ipv4 unicast
  neighbor 202.96.1.1 route-map RM-CT-IN in
  neighbor 202.96.1.1 route-map RM-CT-OUT out
  neighbor 218.104.1.1 route-map RM-CU-IN in
  neighbor 218.104.1.1 route-map RM-CU-OUT out
 exit-address-family
```

> **防中转（No-Transit）铁律**：企业双线接入两家运营商时，**出方向（`out`）必须绑定仅包含自有公网段的 `prefix-list`**！一旦忘记过滤，本企业会把从电信学到的全网路由反向宣告给联通，瞬间把自家窄带宽出口变成两家运营商的免费骨干中转通道，几秒内打爆链路与设备 CPU。

## VRF 多业务路由隔离与跨域互访实战

在医院（内外网/医保网）、校园（办公/安防监控/一卡通）或金融多租户园区中，单台核心交换机可通过 **VRF（Virtual Routing and Forwarding，VRF-Lite）** 虚拟出多张完全隔离的独立路由表与转发表，替代高昂的物理多套硬件组网：

```cisco
! 1. 定义独立 VRF 实例并分配唯一的 RD 与导入/导出 RT（Route-Target）
ip vrf OFFICE
 rd 65001:10
 route-target export 65001:10
 route-target import 65001:10
 route-target import 65001:99    ! 导入共享服务区路由

ip vrf VIDEO
 rd 65001:20
 route-target export 65001:20
 route-target import 65001:20

ip vrf SHARED
 rd 65001:99
 route-target export 65001:99
 route-target import 65001:10    ! 允许办公网与共享区双向互访，但与视频网完全隔离

! 2. 将三层 SVI 接口绑定至对应 VRF（注意：绑定动作会清除接口原有 IP，须随后重配 IP！）
interface VLAN 10
 ip vrf forwarding OFFICE
 ip address 10.10.10.254 255.255.255.0

interface VLAN 20
 ip vrf forwarding VIDEO
 ip address 10.10.20.254 255.255.255.0

! 3. 在各 VRF 内独立运行静态路由或 BGP/OSPF，并通过 MP-BGP 实现受控路由泄漏
ip route vrf OFFICE 0.0.0.0 0.0.0.0 10.0.10.1
ip route vrf VIDEO 0.0.0.0 0.0.0.0 10.0.20.1

router bgp 65001
 address-family ipv4 vrf OFFICE
  redistribute connected
  redistribute static
 exit-address-family
 address-family ipv4 vrf SHARED
  redistribute connected
 exit-address-family
```

> **VRF 线上操作避坑**：对已有业务的接口执行 `ip vrf forwarding <VRF>` 时，RGOS 会**立即擦除该接口上的 IP 地址**并提示 `% Interface IP address removed`，必须在维护窗口紧跟重新配置 `ip address`；同时排查 VRF 内连通性时，普通 `ping` 走全局表，务必使用 **`ping vrf OFFICE <目标IP>`**！

## BGP 与 VRF 核心运维校验命令

```cisco
! 查看 BGP 邻居摘要状态（确认 State/PfxRcd 显示接收到的路由前缀数而非 Active/Idle）
show ip bgp summary
show ip bgp neighbors 202.96.1.1 advertised-routes
show ip bgp neighbors 202.96.1.1 received-routes

! 策略修改后执行无中断软刷新（严禁直接 clear ip bgp * 导致全网断流！）
clear ip bgp 202.96.1.1 soft in
clear ip bgp 202.96.1.1 soft out

! 查看 VRF 绑定关系、各实例独立路由表与 VRF 连通性测试
show ip vrf detail
show ip route vrf OFFICE
ping vrf OFFICE 10.10.99.10
```
