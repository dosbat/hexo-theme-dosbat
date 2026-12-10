## VLAN 与 Trunk 端口安全规划

在锐捷园区交换机上，所有端口默认属于 `VLAN 1`。生产环境严禁直接将 `VLAN 1` 用作业务网段或 Trunk 默认 `Native VLAN`，应规划专用的业务 VLAN、管理 VLAN（如 `VLAN 99`）与黑洞原生 VLAN（如 `VLAN 999`），同时精确修剪 Trunk 允许通过的 VLAN 列表以收缩广播域：

```cisco
! 1. 批量创建业务与管理 VLAN 并规范命名
vlan range 10,20,30,99,999
vlan 10
 name Office-Data
vlan 20
 name Voice-Phone
vlan 30
 name WiFi-Guest
vlan 99
 name Device-Mgmt
vlan 999
 name Unused-Native

! 2. 终端接入 Access 端口标准配置
interface range GigabitEthernet 0/1-20
 switchport mode access
 switchport access vlan 10
 description Access-Office-PC

! 3. 交换机级联 Trunk 端口标准配置（移除 VLAN 1 并变更 Native VLAN）
interface GigabitEthernet 0/24
 switchport mode trunk
 switchport trunk native vlan 999
 switchport trunk allowed vlan remove 1-4094
 switchport trunk allowed vlan add 10,20,30,99
 description Uplink-To-AggSW
```

> **RGOS Trunk 语法细节**：在锐捷 RGOS 上，新建 Trunk 默认放行 `1-4094` 所有 VLAN。使用 `switchport trunk allowed vlan only 10,20,30,99` 或先 `remove` 再 `add` 可精准裁剪，切记**不能直接写 `add` 而忘记 `remove`**，否则实际上仍放行全部 VLAN。

## AggregatePort（AP 聚合口）动态 LACP 链路聚合

锐捷将以太网链路聚合统一命名为 **`AggregatePort`（简称 AP）**，对应思科 `Port-Channel` 与华为 `Eth-Trunk`。生产环境**强烈推荐使用动态 LACP（`mode active`）**而非静态聚合（`mode on`），以防范单向链路故障、光纤错接或对端单口假死引发的黑洞丢包：

| 聚合模式 | RGOS 成员口命令 | 协议协商 | 单向链路/错接防护 | 推荐场景 |
| :--- | :--- | :--- | :--- | :--- |
| 动态 LACP 主动模式 | `port-group 1 mode active` | 发送 LACPDU 主动协商 | **强**（自动踢除异常成员口） | **所有交换机互联、VSU 跨框聚合、服务器 Bond4** |
| 动态 LACP 被动模式 | `port-group 1 mode passive` | 被动响应对端 LACPDU | 强（至少一端须为 `active`） | 配合对端 `active` 使用 |
| 静态手工聚合 | `port-group 1 mode on` | 无协商，强制捆绑 | **弱**（光纤错插或单通会直接丢包） | 仅兼容不支持 LACP 的老旧设备 |

```cisco
! 1. 将物理成员口绑定至 AggregatePort 1（配置前须确保成员口速率/双工/介质一致）
interface range TenGigabitEthernet 0/49-50
 port-group 1 mode active

! 2. 在逻辑聚合口 AP 1 上统一配置 Trunk 或三层路由属性
interface AggregatePort 1
 switchport mode trunk
 switchport trunk native vlan 999
 switchport trunk allowed vlan only 10,20,30,99
 description AP-To-Core-VSU

! 3. 调整全局 AP 负载均衡算法（园区网关流量建议按源目 IP 散列，避免单流打满单口）
aggregateport load-balance enhanced profile default
! 或传统型号直接配置：
aggregateport load-balance src-dst-ip
```

> **成员口配置黄金法则**：二层/三层属性（VLAN、Trunk、IP、ACL）**全部配置在 `interface AggregatePort X` 逻辑口下**，物理成员口保持干净仅保留 `port-group`；若先在物理口配了不同 VLAN 再加入 AP 组，会导致成员口状态变为 `Suspended (S)` 而无法参与转发！

