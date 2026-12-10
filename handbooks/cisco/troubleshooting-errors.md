## 思科全平台分层排障决策 SOP

![思科 IOS-XE/NX-OS/ASA 排障决策树与 syslog 应急 SOP](/manual-assets/diagrams/cisco-troubleshooting-flow.svg)

面对生产网络突发故障，铁律是**“先留证、再定界、后止血，禁止上来就盲目 `reload`”**。黄金 60 秒优先抓取 `show logging`、`show processes cpu sorted` 与故障接口计数器，再沿 **L1 物理光衰 → L2 环路/vPC/Errdisable → L3 OSPF/BGP → L4-7 ASA 策略与抓包** 逐层收敛。

## 高频 Syslog 报错日志速查与处置矩阵

| 典型 Syslog 报错关键字 | 所属平台与层级 | 常见真实根因 | 第一时间定位与止血命令 |
| :--- | :--- | :--- | :--- |
| `%PM-4-ERR_DISABLE` | IOS-XE · L2 端口熔断 | 接入私接环路（`bpduguard`）、光纤单通（`udld`）、端口安全违例、ARP 泛洪超限 | `show interfaces status err-disabled`、`show errdisable detect` |
| `%OSPF-5-ADJCHG` | IOS-XE/NX-OS · L3 | 物理闪断、MTU 不一致（卡 `EXSTART`）、Hello/Dead 超时、认证/区域类型不匹配、CPU 过载 | `show ip ospf neighbor`、`show ip ospf interface`、`show ip ospf statistics` |
| `%BGP-3-NOTIFICATION` | IOS-XE/NX-OS · L3 | Hold Timer 超时、超过 `maximum-prefix` 上限、AS 号/MD5 密码错、Open 能力不匹配 | `show ip bgp neighbors <ip> \| inc Last reset\|Notification` |
| `%LINK-3-UPDOWN` / CRC | 全平台 · L1 物理层 | 光模块老化收光过弱、尾纤脏污弯折、单模/多模混插、FEC 协商异常、双工不匹配 | `show interfaces <if> transceiver detail`、`show interfaces counters errors` |
| `%VPC-2-VPC_SUSP_ALL_VPC` | NX-OS · 数据中心 HA | vPC Peer-Link 物理全断且 Peer-Keepalive 存活，Secondary 主动挂起全部 vPC 口防脑裂 | `show vpc`、`show vpc consistency-parameters global` |
| `%ASA-4-106023` | ASA/FTD · L4-7 防火墙 | 数据包被入向/出向显式或隐式 ACL 拦截丢弃（或来回路径不对称触发 `106015` 无会话丢弃） | `packet-tracer input <if> <proto> <sip> <sport> <dip> <dport> detailed` |

## 六大经典生产故障深度排障剧本

### 1. `%PM-4-ERR_DISABLE` 端口熔断排查与安全恢复

看到端口黑掉且日志提示 `%PM-4-ERR_DISABLE: bpduguard error detected on Gi1/0/12`，**切忌直接 `shut / no shut` 了事**——不拔掉下联私接环路线，3 秒后会再次熔断，甚至在恢复瞬间引发广播风暴。先查明原因与对端 MAC/CDP 邻居，消除物理环路后再恢复，或依赖 `errdisable recovery` 自动尝试。

### 2. `%LINK-3-UPDOWN` 与光模块 DOM 诊断（收光与 CRC）

业务出现“间歇丢包、TCP 重传暴涨、接口一直 UP 但传输极慢”时，立刻读取光模块 **DOM（Digital Optical Monitoring）** 实时光功率与接口误码计数：

```cisco
! 检查接口是否持续产生 CRC / Input Errors / Frame / Output Drops
Core# show interfaces TenGigabitEthernet1/0/1 | include line protocol|CRC|input errors|output drops
Core# show interfaces counters errors

! 读取光模块实时温度、电压、发/收光功率（重点盯 Rx Power！一般千兆/万兆单模低于 -15~-18 dBm 即严重预警）
Core# show interfaces TenGigabitEthernet1/0/1 transceiver detail
! NX-OS 对应命令：
N9K# show interface Ethernet1/1 transceiver details
```

### 3. `%OSPF-5-ADJCHG` 与 `%BGP-3-NOTIFICATION` 路由邻居速诊

- **OSPF 卡 `EXSTART/EXCHANGE`**：两端接口 MTU 不一致（最常见于对接华为/Linux 隧道口，核对 `show ip ospf interface <if>` 中的 MTU，必要时统一接口 MTU 或仅作临时应急 `ip ospf mtu-ignore`）。
- **BGP 报 `NOTIFICATION 4/0 (Hold Timer Expired)`**：90% 是底层链路丢包/MTU 黑洞（小包 Hello 能通，大包 Update 1500B 过不去！）或 CPU 过载，立即用大包不可分片测试 `ping <peer> size 1472 df-bit` 即可秒破。

