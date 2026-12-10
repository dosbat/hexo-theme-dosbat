## VLAN 划分与三类二层端口转发机制

华为交换机支持 **Access**、**Trunk** 与华为特有的 **Hybrid** 三种链路类型（此外还有 QinQ 场景的 `dot1q-tunnel`）。精准理解端口在**收包（Ingress）**与**发包（Egress）**时对 802.1Q Tag 及 PVID（Port Default VLAN ID，默认 VLAN 1）的处理规则，是杜绝二层不通与错串流量的关键：

| 端口类型 | 收到 Untagged 帧 | 收到 Tagged 帧 | 发送帧处理规则 | 典型应用场景 |
| :--- | :--- | :--- | :--- | :--- |
| **Access** | 打上本端口 PVID | 仅允许 `VID == PVID`（否则丢弃） | **剥离 Tag** 后发出 | 终端 PC、服务器单网段接入、打印机 |
| **Trunk** | 打上本端口 PVID | 在 `allow-pass` 列表内放行，否则丢弃 | `VID == PVID` 剥离 Tag 发出；其余在允许列表内**带 Tag** 发出 | 交换机之间级联、交换机对接路由器子接口 |
| **Hybrid** | 打上本端口 PVID | 在 `tagged` 或 `untagged` 列表内放行，否则丢弃 | 命中 `untagged` 列表**剥离 Tag**；命中 `tagged` 列表**带 Tag** 发出 | **瘦 AP 接入**（管理 VLAN 不带 Tag、业务 VLAN 带 Tag）、IP 话机+PC 串联 |

> **生产安全红线**：
> 1. 严禁在生产环境直接使用 `VLAN 1` 承载业务流量，且 Trunk 口上应尽量执行 `undo port trunk allow-pass vlan 1`（若需跑默认控制协议报文除外），或按需显式放行指定 VLAN 列表，避免 `allow-pass vlan all` 将未知广播风暴扩散至全网。
> 2. 交换机对接两端 Trunk 口的 **PVID 必须严格一致**，否则会出现 VLAN 跨网段串包与 STP 拓扑计算异常。

### Hybrid 端口典型配置（华为瘦 AP 接入标准模板）

AP 上线时通常发送不带 Tag 的管理报文（期望剥离进入管理 VLAN 100），而终端无线业务流量由 AP 打上业务 VLAN 201/202 的 Tag 上送：

```text
[ACC-SW] vlan batch 100 201 202
[ACC-SW] interface GigabitEthernet 0/0/10
[ACC-SW-GigabitEthernet0/0/10] description To-AP-3F-01
[ACC-SW-GigabitEthernet0/0/10] port link-type hybrid
[ACC-SW-GigabitEthernet0/0/10] port hybrid pvid vlan 100
[ACC-SW-GigabitEthernet0/0/10] port hybrid untagged vlan 100
[ACC-SW-GigabitEthernet0/0/10] port hybrid tagged vlan 201 202
[ACC-SW-GigabitEthernet0/0/10] undo port hybrid vlan 1
[ACC-SW-GigabitEthernet0/0/10] quit
```

## Eth-Trunk 链路聚合与静态 LACP 实战

华为链路聚合分为**手工负载分担模式（Manual）**与**静态 LACP 模式（LACP-Static，生产强制首选）**。手工模式无法检测对端单纤故障、错接不同设备或配置不匹配，极易造成黑洞丢包；静态 LACP 通过定期交互 LACPDU 报文自动隔离故障成员链路，并支持 **M:N 备份（活动接口上限阈值）**与**系统优先级抢占**。

```text
# 1. 全局调优 LACP 系统优先级（值越小越优先成为主动端，默认 32768）
[CORE-SW] lacp priority 100

# 2. 创建 Eth-Trunk 并开启静态 LACP 模式与防震荡参数
[CORE-SW] interface Eth-Trunk 10
[CORE-SW-Eth-Trunk10] description Uplink-To-AGG-SW1
[CORE-SW-Eth-Trunk10] mode lacp-static
[CORE-SW-Eth-Trunk10] port link-type trunk
[CORE-SW-Eth-Trunk10] undo port trunk allow-pass vlan 1
[CORE-SW-Eth-Trunk10] port trunk allow-pass vlan 100 201 to 210
[CORE-SW-Eth-Trunk10] least active-linknumber 1          # 活动链路少于 1 条时整口 Down 触发上层路由切换
[CORE-SW-Eth-Trunk10] max active-linknumber 2            # 最多 2 条活动，第 3 条作热备
[CORE-SW-Eth-Trunk10] lacp preempt enable
[CORE-SW-Eth-Trunk10] lacp preempt delay 30              # 故障恢复延迟 30s 抢占防频繁震荡
[CORE-SW-Eth-Trunk10] load-balance src-dst-ip            # 按源目 IP 哈希分担（按需选 src-dst-mac / enhanced）
[CORE-SW-Eth-Trunk10] quit

# 3. 将物理口加入聚合组（建议端口速率、双工、光模块波长完全一致）
[CORE-SW] interface range XGigabitEthernet 0/0/1 to XGigabitEthernet 0/0/2
[CORE-SW-port-group] eth-trunk 10
[CORE-SW-port-group] lacp timeout fast                   # 快速检测（1s 发包，3s 超时；需两端同时开启）
[CORE-SW-port-group] quit
```

