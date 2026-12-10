## IRF2/IRF3 堆叠虚拟化架构与 MAD 防分裂

![华三 IRF 堆叠虚拟化与 MAD 多主分裂检测架构](/manual-assets/diagrams/h3c-irf-mad.svg)

华三 **IRF2（Intelligent Resilient Framework 2）** 将多台物理盒式/框式交换机虚拟化为单台逻辑设备，统一控制面、管理 IP、路由表与 Bridge-MAC，从根源消除 STP 阻塞链路；**IRF3（纵向虚拟化）** 则将接入交换机虚拟为父设备（Parent）的远程扩展板卡（PEX），大幅简化超大规模园区管理。

| 维度 | IRF2（水平堆叠虚拟化） | DRNI / M-LAG（跨设备链路聚合） |
| :--- | :--- | :--- |
| 控制面形态 | **单控制面**（Master 主控 + Standby 热备） | **独立双控制面**（两台设备独立运行 OSPF/BGP/CLI） |
| 故障域隔离 | 共享控制面，极端软件 Bug 或误操作可能波及整组 | 故障域彻底隔离，单台宕机或崩溃不影响对端控制面 |
| 版本升级体验 | 需依赖 ISSU 或重启整组/逐框重启，风险相对较高 | **天然支持逐台无损滚动升级**（单台升级时流量无缝走另一台） |
| 配置运维复杂度 | **极简**（全网视作一台设备，路由与网关只需配一套） | 中等（需在两台设备分别维护同步配置、IPL 与 Keepalive） |
| 典型适用场景 | 园区汇聚/接入、中小型核心、防火墙双机堆叠 | **大型数据中心 Leaf/核心双活、金融级控制面解耦核心** |

## IRF2 标准化搭建实战（双机堆叠规范）

> **生产铁律**：Member 1 的 `irf-port 1/1` 必须交叉互联 Member 2 的 `irf-port 2/2`（禁止 `1/1` 连 `2/1`！）；堆叠物理链路至少捆绑 **2 条跨板卡高速光口**（40G/100G），防止单条光纤故障即刻引发双主分裂。

```text
# ==================== 在备框（规划为 Member 2）执行 ====================
system-view
# 1. 修改成员编号为 2 并保存重启（重启后所有接口前缀从 1/0/x 变为 2/0/x）
irf member 1 renumber 2
quit
save force
reboot

# 2. 重启后配置 IRF 域、优先级与堆叠逻辑口（Comware V7 绑定前须先 shutdown 物理口）
system-view
irf domain 10
irf member 2 priority 20
interface range FortyGigE2/0/53 to FortyGigE2/0/54
 shutdown
quit
irf-port 2/2
 port group interface FortyGigE2/0/53
 port group interface FortyGigE2/0/54
quit
interface range FortyGigE2/0/53 to FortyGigE2/0/54
 undo shutdown
quit
save force
irf-port-configuration active

# ==================== 在主框（规划为 Member 1）执行 ====================
system-view
irf domain 10
irf member 1 priority 32               # 更高优先级确保稳定竞选为 Master
interface range FortyGigE1/0/53 to FortyGigE1/0/54
 shutdown
quit
irf-port 1/1
 port group interface FortyGigE1/0/53
 port group interface FortyGigE1/0/54
quit
interface range FortyGigE1/0/53 to FortyGigE1/0/54
 undo shutdown
quit
save force
irf-port-configuration active
# 插上堆叠线后，Member 2 竞选失败会自动重启并合并加入 Member 1 成为单台逻辑设备
```

## MAD 多主分裂检测（LACP / BFD / ARP）

当所有 IRF 物理堆叠线同时中断时，Master 与 Standby 会各自独立运行且拥有**完全相同的 IP 与 MAC**，引发灾难性的全网双主冲突。必须部署 **MAD（Multi-Active Detection）**，一旦检测到同 Domain 下出现多个 ActiveID，败方自动进入 `Recovery` 状态并 Shutdown 全部业务口：

