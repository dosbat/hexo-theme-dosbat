## 标准 ACL、扩展 ACL 与锐捷特色专家 ACL

锐捷 RGOS 除支持常规的标准 ACL（仅匹配源 IP）与扩展 ACL（匹配五元组）外，还提供极具特色的**专家扩展 ACL（`expert access-list extended`）**，可在**同一条规则中同时叠加二层源/目 MAC、VLAN ID、以太网类型（如 ARP `0x0806`）以及三/四层 IP 与端口条件**，并支持绑定 `time-range` 时间段策略：

| ACL 类型 | 匹配维度 | 典型用途 | 应用命令 |
| :--- | :--- | :--- | :--- |
| 标准 ACL（1~99 / 命名） | 仅源 IP | VTY 管理接入限制、简单路由过滤 | `ip access-group <name> in` |
| 扩展 ACL（100~199 / 命名） | 源/目 IP、协议、端口、TCP 标志、DSCP | 网段间隔离、PBR/NAT/QoS 流分类 | `ip access-group <name> in/out` |
| **专家扩展 ACL（2700~2899 / 命名）** | **源/目 MAC + VLAN + EtherType + IP + 端口** | 精准封禁私接路由器 MAC、防 ARP 欺骗、按时段管控教室/办公区 | `expert access-group <name> in` |

```cisco
! 1. 定义工作日办公时间段（结合 NTP 确保时间准确）
time-range WORK-HOURS
 periodic weekdays 08:30 to 18:00
 exit

! 2. 配置专家扩展 ACL：工作时间禁止特定主机访问外网游戏端口，同时封禁违规私接 MAC
expert access-list extended EXP-OFFICE-CTRL
 10 deny ip host 10.10.10.88 any any eq 27015 time-range WORK-HOURS
 20 deny 0806 host aabb.ccdd.eeff any any any
 30 permit ip any any any any

! 3. 下发至接入端口入方向（RGOS 交换机硬件 ACL 推荐尽量部署在 in 方向以节省芯片 TCAM 资源）
interface GigabitEthernet 0/5
 expert access-group EXP-OFFICE-CTRL in
```

> **TCAM 硬件容量与隐式拒绝陷阱**：所有 ACL 末尾均隐含一条 **`deny any`**，写黑名单规则时务必在末尾显式补写 `permit ip any any`！此外，交换机 ACL 下发至硬件 TCAM 芯片，切勿将上千条零散单 IP 规则重复绑定到几十个端口，应尽量使用掩码聚合网段，并通过 `show access-lists summary` 关注硬件表项余量。

## QoS 流量监管、优先级队列与端口限速（MQC）

面对视频会议、VoIP 语音与大文件下载抢占出口带宽的场景，RGOS 通过 **MQC（Modular QoS CLI：`class-map` 分类 → `policy-map` 策略 → `service-policy` 应用）** 实现端到端差分服务。**在锐捷交换机上部署 QoS 前，必须全局启用 `mls qos`！**

```cisco
! 1. 全局启用硬件 QoS 引擎
mls qos

! 2. 分类：识别语音（DSCP EF/46）、视频会议（AF41/34）与高占用下载流量
class-map match-any CM-VOICE
 match ip dscp ef
class-map match-any CM-VIDEO
 match ip dscp af41
class-map match-any CM-BULK
 match access-group name ACL-P2P-BULK

! 3. 制定调度与限速策略：语音严格优先队列（PQ），视频保底 30%，下载限速 50Mbps
policy-map PM-QOS-WAN
 class CM-VOICE
  priority 10000
 class CM-VIDEO
  bandwidth percent 30
 class CM-BULK
  police 50000 100000 exceed-action drop
 class class-default
  fair-queue

! 4. 在汇聚/出口接口信任上游 DSCP 标记并挂载出方向调度策略
interface GigabitEthernet 0/24
 mls qos trust dscp
 service-policy output PM-QOS-WAN

! 5. 接入交换机对普通终端接口做简单上下行硬限速（示例：限制 100Mbps，突发 2MB）
interface range GigabitEthernet 0/1-20
 rate-limit input 102400 2048
 rate-limit output 102400 2048
```