> **选型与避坑提示**：当 Eth-Trunk 内承载大量**同源同目的 IP 的大流**（如单台备份服务器或 VXLAN/GRE 隧道流量）时，默认 `src-dst-ip` 哈希会导致所有流量打在单条物理链路上出现“单口打满、另一口空载”。此时应在 CE/S12700 上启用**增强型负载分担模板（`load-balance enhanced profile`）**，将四层端口号或隧道内层报文头纳入哈希因子。

## STP / RSTP / MSTP 二层防环与保护机制

华为园区交换机默认开启 **MSTP**（兼容 RSTP/STP）。在存在多台核心/汇聚冗余链路的二层网络中，如果不显式规划根桥位置，默认桥优先级 `32768` 会导致 MAC 地址最小的老旧接入交换机抢占成为根桥，引发全网流量次优绕行甚至震荡。

### MSTP 多实例负载分担规划

通过将奇数 VLAN（如 VLAN 10~19）映射到 Instance 1（Core-A 为主根、Core-B 为备根），偶数 VLAN（如 VLAN 20~29）映射到 Instance 2（Core-B 为主根、Core-A 为备根），可实现双上行链路互为备份且双向带宽 100% 利用：

```text
# 全域所有参与 MSTP 的交换机必须配置完全一致的 region-name、revision-level 与 instance 映射！
[CORE-A] stp mode mstp
[CORE-A] stp region-configuration
[CORE-A-mst-region] region-name CAMPUS-RG1
[CORE-A-mst-region] revision-level 1
[CORE-A-mst-region] instance 1 vlan 10 to 19
[CORE-A-mst-region] instance 2 vlan 20 to 29
[CORE-A-mst-region] active region-configuration          # 切记必须激活，否则不生效！
[CORE-A-mst-region] quit

# Core-A 设为 Instance 1 主根（优先级 0）、Instance 2 备根（优先级 4096）
[CORE-A] stp instance 1 root primary
[CORE-A] stp instance 2 root secondary
[CORE-A] stp enable
```

### 生产必备四大生成树保护特性

| 保护特性 | 部署位置 | 核心命令 | 解决的真实故障 |
| :--- | :--- | :--- | :--- |
| **边缘端口（Edge Port）** | 所有接 PC/服务器/AP 的接入端口 | `stp edged-port enable` | 跳过 30s 转发延迟秒级 Up；终端频繁插拔不触发全网 TC-BPDU 冲刷 MAC 表 |
| **BPDU 保护** | 接入交换机全局配置 | `stp bpdu-protection` | 若边缘端口私接小交换机并收到 BPDU，立刻将端口 Error-Down 阻断环路 |
| **根保护（Root Protection）** | 核心/汇聚面向下级接入的指定端口 | `stp root-protection` | 防止下联设备配置更低优先级抢占根桥，收到更优 BPDU 时将端口置为 Discarding |
| **环路保护（Loop Protection）** | 接入/汇聚的根端口与 Alternate 端口 | `stp loop-protection` | 防止单向光纤故障导致收不到上游 BPDU，避免阻塞口误转为 Forwarding 成环 |

```text
# 接入交换机防环加固 + 端口 Error-Down 自动恢复模板
[ACC-SW] stp bpdu-protection
[ACC-SW] error-down auto-recovery cause bpdu-protection interval 300
[ACC-SW] interface range GigabitEthernet 0/0/1 to GigabitEthernet 0/0/48
[ACC-SW-port-group] stp edged-port enable
[ACC-SW-port-group] quit
```

## 常用验证与排错命令

```text
# 1. 验证 VLAN 放行与端口 PVID / Link-Type
display port vlan active
display vlan 100 verbose

# 2. 验证 Eth-Trunk LACP 协商状态（确认成员口均为 Selected 且对端 SysID 一致）
display eth-trunk 10
display lacp statistics eth-trunk 10

# 3. 检查 MSTP 根桥、端口角色（ROOT/DESI/ALTE）及 TC 震荡计数
display stp brief
display stp instance 1
display stp tc-bpdu statistics           # 若某端口 TC 计数持续暴涨，说明下联存在未配边缘端口或二层成环

# 4. 排查被 BPDU-Protection 关闭的端口
display error-down recovery
```
