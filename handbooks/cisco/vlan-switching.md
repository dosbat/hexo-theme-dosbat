## VLAN 规划、Trunk 规范与 Native VLAN 安全

思科交换机二层接口以 **Access** 与 **Trunk** 为核心（不像华为/华三有 Hybrid 端口）。生产规范中必须关闭 DTP 动态协商、显式裁剪 Trunk 允许列表，并避免默认 VLAN 1 承载任何业务或 Native 流量：

- **禁止业务使用 VLAN 1**：VLAN 1 是 CDP、LLDP、VTP、PAgP、DTP 等控制协议默认载体；生产应将所有接入端口划入明确业务 VLAN，并将未使用端口划入黑洞 VLAN（如 VLAN 999）并 `shutdown`。
- **Trunk 必须显式限制允许 VLAN + 统一 Native VLAN**：两边 Native VLAN 不一致会触发 `%CDP-4-NATIVE_VLAN_MISMATCH` 告警，甚至引发 **VLAN Hopping 跨网段串流**。推荐全局开启 `vlan dot1q tag native`，强制给 Native VLAN 也打上 802.1Q Tag。
- **VTP 务必设为 `transparent` 或 `off`**：切忌保留默认 `vtp mode server`！一台带着更高 Revision Number 的旧交换机接入现网，会在秒级覆盖清空全网 VLAN 数据库导致灾难性全网中断。

```cisco
! === IOS-XE 全局安全规范与 VLAN / Trunk 模板 ===
Switch(config)# vtp mode off                               ! 或 transparent，杜绝 VTP 误同步灾难
Switch(config)# vlan dot1q tag native                      ! 强制 Native VLAN 也打 Tag 防 VLAN 跳跃
Switch(config)# vlan 10
Switch(config-vlan)# name CORP-OFFICE
Switch(config-vlan)# vlan 20
Switch(config-vlan)# name SERVER-APP
Switch(config-vlan)# vlan 999
Switch(config-vlan)# name BLACKHOLE-UNUSED
Switch(config-vlan)# exit

! 接入终端端口标准配置（关闭 DTP 协商 + 开启边缘快转）
Switch(config)# interface range GigabitEthernet1/0/1 - 24
Switch(config-if-range)# switchport mode access
Switch(config-if-range)# switchport access vlan 10
Switch(config-if-range)# switchport voice vlan 110         ! 若挂接 IP 话机，独立语音 VLAN
Switch(config-if-range)# switchport nonegotiate            ! 关闭 DTP，防伪造 Trunk 攻击
Switch(config-if-range)# spanning-tree portfast
Switch(config-if-range)# spanning-tree bpduguard enable
Switch(config-if-range)# exit

! 交换机互联 Trunk 口（显式放行 VLAN，后续新增必须用 add 关键字！）
Switch(config)# interface TenGigabitEthernet1/1/1
Switch(config-if)# switchport mode trunk
Switch(config-if)# switchport trunk native vlan 999
Switch(config-if)# switchport trunk allowed vlan 10,20,110
Switch(config-if)# switchport nonegotiate
Switch(config-if)# exit
```

> **运维头号“删库级”误操作**：在已有 Trunk 接口上新增 VLAN 30 时，**绝对必须写 `switchport trunk allowed vlan add 30`**！如果漏掉 `add`，会直接覆盖掉原有的 `10,20,110`，瞬间切断整栋楼所有既有 VLAN 业务！

## EtherChannel（Port-Channel）聚合与 LACP 实战

思科将链路聚合称为 **EtherChannel / Port-Channel**，支持三种模式：

| 模式关键字 | 协商协议 | 生产推荐度 | 关键说明 |
| :--- | :--- | :--- | :--- |
| `active` / `passive` | **LACP (IEEE 802.3ad)** | **强烈推荐**（两端均配 `active`） | 跨厂商互通，能自动检测单向光纤故障与错接对端，防止成环 |
| `desirable` / `auto` | PAgP（思科私有） | 不推荐 | 仅限思科互联，无法对接服务器 Bond4 或异厂商设备 |
| `on` | 静态强制聚合（无协商） | 谨慎使用 | 不发协商报文，一旦对端未配聚合或单根光纤接错必成二层环路 |

```cisco
! === IOS-XE LACP EtherChannel + 负载均衡调优 ===
! 全局哈希算法：默认仅 src-mac，三层网关出口极易单链跑满，务必改为五元组/四元组哈希
Switch(config)# port-channel load-balance src-dst-mixed-ip-port

Switch(config)# interface range TenGigabitEthernet1/1/1 - 2
Switch(config-if-range)# description UPLINK-TO-CORE-PO10
Switch(config-if-range)# switchport mode trunk
Switch(config-if-range)# switchport trunk native vlan 999
Switch(config-if-range)# switchport trunk allowed vlan 10,20,110
Switch(config-if-range)# channel-protocol lacp
Switch(config-if-range)# channel-group 10 mode active      ! NX-OS 须先 feature lacp，且建议加 force
Switch(config-if-range)# lacp rate fast                    ! 1s 发包 / 3s 超时，替代默认 30s/90s
Switch(config-if-range)# no shutdown
Switch(config-if-range)# exit

! 聚合逻辑口统一二次核验（成员口配置须严格一致，否则成员口处于 I-Individual 或 s-Suspended）
Switch(config)# interface Port-channel10
Switch(config-if)# switchport mode trunk
Switch(config-if)# switchport trunk native vlan 999
Switch(config-if)# switchport trunk allowed vlan 10,20,110
Switch(config-if)# exit
```

