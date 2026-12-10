## RGOS 排障决策树与高频报错日志速查矩阵

![锐捷 RGOS 排障决策树与 RLDP/NFPP/VSU 诊断流程](/manual-assets/diagrams/ruijie-troubleshooting-flow.svg)

面对园区断网、丢包或核心告警，切忌盲目重启设备抹掉现场日志。应第一时间执行 **`show logging`**、**`show cpu`**、**`show interface status`** 锁定故障归类，再按以下 RGOS 高频 syslog 速查矩阵进入对应 SOP：

| 高频 Syslog 关键字 | 故障根因本质 | 第一排查命令 | 核心处置动作 |
| :--- | :--- | :--- | :--- |
| `%RLDP-4-LOOP_DETECTED` | 端口下联出现二层自环或跨口环路，端口被自动 `err-disabled` | `show rldp` | **先物理拆环** → 再执行 `rldp reset` 恢复 |
| `%NFPP_ARP_GUARD-4-DOS_DETECTED` | 某 MAC/IP 发送 ARP/DHCP 速率超阈值被硬件隔离 | `show nfpp arp-guard hosts` | 区分病毒攻击与上联/宿主机误报 → 处置后 `clear nfpp` |
| `%VSU-4-DAD_DETECTED` | VSL 链路全断触发双主冲突，Standby 业务口进入 Recovery 隔离 | `show switch virtual link` | **先修复 VSL 光纤/光模块** → 备机自动重启回归 |
| `%OSPF-5-ADJCHG` | OSPF 邻居从 `Full` 跌落或卡在 `ExStart`/`Init` | `show ip ospf neighbor` | 查 MTU 一致性、Area/认证、光衰闪断或 BFD 超时 |
| `%LINK-3-UPDOWN` | 物理链路频繁震荡（Up/Down 翻动） | `show int transceiver diagnosis` | 查光衰（Rx 功率）、光纤弯折、单多模混插与双工错配 |
| `%AGGREGATEPORT-4-MEMBER_DOWN` | 聚合口（AP）成员物理断链或 LACP 协商超时离组 | `show lacp summary` | 检查成员口速率/双工/VLAN 一致性及对端 LACP 状态 |

## 高频核心故障标准化处置 SOP

### 1. `%RLDP-4-LOOP_DETECTED` 环路关口排查与安全恢复

当接入交换机上报 `%RLDP-4-LOOP_DETECTED: The port GigabitEthernet 0/12 is looped, action: shutdown-port` 时：
1. 执行 `show rldp` 确认具体被关闭端口、所属 VLAN 与最后检测时间戳。
2. 通知现场顺线排查对应信息点：**常见元凶为工位私接 5 口傻瓜交换机首尾互插、IP 电话双网口回环或配线架跳线误插**。
3. **严禁未拆环就直接执行 `rldp reset` 或 `shutdown / no shutdown`**（否则数秒内再次触发环路广播风暴冲击全网）。确认物理环路已拔除后，执行接口级恢复：

```cisco
show rldp
show interfaces status err-disabled
! 物理拆环完毕后恢复端口
Ruijie# rldp reset
! 若仅需查看端口是否仍有异常广播增长
show interfaces GigabitEthernet 0/12 counters
```

### 2. `%NFPP_ARP_GUARD-4-DOS_DETECTED` 泛洪与误隔离鉴别

1. 执行 `show nfpp arp-guard hosts` 与 `show nfpp log buffer`，读取被隔离的 `MAC 地址`、`VLAN` 与 `接入物理口`。
2. **判断真攻击还是误触发**：若定位端口是普通终端口，立即结合 `show arp` 与 DHCP 租约找到该主机断网杀毒；若定位端口是**下联汇聚口、无线 AP 口或虚拟化宿主机口**，则属于多终端聚合引发的误触发，须立即在该端口执行 `no nfpp arp-guard enable` 放行并解除现有硬件隔离表项：

```cisco
show nfpp arp-guard hosts
show mac-address-table address aabb.ccdd.eeff
! 解除误隔离表项（病毒主机须先拔网线再清表）
Ruijie# clear nfpp arp-guard hosts
```

### 3. `%VSU-4-DAD_DETECTED` 双主冲突应急准则

触发 DAD 后，Master 继续正常转发全网业务，原 Standby 会自动关闭除 VSL 与 `exclude` 管理口外的全部业务口以阻止脑裂。**黄金处置原则**：
- 切勿盲目断电重启 Master，也严禁手工去强行 `no shutdown` Standby 的隔离业务口。
- 通过带外管理口或 Console 登录两台核心，执行 `show switch virtual link` 与 `show interfaces transceiver diagnosis` 定位断裂的 VSL 光纤或损坏的光模块。
- 更换故障光纤/模块恢复 VSL 连通后，Standby 检测到双主恢复会自动重启并重新同步配置回到热备状态，再复核 `show switch virtual` 与 `show switch virtual dual-active summary`。

