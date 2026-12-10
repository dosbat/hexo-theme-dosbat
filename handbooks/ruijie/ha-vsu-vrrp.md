## VSU 双机虚拟化架构与传统双核心方案对比

![锐捷 VSU 双机虚拟化与 BFD 双主检测园区架构](/manual-assets/diagrams/ruijie-vsu-campus.svg)

**VSU（Virtual Switching Unit，虚拟交换单元）** 是锐捷核心与汇聚交换机的招牌高可用技术（对应华为 CSS/iStack、H3C IRF、思科 VSS）。它将两台物理核心交换机通过专用万兆/百G **VSL（Virtual Switch Link）** 链路虚拟成**单一逻辑设备**：统一管理 IP、统一控制平面、统一路由表，并支持上下联**跨框 AggregatePort（LACP）**，彻底消除传统双核心下的 STP 阻塞口与冗余带宽浪费：

| 对比维度 | 锐捷 VSU 双机虚拟化 + 跨框 AP | 传统双核心 VRRP + MSTP |
| :--- | :--- | :--- |
| 控制与管理平面 | **单一逻辑设备**（1 个管理 IP、1 份配置文件） | 两台独立设备（配置双倍维护、易漂移不一致） |
| 链路带宽利用率 | **100% 双活负载分担**（无 STP 阻塞端口） | 存在约 50% 链路被 MSTP 阻塞或仅能按 VLAN 粗粒度分担 |
| 故障收敛耗时 | 链路/单核心宕机 **50~200ms 级 LACP 切流** | VRRP 默认约 3s（联动 BFD 可降至亚秒级），叠加 STP 收敛复杂 |
| 核心运维风险 | **VSL 全断引发双主脑裂**（必须强制部署 DAD 检测） | 两台控制平面物理隔离，软件升级可逐台滚动灰切 |
| 适用场景 | **绝大多数现代大中型园区网核心与汇聚层首选** | 金融强隔离要求（严禁共享控制平面）或跨厂商双核心异构组网 |

## VSU 标准化生产部署流程（含 VSL 冗余）

组建 VSU 前须确保两台设备**硬件型号一致、RGOS 版本与补丁完全一致、且 VSL 链路至少捆绑 2 条不同光模块/不同业务板卡的 10G/40G/100G 物理链路**，切勿仅插单条光纤：

```cisco
! ================= 核心交换机 1（规划为主核心 Master，Switch ID = 1） =================
switch virtual domain 100
 switch 1 priority 200
 switch 1 description Core-SW-Master
 exit

! 将 2 条万兆互联口绑定为 VSL 虚拟交换链路
vsl-port
 port-member interface TenGigabitEthernet 0/49
 port-member interface TenGigabitEthernet 0/50
 exit

write
! 切换为 VSU 虚拟模式（系统自动重启，端口编号自动转换为 1/0/x 格式）
switch convert mode virtual

! ================= 核心交换机 2（规划为备核心 Standby，Switch ID = 2） =================
switch virtual domain 100
 switch 2 priority 150
 switch 2 description Core-SW-Standby
 exit

vsl-port
 port-member interface TenGigabitEthernet 0/49
 port-member interface TenGigabitEthernet 0/50
 exit

write
switch convert mode virtual
```

> **上线先后顺序铁律**：执行 `switch convert mode virtual` 后，**先启动配置了高优先级（`priority 200`）的主核心 Switch 1**，待其完全启动完毕进入 Master 状态后再接入 VSL 光纤并启动 Switch 2，避免两台设备同时冷启竞选导致主备角色反转或配置覆盖。

## DAD 双主检测（BFD 与 AP-BFD）防脑裂配置

VSU 最大的隐患是 **VSL 所有物理链路同时中断**：此时 Standby 感知不到 Master 心跳会自动晋升为第二个 Master，全网瞬间出现两个 IP 与 MAC 完全相同的逻辑核心，导致 ARP 混乱与全网瘫痪。**生产环境严禁裸奔 VSU，必须配置 DAD（Dual-Active Detection）双主检测**，并在发生双主时自动将原 Standby 的全部业务口置入 `Recovery` 隔离态：

### 方案一：独立直连 BFD 双主检测（生产最推荐，零业务依赖）

```cisco
! 1. 两台核心各留 1 个直连三层电口/光口专跑 BFD 心跳（不配 IP，不加入 VLAN）
interface GigabitEthernet 1/0/48
 no switchport
 description VSU-DAD-BFD-Link
interface GigabitEthernet 2/0/48
 no switchport
 description VSU-DAD-BFD-Link

! 2. 开启 BFD DAD 并排除带外管理口（防止双主隔离后无法登录备机排障）
switch virtual domain 100
 dual-active detection bfd
 dual-active bfd interface GigabitEthernet 1/0/48
 dual-active bfd interface GigabitEthernet 2/0/48
 dual-active exclude interface GigabitEthernet 1/0/47
 dual-active exclude interface GigabitEthernet 2/0/47
```

### 方案二：AggregatePort（AP）复用聚合口检测（端口紧缺时补充）

```cisco
! 复用上联或下联跨框 LACP 聚合口作为辅助双主检测通道（无需额外拉线）
switch virtual domain 100
 dual-active detection aggregateport
 dual-active aggregateport interface AggregatePort 1
```

> **双主恢复机制说明**：触发 DAD 后，备机除 VSL 口与 `exclude` 保留口外的所有业务口均进入 `Recovery` 关闭状态，确保主核心继续平稳承载全网业务。待运维人员修复 VSL 光纤并恢复连通后，备机会**自动重启并重新以 Standby 角色并入 VSU 恢复转发**，切勿在未修好 VSL 前手工强开备机业务口！

## 传统双核心高可用：VRRP + MSTP + Track 联动

在无法组建 VSU 的异构设备或控制面强隔离场景，采用 **VRRP + MSTP 同主同备 + 上行口 Track 降权**组合。务必遵循**“MSTP 根桥与 VRRP Master 同在一台核心”**原则，否则二层流量会绕行两台核心间互联链路造成次优路径：

```cisco
! ================= 核心 A（VLAN 10 主网关 + MSTP Instance 1 主根） =================
interface VLAN 10
 ip address 10.10.10.252 255.255.255.0
 vrrp 10 ip 10.10.10.254
 vrrp 10 priority 120
 ! 开启抢占并设 30s 延迟，避免核心重启路由未收敛完成就过早抢主丢包
 vrrp 10 preempt-mode delay 30
 ! 联动上行出口接口或 Track 对象：上行中断则优先级减 30（120->90 < 备机 100），秒切备核心
 vrrp 10 track GigabitEthernet 0/24 30

! ================= 核心 B（VLAN 10 备网关，同时可兼任 VLAN 20 主网关） =================
interface VLAN 10
 ip address 10.10.10.253 255.255.255.0
 vrrp 10 ip 10.10.10.254
 vrrp 10 priority 100
```

## 高可用状态核验与故障自检命令

```cisco
! 检查 VSU 成员角色、拓扑状态、VSL 链路负载及冗余就绪度
show switch virtual
show switch virtual role
show switch virtual link
show switch virtual link port

! 检查 BFD / AP 双主检测是否正常激活（确认 Status 为 Up / Active）
show switch virtual dual-active summary
show switch virtual dual-active bfd

! 传统双核心 VRRP 状态核验
show vrrp brief
show vrrp 10
```