## Rapid-PVST+ 与 MST 生成树调优与防环加固

Catalyst 默认运行 **Rapid-PVST+**（每个 VLAN 一棵 RSTP 树，配置简单且原生支持单 VLAN 流量分担，但超过 128 个 VLAN 时 CPU 开销显著上升）；对接华为/华三或超大 VLAN 园区应切换为 **MST（IEEE 802.1s）**（将数百个 VLAN 映射到 2 个实例分别以 Core-A/Core-B 为根桥）。

### 思科生成树四大护法 + UDLD + 风暴抑制

1. **PortFast + BPDU Guard（接入端必配）**：接入端口跳过 30s Listening/Learning 瞬间转发（防 DHCP 超时）；一旦下联有人私接交换机或把网线回环插入墙口收到 BPDU，立刻将端口置为 `err-disabled` 止血。
2. **Root Guard（汇聚/核心下联口必配）**：防止下游误接优先级更低的交换机抢占全网根桥引发拓扑震荡；收到更优 BPDU 时仅将接口置为 `root-inconsistent`（阻塞），故障消除后自动恢复。
3. **Loop Guard（非指定端口/上行光纤口）**：当光纤单向收发故障导致 Alternate/Root 端口收不到上游 BPDU 时，阻止其错误转为 Forwarding 成环，而是置为 `loop-inconsistent`。
4. **UDLD Aggressive（光纤互联必配）**：检测光纤单通（Tx 断或 Rx 断），在 `aggressive` 模式下连续 8 次探测失败即自动 `err-disable` 关闭单通链路。

```cisco
! === 核心交换机 Rapid-PVST+ 根桥固定 + 全局防环加固 ===
Core-A(config)# spanning-tree mode rapid-pvst
Core-A(config)# spanning-tree vlan 10,20 root primary      ! 自动设为 24576（或更低），确保主根
Core-A(config)# spanning-tree vlan 30,40 root secondary    ! 设为 28672，做备份根实现分担
Core-A(config)# spanning-tree portfast edge bpduguard default
Core-A(config)# spanning-tree loopguard default            ! 全局保护非边缘口防单向链路成环
Core-A(config)# udld aggressive                            ! 光纤单向链路主动检测与熔断

! 核心下联接入/未知区域的 Trunk 接口部署 Root Guard（注意与 Loop Guard 互斥）
Core-A(config)# interface Port-channel20
Core-A(config-if)# spanning-tree guard root
Core-A(config-if)# exit

! 接入端口部署广播/组播风暴抑制（防止二层泛洪打死核心 CPU）
Access(config)# interface range GigabitEthernet1/0/1 - 24
Access(config-if-range)# storm-control broadcast level 10.00 5.00
Access(config-if-range)# storm-control multicast level 15.00 8.00
Access(config-if-range)# storm-control action trap         ! 高危园区可改为 shutdown
Access(config-if-range)# exit

! 开启 Errdisable 自动恢复（默认 300 秒后尝试拉起，避免半夜人工逐个 shut/no shut）
Access(config)# errdisable recovery cause bpduguard
Access(config)# errdisable recovery cause udld
Access(config)# errdisable recovery cause psecure-violation
Access(config)# errdisable recovery cause storm-control
Access(config)# errdisable recovery interval 300
```

## 排障与核验命令清单

```cisco
! VLAN 与 Trunk 核验
Switch# show vlan brief
Switch# show interfaces trunk                              ! 核对 Native VLAN、放行列表与 STP 转发态

! EtherChannel 聚合排错（重点看 Flags: P=已入组, I=独立未聚合, s=挂起, D=Down）
Switch# show etherchannel summary
Switch# show lacp neighbor                                 ! 核对对端 System-ID、速率与 LACP 标志位
Switch# show etherchannel load-balance

! 生成树、UDLD 与 Errdisable 诊断
Switch# show spanning-tree summary                         ! 核对全局模式、PortFast/BPDU Guard/Loop Guard
Switch# show spanning-tree vlan 10 detail | include ieee|topology|from
Switch# show spanning-tree inconsistentports               ! 一眼定位 Root/Loop Guard 拦截的异常口
Switch# show udld neighbors
Switch# show interfaces status err-disabled                ! 列出全部被安全策略熔断的端口及原因
Switch# show errdisable recovery                           ! 核对自动恢复倒计时
```
