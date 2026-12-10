## ACL 编号体系与匹配规则规范

Comware V7/V9 将 ACL 按匹配维度严格划分为四个编号区间，并支持可读性更强的**命名 ACL**（生产推荐命名 ACL + `step 5` 步长方便后续插队）：

| ACL 类型 | 编号范围 | 匹配能力 | 典型用途 |
| :--- | :--- | :--- | :--- |
| **Basic（基本 ACL）** | `2000 ~ 2999` | 仅源 IPv4 地址、分片标记、时间段 | VTY 远程管理控制、SNMP 源限制、路由策略匹配 |
| **Advanced（高级 ACL）** | `3000 ~ 3999` | 源/目 IP、协议号、TCP/UDP 端口、DSCP、TCP Flag | `packet-filter` 包过滤、PBR、QoS 流分类、NAT 过滤 |
| **MAC / Layer 2 ACL** | `4000 ~ 4999` | 源/目 MAC、VLAN ID、以太网帧类型（EtherType） | 二层协议过滤、特定终端 MAC 准入控制 |
| **User-defined（自定义）** | `5000 ~ 5999` | 按报文偏移量匹配任意十六进制字节特征 | 特定协议载荷过滤、应急特征拦截 |

```text
# 命名高级 ACL 标准模板（开启 counting 方便排错时查看每条规则精确命中包数）
system-view
acl advanced name ACL_FINANCE_IN
 description Restrict Finance VLAN Access
 step 5
 rule 5 permit tcp source 10.10.30.0 0.0.0.255 destination 10.20.50.10 0 destination-port eq 443 counting
 rule 10 deny ip source 10.10.30.0 0.0.0.255 destination 10.20.0.0 0.0.255.255 counting logging
 rule 100 permit ip counting
quit

# 在交换机 VLAN 接口入方向应用包过滤（注：SecPath 防火墙优先用 Security-Policy 而非 packet-filter）
interface Vlan-interface 30
 packet-filter name ACL_FINANCE_IN inbound
quit
```

> **隐式规则差异提醒**：在 Comware 中，**`packet-filter` 接口包过滤的默认末尾隐式动作是 `permit`**（未匹配任何规则则放行！这与 Cisco IOS / 华三防火墙 Security-Policy 默认 `deny` 截然不同）；但在 **Route-Policy、NAT、VTY ACL** 中未匹配则默认拒绝。因此编写 `packet-filter` ACL 时务必显式写明末尾 `deny ip` 或 `permit ip`！

## QoS Policy（MQC 三段式流量治理）

为保障语音视频会议、数据库同步等关键业务在广域网/核心拥塞时不丢包、低抖动，Comware 采用标准 **MQC（Modular QoS CLI）** 三段式架构：**流分类（Classifier）→ 流行为（Behavior）→ QoS 策略（Policy）**。

```text
# 1. 定义流分类：优先识别实时语音（DSCP EF）与关键 ERP 业务，限制访客网段
acl advanced 3201
 rule 10 permit ip source 10.99.0.0 0.0.0.255
quit
traffic classifier TC_VOICE operator or
 if-match dscp ef
quit
traffic classifier TC_GUEST operator and
 if-match acl 3201
quit

# 2. 定义流行为：语音重标记 EF 并分配严格优先队列；访客实施 CAR 令牌桶限速 20Mbps
traffic behavior TB_VOICE
 remark dscp ef
 queue ef bandwidth pct 20
quit
traffic behavior TB_GUEST
 car cir 20000 cbs 1250000 green pass red discard
 accounting packet
quit

# 3. 绑定为 QoS 策略并应用到出口物理接口
qos policy QP_WAN_OUT
 classifier TC_VOICE behavior TB_VOICE
 classifier TC_GUEST behavior TB_GUEST
quit
interface GigabitEthernet1/0/3
 qos apply policy QP_WAN_OUT outbound
quit
```

- **硬件队列调度选型**：在交换机端口直接调度 8 个硬件队列（Queue 0~7）时，推荐 **`qos wfq` + 最高队列 SP（严格优先）混合调度**（`qos sp` 仅给语音/协议控制队列，其余队列按权重分配带宽），避免纯 SP 调度导致大流量高优先级业务将低优先级队列彻底饿死。

## 园区接入层安全准入与二层防欺骗加固

接入层交换机直接暴露在办公工位，极易面临私接路由器（私设 DHCP 服务器）、ARP 中间人欺骗与非法终端入网风险，生产环境应落地 **"DHCP Snooping + ARP Detection + IP Source Guard + 802.1X/MAB"** 四层防护：

### 1. DHCP Snooping 与 ARP Detection（DAI）防私设与防欺骗

```text
# 全局开启 DHCP Snooping 并持久化绑定表（防设备重启后绑定表丢失导致合法终端断网）
dhcp snooping enable
dhcp snooping binding database filename flash:/dhcp-snoop.db
dhcp snooping binding database update interval 600

# 在核心/汇聚上联 Trunk 口配置双信任（Trust），接入下联口默认 Untrust
interface Bridge-Aggregation 1
 dhcp snooping trust
 arp detection trust
quit

# 在接入业务 VLAN 开启 ARP 检测，联动校验 DHCP Snooping 表项（同时防伪造 MAC/IP）
vlan 10
 arp detection enable
quit
arp detection validate src-mac dst-mac ip

# 接入端口开启 IP Source Guard（防手工静态改 IP 盗用他人地址）及 ARP 限速防泛洪
interface range GigabitEthernet1/0/1 to GigabitEthernet1/0/48
 ip verify source ip-address mac-address
 arp rate-limit enable
 arp rate-limit 30
quit
```

> **踩坑预警**：若某业务 VLAN 内存在**手动配置静态 IP 的打印机或服务器**，开启 `arp detection enable` 或 `ip verify source` 后它们将因不在 DHCP Snooping 表中而**立刻断网**！必须提前为静态 IP 设备录入静态绑定：`user-bind ip-address 10.10.0.50 mac-address 00e0-fc12-3456 vlan 10`，或直接将服务器划入独立无 DAI 限制的服务器 VLAN。

### 2. 802.1X 准入认证与 MAB 哑终端逃生

```text
# 启用全局 802.1X（采用 EAP 透传给 RADIUS/iMC/ISE 服务器认证）
dot1x
dot1x authentication-method eap

# 接入端口启用基于 MAC 的 802.1X，认证超时降级 MAC 认证（适配打印机/摄像头），RADIUS 宕机逃生至 Critical VLAN
interface range GigabitEthernet1/0/1 to GigabitEthernet1/0/24
 dot1x
 dot1x port-method macbased
 mac-authentication
 dot1x guest-vlan 900
 dot1x critical vlan 10
quit
```

## ACL、QoS 与准入安全诊断命令

```text
display acl name ACL_FINANCE_IN               # 检查每条 ACL 规则的匹配计数（matches）
display qos policy interface GigabitEthernet1/0/3 outbound  # 核查 QoS 命中包数与 CAR 丢包（Red discard）
display dhcp snooping binding                 # 查看已学习的合法终端 IP-MAC-VLAN-Port 绑定表
display arp detection statistics              # 排查是否存在被 DAI 拦截丢弃的非法/静态 ARP 报文
display dot1x connection                      # 查看当前 802.1X 在线认证终端与授权 VLAN
```
