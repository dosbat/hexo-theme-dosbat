## 故障排查链路与现场留证原则

![华三 Comware 故障排查链路与诊断决策树](/manual-assets/diagrams/h3c-troubleshooting-flow.svg)

华三网络设备发生现网故障时，最忌讳**不查日志、不留取证直接重启设备**（重启会清空 `logbuffer` 内存日志、实时会话表与动态协议状态，导致根因永久丢失且可能反复复发）。标准化应急顺序为：**采集实时日志与 CPU/内存基线 → 按 OSI 分层定界 → 必要时抓包取证 → 止血恢复 → 导出诊断包复盘**。

## Comware 高频核心报错日志速查矩阵

| 日志关键词 | 故障级别与含义 | 常见根因定位 | 第一时间处置动作 |
| :--- | :--- | :--- | :--- |
| `%IRF/4/MAD_CONFLICT` | **极高**：IRF 堆叠双主分裂 | 所有堆叠光纤/DAC 同时断纤、主框挂死重启、错拔堆叠线 | 立即核查 `display irf` 与 `display mad verbose`；切勿盲目拔插业务口，修复物理堆叠线待败方自动重启合并 |
| `%LAGG/4/LAGG_INACTIVE` | **高**：聚合组部分或全部成员失效 | 对端未配动态 LACP、成员口速率/VLAN/双工属性不一致、单根光模块收光劣质 | 执行 `display link-aggregation verbose` 查看 `Unselected` 具体原因码并统一两端聚合属性 |
| `%STP/4/TOPOLOGY_CHANGE` | **高**：生成树频繁拓扑震荡 | 接入终端口漏配 `stp edged-port`、下联链路闪断、私接交换机触发根桥抢占 | 执行 `display stp tc` 锁定发送 TCN 计数暴涨的源端口；补配边缘端口与 `stp bpdu-protection` |
| `%MAC/4/MAC_MOVE` | **极高**：MAC 地址跨端口高速漂移 | **二层网络存在物理环路**、虚拟化网卡多活未做聚合、AP 漫游异常 | 执行 `display mac-address mac-move` 找出漂移的两个端口，立即临时 Shutdown 疑似成环接入支路止血 |
| `%OSPF/5/OSPF_NBR_CHG` | **高**：OSPF 邻居状态震荡（Full→Down/ExStart） | 接口 MTU 不一致、光纤 CRC 错包丢 Hello、CPU 飙高超时、BFD 抖动或 Router-ID 冲突 | 执行 `display ospf error` 与 `display interface` 核查错包与 MTU，排除物理层丢包与认证失配 |
| `%FILTER/4/SESSION_LIMIT` | **极高**：防火墙并发会话数触顶 | 业务遭遇 SYN Flood/CC 攻击、内网中病毒疯狂扫描外网、TCP 老化时间过长 | 执行 `display session statistics summary` 及 `display session top-talkers` 揪出异常源 IP 并封禁/清会话 |
| `%SEC/4/ATTACK` | **中~高**：触发防火墙攻击防范或 ARP 泛洪告警 | 外网 DDoS 扫描、内网终端中蠕虫触发 Flood 防护或误杀高并发业务压测 | 核查 `display attack-defense statistics` 区分真实攻击与合法业务突发，按需加白名单或黑洞封禁 |

## 典型灾难场景应急处置 SOP

### 场景一：二层环路 / MAC 漂移风暴（CPU 飙升 90%+）

```text
# 1. 快速确认是否存在 MAC 高速漂移与广播包暴涨
display cpu-usage
display mac-address mac-move
display stp tc
display interface brief | include UP

# 2. 找到漂移计数与广播入包速率异常的接入端口，先隔离止血
system-view
interface GigabitEthernet1/0/15
 shutdown
quit
# 待核心 CPU 回落至正常水平后，再通知现场排查工位网线/傻瓜交换机，并补齐 loopback-detection
```

### 场景二：SecPath 防火墙会话打满导致全网新连接失败

```text
# 1. 查看会话池占用率及排名前十的异常源 IP（Top-Talkers）
display session statistics summary
display session table ipv4 | include 10.10.

# 2. 临时下发黑名单或顶置拒绝策略阻断异常源 IP，并立刻清除其存量会话释放内存
system-view
blacklist ip 10.10.88.66 timeout 60
quit
reset session ipv4 source-ip 10.10.88.66
```

