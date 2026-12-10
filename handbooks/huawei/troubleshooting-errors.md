## 华为 VRP 故障分层定位与排错 SOP

![华为 VRP 故障分层定位与排错决策树](/manual-assets/diagrams/huawei-troubleshooting-flow.svg)

面对生产网络突发中断、丢包或业务间歇卡顿，切忌上来就盲目重启设备或乱改配置。遵循**“先留证后止血，自底向上 L1 → L2 → L3 → L4-7 分层排查”**的标准化 SOP，可在分钟级精准定界根因：

1. **现场快速体检（前 60 秒）**：第一时间敲 `display logbuffer reverse`、`display trapbuffer`、`display cpu-usage` 与 `display alarm active`，90% 的硬故障与协议震荡都会在日志里直接报出案发现场。
2. **分段二分定界**：用带源地址与大包参数 Ping（`ping -a <源IP> -s 1472 -c 20 <目的IP>`）配合 `tracert`，锁定故障发生在接入、汇聚、核心还是安全边界。

## 高频报错日志速查与根因处置矩阵

| 典型报错日志关键字 | 故障层级与含义 | 常见真实诱因 | 第一时间定位与止血命令 |
| :--- | :--- | :--- | :--- |
| `%OSPF/4/NBR_CHANGE_E` | L3 · OSPF 邻居状态机跌落（Full → Down/Init/ExStart） | 物理闪断、MTU 不一致、Hello/Dead 超时、认证密码错、CPCAR 丢弃 Hello 包 | `display ospf error`、`display ospf peer last-nbr-down` |
| `%L2IFPPI/4/MFLPVLANALARM` | L2 · 同 VLAN 内 MAC 地址在不同接口间剧烈漂移 | 下联私接小交换机成环、STP 失效、虚机/双网卡 Bond 未配聚合 | `display mac-address flapping record`、`display stp tc-bpdu statistics` |
| `%DEFD/4/CPCAR_DROP_MPU` | 控制面 · 上送主控板 CPU 保护限速丢包 | ARP/ICMP/广播风暴攻击、二层环路泛洪导致协议报文（OSPF/LACP/BGP）被误杀 | `display cpu-defend statistics packet-type all` |
| `%BGP/3/STATE_CHG_DOWN` | L3 · BGP 邻居断连或卡在 `Idle` / `Active` | TCP 179 被 ACL/防火墙拦截、AS 号写错、未配 `ebgp-max-hop` 或 `connect-interface` | `display bgp peer verbose`（查 `Last Error` 字段） |
| `%IFPDT/4/IF_STATE` / CRC 暴涨 | L1 · 物理链路频繁 Up/Down 或错包丢帧 | 光模块老化收光弱、尾纤脏污弯折、多模/单模混插、双工协商异常 | `display interface <port>`、`display transceiver diagnosis interface` |
| USG 业务单通 / 连接假死 | L4-7 · 防火墙丢弃后续报文 | **来回路径不一致**（去程走主墙、回程走备墙无会话）、Server-Map 未生成、长连接老化 | `display firewall statistics system discard`、`display firewall session table` |

## 六大经典生产故障深度排障剧本

### 1. OSPF 邻居震荡与卡状态排查（`%OSPF/4/NBR_CHANGE_E`）

- **卡在 `Init`**：单向链路故障，或对端接口入方向 ACL/防火墙拦截了组播 `224.0.0.5`（IP 协议号 89）。
- **卡在 `ExStart` / `Exchange`**：**95% 是两端接口 MTU 不一致**（且一端开启了 `ospf mtu-enable`），或存在相同 Router-ID 冲突。
- **频繁 `Full → Down`**：先查物理口误码与光衰；若物理正常，立刻查 `display cpu-defend statistics` 确认是否因二层广播风暴触发 CPCAR 把 OSPF Hello 包限速丢弃！

### 2. MAC 漂移与二层广播风暴止血（`%L2IFPPI/4/MFLPVLANALARM`）

```text
# 1. 查看精确漂移记录（定位在哪个 VLAN、哪两个物理口之间来回跳动）
<CORE-SW> display mac-address flapping record

# 2. 在边缘汇聚/接入层开启漂移自动阻断止血（高危环路瞬间 shutdown 肇事端口）
[ACC-SW] mac-address flapping detection
[ACC-SW] interface GigabitEthernet 0/0/12
[ACC-SW-GigabitEthernet0/0/12] mac-address flapping action error-down
```

### 3. CPCAR 上送 CPU 丢包分析（`%DEFD/4/CPCAR_DROP_MPU`）