## MSTP 多生成树防环与边缘保护

在非 VSU/跨框聚合的传统双核心冗余二层拓扑中，必须启用 **MSTP（802.1s）** 将不同 VLAN 映射到独立实例实现主备链路分担，并在接入端全面部署 `PortFast + BPDU Guard` 阻止终端或私接交换机抢占根桥：

```cisco
! 1. 全局开启 MSTP 并统一域名/修订号/实例映射（同域交换机三者必须完全一致）
spanning-tree
spanning-tree mode mstp
spanning-tree mst configuration
 name CAMPUS-MSTP
 revision 1
 instance 1 vlan 10,20
 instance 2 vlan 30,99
 exit

! 2. 在核心交换机 A 上指定实例 1 主根、实例 2 备根（核心 B 反向配置）
spanning-tree mst 1 priority 4096
spanning-tree mst 2 priority 8192

! 3. 在接入交换机全局为边缘口开启 BPDU 防护，并在终端口启用 PortFast
spanning-tree portfast bpduguard default
interface range GigabitEthernet 0/1-20
 spanning-tree portfast

! 4. 在汇聚/核心下联接口开启根保护，防止下联设备篡夺根桥
interface AggregatePort 10
 spanning-tree guard root
```

## 锐捷特色 RLDP（快速链路检测协议）防环实战

传统 STP/MSTP 存在两大盲区：**一是下联私接不支持 STP 的傻瓜交换机/Hub 发生自环时，STP 无法感知；二是光纤单通（收发单向故障）时协议无法及时断链**。锐捷独有的 **RLDP（Rapid Link Detection Protocol）** 通过周期发送私有探测帧，秒级识别单向链路与自环/跨口环路并执行精准动作：

```cisco
! 1. 全局开启 RLDP 并配置 errdisable 自动恢复间隔（可选，高严苛场景可关闭自动恢复改人工拆环）
rldp enable
errdisable recovery interval 300

! 2. 仅在下联终端接入端口启用环路检测（推荐 shutdown-port 或 block）
interface range GigabitEthernet 0/1-20
 rldp port loop-detect shutdown-port
 rldp port unidirection-detect shutdown-port
 rldp detect-interval 3
 rldp detect-max 2
```

| RLDP 环路处理动作 | 行为说明 | 适用位置与建议 |
| :--- | :--- | :--- |
| `shutdown-port` | 直接将物理端口置为 `err-disabled`（物理 Down） | **接入层终端单机口首选**，阻断最彻底 |
| `block` | 端口物理保持 Up，逻辑阻塞全部业务报文转发 | 适合希望网管仍可见物理链路状态的场景 |
| `shutdown-svi` | 关闭该端口所属的整个 SVI 三层接口 | 谨慎使用，影响面覆盖整个 VLAN |
| `warning` | 仅上报 `%RLDP-4-LOOP_DETECTED` 告警日志，不阻断 | **仅用于核心/汇聚上联 Trunk 口旁路监控** |

> **生产红线警示**：**严禁在接入交换机的上联 Trunk 口、核心互联口或 VSL 口上配置 `rldp port loop-detect shutdown-port`！** 一旦下联接入区发生环路并反射至上联口，上联口被 RLDP 自动关闭将瞬间导致整台楼层交换机失联，连远程排查的通道都会断掉。

## 日常巡检与故障验证命令

```cisco
! 查看 VLAN 与端口映射、Trunk 放行列表
show vlan
show interfaces trunk

! 查看 AggregatePort 聚合状态与 LACP 成员口协商细节（确认成员处于 BNDL / P 状态）
show aggregatePort summary
show lacp summary 1
show aggregatePort load-balance

! 查看 MSTP 各实例根桥与端口角色（Root / Designated / Alternate）
show spanning-tree mst 1
show spanning-tree summary

! 查看 RLDP 全局与各接口检测状态；物理拆环后手动恢复被关端口
show rldp
show interfaces status err-disabled
Ruijie# rldp reset
```