### 4. `%VPC-2-VPC_SUSP_ALL_VPC` 与 `%ASA-4-106023` 快速定界

- **Nexus vPC 挂起**：先执行 `show vpc` 确认 Peer-Link 状态（`peer-link is down` 还是 `Consistency Check Failed`）。若为物理断纤，立刻修复 Peer-Link 光链路并静待 `delay restore`（默认 30~150s）自动无损拉起；切忌在 Peer-Link 未通时强行手工关闭 vPC 特性。
- **ASA `106023` 丢包**：直接把 syslog 中的源/目 IP、协议、端口填入 **`packet-tracer`**，1 秒看穿是 ACL 拦截、NAT 顺序写反（Section 2 盖住 Section 1）还是路由指向错误，并配合 `show asp drop` 检查底层 RPF 校验与非对称丢包。

### 5. CPU 冲高定位（`show processes cpu sorted`）

```cisco
! 查看 5 秒 CPU 利用率（重点区分总占比 vs 中断占比，如 "CPU utilization for five seconds: 88%/72%"，斜杠后高代表发包/软件转发风暴！）
Core# show processes cpu sorted 5sec | exclude 0.00%
Core# show processes cpu history                           ! 回溯过去 60 秒/60 分钟/72 小时 CPU 飙升曲线
Core# show platform hardware fed switch active qos queue stats interface <if>   ! C9K 硬件队列丢包核验
```

### 6. 终极留证抓包：SPAN / ERSPAN 与嵌入式抓包 EPC（`monitor capture`）

IOS-XE 内置 **EPC（Embedded Packet Capture）** 无需接抓包机即可直接在设备上抓出标准 `.pcap` 文件下载到 Wireshark 深度分析：

```cisco
! === 1. IOS-XE Embedded Packet Capture（EPC）精准抓取单流双向包（强烈推荐！）===
Core(config)# ip access-list extended ACL-EPC-FILTER
Core(config-ext-nacl)# permit ip host 10.10.10.50 host 172.16.10.10
Core(config-ext-nacl)# permit ip host 172.16.10.10 host 10.10.10.50
Core(config-ext-nacl)# end

Core# monitor capture CAP1 interface TenGigabitEthernet1/0/1 both
Core# monitor capture CAP1 access-list ACL-EPC-FILTER
Core# monitor capture CAP1 buffer size 10                  ! 限制 10MB 环形缓冲，绝对保护内存
Core# monitor capture CAP1 start
! ... 复现故障 10~30 秒后停止并直接命令行概览或导出 pcap ...
Core# monitor capture CAP1 stop
Core# show monitor capture CAP1 buffer brief
Core# monitor capture CAP1 export bootflash:fault-trace.pcap
Core# no monitor capture CAP1                              ! 务必清理释放内存！

! === 2. 跨三层远程镜像（ERSPAN，将流量 GRE 封装发往远端 Wireshark 抓包服务器）===
Core(config)# monitor session 1 type erspan-source
Core(config-mon-erspan-src)# source interface TenGigabitEthernet1/0/1 both
Core(config-mon-erspan-src)# destination
Core(config-mon-erspan-src-dst)# erspan-id 101
Core(config-mon-erspan-src-dst)# ip address 10.254.99.100  ! 远端抓包机 IP
Core(config-mon-erspan-src-dst)# origin ip address 10.255.0.1
Core(config-mon-erspan-src-dst)# no shutdown
```

## 生产高危变更与应急回滚 Checklist

| 变更阶段 | 必做动作与命令核验 |
| :--- | :--- |
| **变更前留证** | 保存现状 `write memory`；IOS-XE 核对 `show archive`；NX-OS 打快照 `checkpoint pre-chg`；采集基线 `show ip route summary`、`show ip ospf neighbor`、`show ip bgp summary`、`show vpc` |
| **变更中防护** | 远程改 ACL/路由/接口必开 `configure terminal revert timer 5`（或物理兜底 `reload in 10`）；Trunk 加 VLAN 必写 `allowed vlan add` |
| **变更后验证** | 核对业务端到端连通性、错误计数器与新告警（`show logging \| last 50`）；确认无误后执行 `configure confirm` / `reload cancel` 并保存配置 |
| **异常秒级回滚** | IOS-XE 执行 `configure replace bootflash:<snapshot> force`；NX-OS 执行 `rollback running-config checkpoint pre-chg atomic`；收集 `show tech-support` 供复盘 |