当日志频繁刷屏 `CPCAR_DROP_MPU` 时，切勿盲目直接把 CPCAR 阈值调大（否则可能直接把主控板 CPU 打到 100% 宕机），必须先区分丢的是**攻击/垃圾流量**（如 `arp-miss`、`ttl-expired`、`unknown-multicast`，属于正常保护行为，应溯源封堵攻击源）还是**合法协议流量**（如 `ospf`、`bgp`、`lacp`，需排查风暴源并按需在 `cpu-defend policy` 中针对特定协议微调限速）。

```text
<CORE-SW> display cpu-defend statistics all | exclude "0            0"
<CORE-SW> display auto-defend attack-source              # 溯源发起泛洪攻击的源 MAC / IP / 入接口
```

### 4. BGP 卡在 `Idle` / `Active` 速诊

- **长期 `Idle`**：本地路由表中**没有到达对端 `peer IP` 的有效路由**，或本地主动停止建连（如超过 `peer route-limit` 上限）。
- **卡在 `Active` / `Connect` 反复跳转**：TCP 179 三次握手未建立。重点核对：用 `LoopBack0` 建邻是否两端都写了 `peer <ip> connect-interface LoopBack0`？EBGP 多跳是否漏写 `peer <ip> ebgp-max-hop`？中间防火墙或 VTY/接口 ACL 是否放行 TCP 179？执行 `display bgp peer <ip> verbose` 查看 `Last Error` 即可定位认证密码、AS 号或能力协商不匹配。

### 5. 光模块光衰与接口 CRC 错包定位

网络出现“Ping 偶尔丢 1~2 个包、大文件传输极慢但链路一直 UP”时，必查底层光功率与接口误码计数：

```text
# 检查接口 CRC、Input Errors、Giants、Discards 是否在持续增长
<CORE-SW> display interface XGigabitEthernet 0/0/1 | include Last|Input|Output|CRC|Error|Discard

# 检查光模块实时收发光功率（RxPower 低于 -15 dBm 预警，低于 -20 dBm 极易丢包！）
<CORE-SW> display transceiver diagnosis interface XGigabitEthernet 0/0/1
```

### 6. USG 防火墙“来回路径不一致”与会话丢包排查

在双出口或双墙主备组网中，若**去程 TCP SYN 包经过主墙建了会话，回程 SYN-ACK 却走了备墙或绕过防火墙直达核心**，状态防火墙会因收不到完整握手或收到非首包（无 SYN）直接丢弃，表现为 Ping 通（或半通）但 TCP 业务全部打不开。

```text
# 1. 查看防火墙丢包统计（若 "First packet not SYN" 或 "Session miss" 暴涨，基本实锤路径不对称！）
<USG6000E> display firewall statistics system discard

# 2. 检查精确五元组会话与 Server-Map（看数据包去程/回程命中包数是否为 0）
<USG6000E> display firewall session table verbose source inside 10.10.20.5 destination inside 172.16.10.10
<USG6000E> display firewall server-map
```

## 实战抓包与一键诊断留证 SOP

### 在线抓包（`capture-packet` / 端口镜像）

现代华为 S5700/S12700/CE/USG 均支持在命令行直接按 ACL 精准抓包并导出 `.cap` 文件用 Wireshark 分析（操作前务必绑定精确 ACL，避免全量抓包拖垮 CPU）：

```text
# 1. 定义只抓故障主机的精确双向 ACL
[CORE-SW] acl 3999
[CORE-SW-acl-adv-3999] rule 5 permit ip source 10.10.20.5 0 destination 172.16.10.10 0
[CORE-SW-acl-adv-3999] rule 10 permit ip source 172.16.10.10 0 destination 10.10.20.5 0
[CORE-SW-acl-adv-3999] quit

# 2. 在用户视图启动限流抓包（最多抓 2000 个包或 60 秒后自动停止，写入本地文件）
<CORE-SW> capture-packet interface XGigabitEthernet 0/0/1 acl 3999 destination file flash:/debug_2026.cap packet-num 2000 time-out 60
```

### 重大故障一键诊断采集（对接华为 TAC 必备）

发生疑似硬件板卡异常、软件死锁或疑难偶发故障时，**切勿在未收集诊断日志前直接重启**！执行以下命令将全机配置、路由表、黑匣子日志、芯片表项与内存快照一次性打包导出：

```text
<CORE-SW> display diagnostic-information flash:/diag_core_20261210.txt
# 导出完成后通过 SFTP 拉回本地归档，再执行应急倒换或重启恢复
```