### 4. `%OSPF-5-ADJCHG` 邻接震荡与 `%LINK-3-UPDOWN` 光衰/双工排错

- **OSPF 卡 `EXSTART/EXCHANGE`**：90% 是两端三层接口 **MTU 不一致**（如一端改了巨帧或跨厂商默认 MTU 差异），通过 `show ip ospf interface` 核对并统一两端 `ip mtu 1500`（极端兼容可临时加 `ip ospf mtu-ignore`）。
- **光模块收光功率异常（光衰）**：千兆/万兆单模光模块正常收光（Rx Power）一般应在 **`-3 dBm` ~ `-15 dBm`** 之间；若低于 `-20 dBm` 接近接收灵敏度下限，即使链路勉强 `UP` 也会伴随海量 CRC 错包、AP 成员反复离组与 OSPF Hello 丢包。
- **双工/速率错配**：一端强配 `speed 1000 / duplex full` 而另一端自协商，会导致海量 `CRC / Late Collisions / Input Errors`，生产应统一保持两端均为自协商或两端同时强制速率双工。

```cisco
! 检查光模块发光/收光功率、温度与电压（排光衰与假光模块最直接手段）
show interfaces TenGigabitEthernet 1/0/49 transceiver diagnosis

! 检查接口错包（CRC / Input errors / Drops）及速率双工协商状态
show interfaces GigabitEthernet 0/24
show interfaces counters errors
```

### 5. `%AGGREGATEPORT-4-MEMBER_DOWN` 聚合口成员离组排查

跨框或双链 AggregatePort 若出现单条成员口频繁踢出离组（状态由 `BNDL` 变为 `DOWN` 或 `SUSP`），常引发部分哈希流突然断流或单链打满：
- **参数不一致导致挂起（`Suspended`）**：检查成员口物理速率、双工模式、Trunk 允许 VLAN 列表是否与聚合口一致；LACP 模式下确认对端端口不是 `mode on` 静态模式。
- **LACPDU 超时离组**：常见于光衰引发间歇丢包，或对端交换机 CPU 飙高来不及回复 LACP 心跳，结合光功率诊断与 `show lacp counters` 即可迅速锁定。

```cisco
! 检查 AP 聚合口成员状态（确认所有成员均处于 BNDL / P 活跃转发态）
show aggregatePort summary
show lacp summary 1
show lacp counters 1

! 核对 OSPF 邻接卡死细节（MTU/Area/认证/Hello-Dead 计时器）
show ip ospf neighbor
show ip ospf interface GigabitEthernet 0/24
```

## CPU 冲高排查与 `monitor session`（SPAN / RSPAN）抓包

当交换机出现 CLI 响应卡顿、Ping 网关高延迟或路由协议震荡时，需立刻定位 CPU 飙升元凶，必要时通过硬件 SPAN（本地镜像）或 RSPAN（跨交换机远端镜像）将原始流量引至 Wireshark 深度解码：

```cisco
! 1. 查看 5 秒/1 分钟/5 分钟 CPU 负载与高占用进程 Top 列表
show cpu
show processes cpu sorted

! 2. 查看 CPP（CPU 保护策略）各协议队列上送速率与丢包（快速识别 ARP/广播/未知组播/SNMP 冲击）
show cpu-protect

! 3. 本地 SPAN 端口镜像（将故障口 Gi0/12 双向流量镜像至接笔记本 Wireshark 的 Gi0/24）
monitor session 1 source interface GigabitEthernet 0/12 both
monitor session 1 destination interface GigabitEthernet 0/24 switch

! 4. 跨设备 RSPAN 远端镜像示例（需先创建专用 remote-span VLAN 900 并经 Trunk 透传至核心）
vlan 900
 remote-span
 exit
monitor session 2 source interface GigabitEthernet 0/12 both
monitor session 2 destination remote vlan 900 reflector-port GigabitEthernet 0/23

! 验证当前镜像会话状态
show monitor session 1

! 【抓包结束必做】排障完毕立刻删除镜像配置，防止长期大流量镜像压垮交换机背板或目的口！
no monitor session 1
no monitor session 2
```

## 生产故障应急收尾 Checklist

1. **变更防失联**：远程修改核心路由、ACL、VSU 或防火墙策略前，永远先执行 `reload in 15`，验证业务与管理均通畅后再立即执行 `reload cancel`。
2. **指标归零复核**：故障恢复后检查 `show cpu` 回落至 `< 30%`、`show logging` 无新增告警、`show interfaces counters errors` 错包计数停止增长、`show interfaces transceiver diagnosis` 光功率位于正常区间。
3. **清理临时配置并落盘**：确认无临时 `debug`、`monitor session` 镜像或测试用放通 ACL 残留，最后执行 `write` 并备份配置至 TFTP 服务器留档。