### 场景三：IRF 双主分裂（`%IRF/4/MAD_CONFLICT`）恢复与防误操作

```text
# 1. 通过带外管理口或 Console 登录确认哪一框为 Active、哪一框处于 Recovery
display irf
display mad verbose
display interface brief | include MAD

# 2. 排查并修复物理 IRF 堆叠光纤/光模块（核查收光功率是否低于灵敏度阈值）
display transceiver diagnosis interface FortyGigE1/0/53

# 3. 物理链路恢复后，处于 Recovery 的备框会自动重启并重新合并为 Standby，业务口随之恢复
# 仅在确认主框硬件彻底烧毁且短期无法修复时，才允许在备框手动解除 MAD 封锁接管业务：
# [H3C] mad restore
```

> **踩坑预警**：在双主分裂且堆叠线尚未修复之前，**严禁在 Recovery 状态的备框上强行执行 `mad restore`**！否则两台拥有相同网关 IP 与 Bridge-MAC 的独立设备同时对外转发，瞬间造成全网 ARP/路由撕裂。

### 场景四：光模块劣质、CRC 错包与硬件资源基线排查

许多间歇性 OSPF 闪断、聚合口震荡或应用慢加载并非软件配置问题，而是物理层单向光衰或硬件风扇/电源异常导致芯片降频：

```text
display interface Ten-GigabitEthernet1/0/49  # 重点核对 Input errors / CRC / Giants / Drops 是否持续增长
display transceiver alarm interface Ten-GigabitEthernet1/0/49   # 检查光模块收发告警
display transceiver diagnosis interface Ten-GigabitEthernet1/0/49  # 核对 RX/TX 光功率（通常正常区间 -1 ~ -10 dBm）
display environment                          # 检查机箱温度传感器是否超温告警
display power                                # 核对双电源模块是否均处于 Normal 冗余状态
display fan                                  # 核对风扇模块转速与状态
```

## 本机 Packet-Capture 抓包与 ACL 计数定界

当路由表、ARP、安全策略全部看似正常但业务依旧不通时，必须在设备上直接抓取接口真实收发报文（Comware V7/V9 内置 `packet-capture`，无需外接电脑做镜像即可导出标准 `.pcap` 文件供 Wireshark 分析）：

```text
# 1. 抓取指定接口的 ICMP/TCP 业务流量并落盘到 Flash（务必加过滤条件与包数上限防打爆 CPU！）
<H3C> packet-capture local interface GigabitEthernet1/0/1 capture-filter "host 10.10.1.5 and port 443" limit-captured-frames 500 write flash:/troubleshoot.pcap

# 2. 查看抓包进度并在复现问题后停止保存
<H3C> display packet-capture status
<H3C> packet-capture local stop

# 3. 通过 TFTP/SFTP 将 flash:/troubleshoot.pcap 拉回本地用 Wireshark 核查是否双向有包或被 RST
```

- **高吞吐核心交换机替代方案**：对于纯硬件线速转发的万兆/百G 交换机，部分转发报文不上送 CPU 导致 `packet-capture` 抓不到过路包，此时优先使用 **ACL `counting` 在入/出两个方向分别统计精确收发包数**，或配置 **本地端口镜像（`mirroring-group`）** 旁路抓包。

## 诊断信息包采集与 TAC 报修标准动作

遇到疑似 Comware 软件 Bug、硬件板卡复位或间歇性黑洞需要提单华三 400 / TAC 分析时，必须在用户视图一键打包完整现场信息（包含运行配置、内存、日志、接口统计、路由表及底层诊断表项）：

```text
# 1. 关闭分页并采集最近完整日志
<H3C> screen-length disable
<H3C> display logbuffer reverse

# 2. 生成一键诊断文件保存至 Flash（耗时约 1~3 分钟，切勿中途 Ctrl+C 强断）
<H3C> display diagnostic-information
# 提示 Save or display diagnostic information (Y=save, N=display)? [Y/N]: 输入 Y 并回车
# 系统自动生成 flash:/default.diag（或指定日期文件名），通过 SFTP/FTP 导出归档

# 3. 核查是否存在历史异常重启或内核转储文件（Core Dump）
<H3C> display reboot-history
<H3C> dir /all flash:/ | include .diag|.core|.log
```