### 方式一：LACP MAD（最省线缆，复用跨框聚合口）

```text
# 需在堆叠设备与上联/下联华三中间设备的动态 LACP 聚合口均启用 mad enable
interface Bridge-Aggregation 1
 link-aggregation mode dynamic
 mad enable
quit
```

### 方式二：BFD MAD（跨厂商通用，毫秒级收敛，核心首选）

```text
# 1. 准备专用 VLAN 4090 与 Member 1/2 之间的一根直连独立检测线（严禁走 IRF 线！）
vlan 4090
 description BFD_MAD_ONLY
quit
interface GigabitEthernet1/0/48
 port access vlan 4090
 undo stp enable
quit
interface GigabitEthernet2/0/48
 port access vlan 4090
 undo stp enable
quit

# 2. 在 VLAN 接口配置 BFD MAD 及各成员独立检测 IP（与业务网段隔离）
interface Vlan-interface 4090
 mad bfd enable
 mad ip address 192.168.254.1 255.255.255.252 member 1
 mad ip address 192.168.254.2 255.255.255.252 member 2
quit

# 3. 务必排除带外管理口，确保备框进入 Recovery 后运维人员仍可 SSH 登录排障
mad exclude interface M-GigabitEthernet0/0/0
```

> **踩坑预警**：部署 BFD MAD 时，**切勿在检测 VLAN 接口上配置普通 `ip address`**，只配 `mad ip address ... member X`；同时必须在该物理口上 `undo stp enable`，否则生成树会阻塞检测链导致分裂后 BFD 无法建连！

## DRNI（M-LAG）跨设备链路聚合实战

当核心层或数据中心 Leaf 要求**双机控制面独立隔离 + 下联服务器/交换机双活无环聚合**时，使用华三 **DRNI（Distributed Resilient Network Interconnect）**（行业通称 M-LAG）：

```text
# ==================== DR 设备 1 核心配置（设备 2 仅 system-number 改为 2 且源目 IP 互换） ====================
system-view
# 1. 全局 DR 系统参数（两端 system-mac 与 system-priority 必须一致，system-number 分别为 1 和 2）
drni system-mac 0001-0002-0003
drni system-priority 100
drni system-number 1
drni role priority 100                 # 设备 2 设为 200，保证设备 1 为 Primary 角色
drni auto-recovery reload-delay 180    # 重启恢复延迟，等待路由收敛再放开业务口防黑洞

# 2. 配置独立三层 Keepalive 心跳（走带外管理口或独立直连三层口，严禁走 IPP 链路！）
drni keepalive ip destination 10.255.254.2 source 10.255.254.1 vpn-instance MGMT

# 3. 配置 IPP（Intra-Portal Port，对等体互联聚合口，承载同步控制报文与单归属流量）
interface Bridge-Aggregation 100
 description DRNI-IPP-PEER-LINK
 link-aggregation mode dynamic
 port link-type trunk
 port trunk permit vlan 10 20 99
 port drni intra-portal-port 1
quit

# 4. 配置面向下联双活设备的 DR 接口（两端组号必须一致）
interface Bridge-Aggregation 10
 description DR-DOWNLINK-SERVER-01
 link-aggregation mode dynamic
 port link-type trunk
 port trunk permit vlan 10 20
 port drni group 10
quit
```

## 高可用状态核验与应急恢复命令

```text
display irf                           # 检查所有成员框 Role（Master/Standby）、Priority 与 Bridge-MAC
display irf topology                  # 验证 IRF 堆叠环路/链型连接拓扑是否完整
display mad verbose                   # 确认 MAD 检测状态（Normal / Recovery）及排除接口清单
display drni summary                  # 查看 DRNI 角色（Primary/Secondary）、IPP 与 Keepalive 状态
display drni drcp statistics          # 排查 DRNI 对等体同步协议（DRCP）报文收发异常
display drni consistency type1        # 核查两端 Type-1 关键配置一致性（不一致将导致 DR 口被 MAD 挂起）
```
