## VLAN 划分与三类二层端口规范

华三交换机端口支持 `Access`、`Trunk` 和 `Hybrid` 三种二层链路类型，核心区别在于**是否允许剥离多个 VLAN Tag** 以及对收发报文的默认处理逻辑：

| 端口类型 | 典型连接对象 | 收包（无 Tag 帧） | 发包 Tag 处理 | 生产建议 |
| :--- | :--- | :--- | :--- | :--- |
| `Access` | PC、服务器单网卡、打印机 | 打上 PVID | 剥离 Tag 发送 | 接入终端首选，明确归属单一业务 VLAN |
| `Trunk` | 交换机互联、虚拟化宿主机 | 打上 PVID | 仅 PVID 剥离 Tag，其余保留 Tag | **务必执行 `undo port trunk permit vlan 1`** 消除默认 VLAN 风险 |
| `Hybrid` | IP 电话+PC、AP、特殊隔离场景 | 打上 PVID | 可自定义任意多个 VLAN 带 Tag 或不带 Tag 发送 | 适合 Voice VLAN / 认证前隔离，普通互联优先用 Trunk |

```text
# 创建业务 VLAN 并写清描述
system-view
vlan 10
 name CORP_OFFICE
vlan 20
 name SERVER_APP
vlan 99
 name MGMT_NET
quit

# 接入端口标准化模板（结合边缘端口与防环）
interface GigabitEthernet1/0/1
 description PC-Office-Floor3
 port link-type access
 port access vlan 10
 stp edged-port
quit

# 交换机级联 Trunk 口规范（严格按需放行，拒绝 vlan all 与 vlan 1）
interface Ten-GigabitEthernet1/0/49
 description UPLINK-TO-CORE-SW
 port link-type trunk
 undo port trunk permit vlan 1
 port trunk permit vlan 10 20 99
quit
```

## Bridge-Aggregation 动态 LACP 链路聚合

生产互联严禁使用无协议协商的静态聚合（容易因单向光纤故障或错接形成单通黑洞），统一采用 **802.3ad 动态 LACP**（`link-aggregation mode dynamic`）：

```text
# 1. 创建二层聚合口并配置为动态 LACP 与负载分担模式
interface Bridge-Aggregation 1
 description LAG-TO-CORE-IRF
 link-aggregation mode dynamic
 port link-type trunk
 undo port trunk permit vlan 1
 port trunk permit vlan 10 20 99
quit

# 2. 将物理成员口加入聚合组（成员口速率/双工/VLAN 配置须与聚合口一致）
interface range Ten-GigabitEthernet1/0/49 to Ten-GigabitEthernet1/0/50
 port link-aggregation group 1
quit

# 3. 调整全局聚合负载分担算法（默认源目 MAC 在三层路由出口极易流量偏斜）
link-aggregation global load-sharing mode source-ip destination-ip source-port destination-port
```

> **踩坑预警**：在 Comware V7/V9 中，物理口加入 `Bridge-Aggregation` 后，**切勿再去单个物理口下手工修改 `port trunk permit vlan`**！否则该成员口会因与聚合口属性不一致（二类配置不匹配）瞬间变为 `Unselected` 导致带宽腰斩，并触发 `%LAGG/4/LAGG_INACTIVE` 告警。一切二层属性必须在 `Bridge-Aggregation` 逻辑口下统一配置。

## MSTP 多实例生成树与边缘保护

当二层网络存在环形冗余（未做全三层或 IRF 消环）时，应部署 **MSTP** 将不同 VLAN 映射到独立实例实现流量负载分担，并启用全套保护特性防非法交换机抢占根桥：

```text
# 1. 开启 MSTP 并配置一致的 MST 域（同域内设备 region-name/revision/映射表必须完全一致）
stp mode mstp
stp region-configuration
 region-name CAMPUS_L2
 revision-level 1
 instance 1 vlan 10 99
 instance 2 vlan 20
 active region-configuration
quit

# 2. 在核心主/备设备显式指定主根与备根（严禁依赖默认 MAC 选举）
stp instance 1 root primary
stp instance 2 root secondary

# 3. 全局开启 BPDU 保护（配合接入边缘端口，收到非法 BPDU 立即 Shutdown）
stp bpdu-protection
stp global enable

# 4. 在核心下联汇聚的指定端口上开启 Root 保护（防止汇聚/接入设备抢占根桥）
interface Bridge-Aggregation 10
 stp root-protection
quit
```

- **MSTP 常见震荡根因**：接入终端频繁开关机若未配 `stp edged-port`，每次链路 Up/Down 都会全网泛洪 TCN BPDU，引发交换机频繁刷新 MAC 表导致业务瞬断。所有连接主机、服务器的端口均须配 `stp edged-port`。

## Smart-Link 毫秒级上行主备切换

在纯接入层双上行场景中，若希望规避 STP 复杂收敛且核心不支持跨框聚合（IRF/DRNI），可使用华三 **Smart-Link** 实现 50ms 级主备切换：

```text
# 1. 先关闭参与 Smart-Link 端口的 STP（两者互斥）
interface range GigabitEthernet1/0/49 to GigabitEthernet1/0/50
 undo stp enable
quit

# 2. 创建 Smart-Link 组并启用 Flush 报文通知上游秒级刷新 MAC 表
smart-link group 1
 protected-vlan reference-instance 0 to 16
 port GigabitEthernet1/0/49 primary
 port GigabitEthernet1/0/50 secondary
 preemption mode role
 preemption delay 30
 flush enable control-vlan 4094
quit
```

> **联动要求**：上游核心交换机的对应下联口必须配置 `smart-link flush enable control-vlan 4094` 并放行 VLAN 4094，否则主链故障切至备链后，上游交换机要等到 MAC 老化（默认 300 秒）才更新转发路径！

## Loopback-Detection 接入层自环检测

即便开启了 MSTP，当员工在工位私接傻瓜式小交换机并将两根网线互插时，傻瓜交换机不透传 BPDU 会导致 STP 彻底失效并瞬间引发广播风暴。接入交换机必须全局开启 **Loopback-Detection**：

```text
# 全局开启全 VLAN 环路检测，每 5 秒发送一次检测帧
loopback-detection global enable vlan all
loopback-detection interval-time 5

# 接入端口检测到环路时自动关闭端口（也可按需选 block 仅阻塞 VLAN）
interface range GigabitEthernet1/0/1 to GigabitEthernet1/0/48
 loopback-detection action shutdown
quit

# 配合端口自动恢复机制，避免人工逐台解封（默认 300 秒后尝试恢复，若仍成环则再次关闭）
shutdown-interval 300
```

## 二层交换高频排错与验证命令

```text
display vlan brief                           # 快速核对 VLAN 与成员端口归属
display link-aggregation verbose             # 检查 LACP 成员口 Selected/Unselected 状态与失败原因
display stp brief                            # 查看各实例端口角色（ROOT/DESI/ALTE）与状态
display stp tc                               # 定位全网拓扑变更（TCN）风暴源头端口
display smart-link group 1                   # 验证 Smart-Link 主备链路状态与切换计数
display loopback-detection                   # 查看当前触发环路检测与被自动阻断的端口
```