## 锐捷特色 NFPP（基础网络保护策略）防泛洪与保 CPU

普通交换机在遭遇内网中毒主机发送海量 **ARP 扫描、DHCP 耗尽攻击、ICMP 泛洪或伪造协议报文**时，送往主控 CPU 的报文瞬间打满 CPU 导致 OSPF/VSU/管理全面瘫痪。锐捷独有的 **NFPP（Network Foundation Protection Policy）** 结合 **CPP（CPU Protect Policy）** 实现了双层防御：
1. **硬件限速（`rate-limit`）**：按源 MAC / 源 IP / 端口限制各类协议报文上送 CPU 的速率。
2. **攻击检测与硬件自动隔离（`attack-threshold` + `isolate-period`）**：一旦某源 MAC/IP 发包速率越过攻击阈值，交换机立即在 **ASIC 芯片中下发硬件黑洞表项**直接丢弃其报文（不消耗任何 CPU），并上报 `%NFPP_ARP_GUARD-4-DOS_DETECTED` 告警日志！

```cisco
! 进入 NFPP 全局保护视图配置 ARP / DHCP / ICMP 防护基线
nfpp
 ! 1. ARP 防护：单 MAC 限速 10 pps，超 20 pps 判定攻击并硬件隔离 300 秒
 arp-guard enable
 arp-guard rate-limit per-src-mac 10
 arp-guard attack-threshold per-src-mac 20
 arp-guard isolate-period 300
 arp-guard scan-threshold 25

 ! 2. DHCP 防护：防止私接或恶意主机发起 DHCP Discover 耗尽地址池
 dhcp-guard enable
 dhcp-guard rate-limit per-port 20
 dhcp-guard attack-threshold per-port 50
 dhcp-guard isolate-period 300

 ! 3. ICMP 与 IP 扫描防护（防止内网大规模 Ping 扫段冲击三层网关 CPU）
 icmp-guard enable
 icmp-guard rate-limit per-src-ip 15
 icmp-guard attack-threshold per-src-ip 30
 ip-guard enable
 exit

! 【极其关键】在核心上联口、服务器聚合口、虚拟化宿主机口及 AC 接口关闭/放宽 NFPP 检测，防止误隔离！
interface AggregatePort 1
 no nfpp arp-guard enable
 no nfpp dhcp-guard enable
 no nfpp icmp-guard enable
```

> **NFPP 生产头号踩坑点（必读）**：上联 Trunk 口、路由器互联口、VMware/KVM 宿主机口以及大型无线 AP 接口会聚合数十上百台终端的 ARP/DHCP 报文，**极易触碰默认单口/单 MAC 阈值导致整个楼层或宿主机被硬件隔离断网！** 务必在所有级联上行口与网关/服务器互联口显式关闭 `no nfpp arp-guard enable`（或配置 `trusted-host` 白名单），只让 NFPP 精准守卫接入边缘终端端口。

## ACL、QoS 与 NFPP 排查验证命令

```cisco
! 查看 ACL 命中统计与接口挂载状态
show access-lists
show expert access-lists

! 查看 QoS 策略各队列转发/超限丢包计数
show policy-map interface GigabitEthernet 0/24

! 查看 NFPP 当前被隔离的异常主机 MAC/IP、触发日志及 CPU 保护队列丢包
show nfpp arp-guard summary
show nfpp arp-guard hosts
show nfpp dhcp-guard hosts
show nfpp log buffer
show cpu-protect

! 确认为误报或主机杀毒完成后，手工立即解除隔离（无需等待 isolate-period 倒计时）
clear nfpp arp-guard hosts
```
