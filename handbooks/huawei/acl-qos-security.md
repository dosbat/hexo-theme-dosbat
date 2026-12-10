## 华为 ACL 编号体系、通配符与隐含规则

华为 VRP 中的 **ACL（访问控制列表）**不仅是流过滤工具，更是策略路由（PBR）、QoS 限速、NAT、VTY 权限与路由过滤的基础匹配组件。精准掌握编号区间与执行逻辑至关重要：

| ACL 类型 | 编号区间 | 可匹配字段 | 典型应用场景 |
| :--- | :--- | :--- | :--- |
| **基本 ACL（Basic）** | `2000 ~ 2999` | 仅**源 IP**、分片标志、生效时间段 | VTY 远程登录来源限制、SNMP 网管限制、简单源 NAT |
| **高级 ACL（Advanced）** | `3000 ~ 3999` | **源/目 IP**、协议号、**源/目端口**、TCP Flag、DSCP/ToS | 接口流过滤（`traffic-filter`）、MQC 限速分类、PBR 策略路由 |
| **二层 ACL（Layer 2）** | `4000 ~ 4999` | **源/目 MAC**、以太帧类型（如 `0x0806` ARP）、VLAN ID、802.1p | 封禁特定 MAC、二层协议报文限速 |

> **关键行为差异（必考避坑点）**：
> 1. **步长（Step）默认 5**：`rule 5`、`rule 10` 自动留空，方便后期在中间插入精确规则。
> 2. **隐含末尾规则因调用模块而异**：在交换机接口 `traffic-filter` 中，华为默认隐含末尾 **permit any**（未命中任何规则的流量放行）；但在 `VTY inbound` 或 `route-policy` 中未命中则默认 **deny**！生产最佳实践是在 ACL 末尾**显式写出 `rule 1000 deny` 或 `permit`**，绝不依赖模糊的默认行为。
> 3. **通配符掩码（Wildcard Mask）**：`0` 表示严格匹配、`1` 表示任意忽略，支持非连续掩码（如 `10.10.0.0 0.0.254.255` 精准匹配所有**偶数子网**）。

## MQC 流分类与 QoS 限速/优先级重标记实战

华为交换机/路由器全面采用 **MQC（Modular QoS CLI）三步模型**：`traffic classifier`（流分类）→ `traffic behavior`（流行为：限速 CAR / 重标记 DSCP / 丢弃 / 镜像）→ `traffic policy`（流策略绑定并下发接口）。

下面以生产典型需求为例：**对语音视频（DSCP EF / 特定网段）保障高优先级重标记，同时对访客网段总带宽限速 100Mbps（防 BT/视频抢占办公出口）**：

```text
# 1. 定义匹配访客网段与语音流量的高级 ACL
[AGG-SW] acl 3201
[AGG-SW-acl-adv-3201] rule 5 permit ip source 10.10.99.0 0.0.0.255
[AGG-SW-acl-adv-3201] quit
[AGG-SW] acl 3202
[AGG-SW-acl-adv-3202] rule 5 permit udp destination-port range 16384 32767
[AGG-SW-acl-adv-3202] quit

# 2. 定义流分类（支持 operator or / and 组合条件）
[AGG-SW] traffic classifier C_GUEST operator or
[AGG-SW-classifier-C_GUEST] if-match acl 3201
[AGG-SW-classifier-C_GUEST] quit
[AGG-SW] traffic classifier C_VOICE operator or
[AGG-SW-classifier-C_VOICE] if-match acl 3202
[AGG-SW-classifier-C_VOICE] quit

# 3. 定义流行为（CAR 限速单位 kbps：100Mbps = 102400 kbps；语音重标记为 DSCP EF 46）
[AGG-SW] traffic behavior B_LIMIT_100M
[AGG-SW-behavior-B_LIMIT_100M] car cir 102400 pir 120000 green pass yellow pass red discard
[AGG-SW-behavior-B_LIMIT_100M] statistic enable               # 开启命中字节/包计数，排障刚需！
[AGG-SW-behavior-B_LIMIT_100M] quit

[AGG-SW] traffic behavior B_MARK_VOICE
[AGG-SW-behavior-B_MARK_VOICE] remark dscp ef
[AGG-SW-behavior-B_MARK_VOICE] statistic enable
[AGG-SW-behavior-B_MARK_VOICE] quit

# 4. 组合流策略并下发至接口（或全局/VLAN 视图）
[AGG-SW] traffic policy P_QOS_EDGE
[AGG-SW-trafficpolicy-P_QOS_EDGE] classifier C_VOICE behavior B_MARK_VOICE precedence 5
[AGG-SW-trafficpolicy-P_QOS_EDGE] classifier C_GUEST behavior B_LIMIT_100M precedence 10
[AGG-SW-trafficpolicy-P_QOS_EDGE] quit

[AGG-SW] interface XGigabitEthernet 0/0/1
[AGG-SW-XGigabitEthernet0/0/1] traffic-policy P_QOS_EDGE inbound
```

> **出口拥塞队列调度补充**：打标 `DSCP EF` 仅在入口标记优先级，需在上行拥塞出口配置 `qos trust dscp` 及队列调度（如 `qos queue 5 pq` 严格优先队列保障语音零抖动，其余数据队列走 `wfq` 加权公平队列防饿死）。

## 接入层“安全铁三角”：DHCP Snooping、DAI、IPSG 与端口安全

园区接入层最常见的内网故障与攻击包括：**员工私接家用小路由器开启 DHCP 导致全楼段获取假网关断网**、**ARP 欺骗中间人攻击**、**私设静态 IP 冲突**以及**MAC 地址泛洪打爆交换机转发表**。生产环境通过以下四项联动特性彻底根治：

| 防护特性 | 核心防御目标 | 关键依赖与核心原则 |
| :--- | :--- | :--- |
| **DHCP Snooping** | 杜绝私接 rogue DHCP 服务器 | **仅将上联核心/汇聚的 Trunk 口设为 `trusted`**，其余下联口默认 `untrusted` 丢弃 DHCP Offer/ACK，并自动生成 **DHCP Snooping 绑定表（IP+MAC+VLAN+端口）** |
| **DAI（动态 ARP 检测）** | 阻断 ARP 欺骗与网关仿冒 | 依托 DHCP Snooping 绑定表校验所有 ARP 报文，源 IP/MAC 与表项不符直接丢弃 |
| **IPSG（IP 源防攻击）** | 杜绝私改静态 IP 绕过认证/冲突 | 依托绑定表（动态+静态手工绑定）校验三层 IP 数据包，未绑定主机发不出任何业务流量 |
| **端口安全（Port-Security）** | 防止私接 Hub/小交换机及 MAC 泛洪 | 限制单端口最大学习 MAC 数（如 `max-mac-num 2`），超限触发 `restrict`（丢包告警）或 `shutdown` |

```text
# === 园区接入交换机二层安全加固标准模板 ===
# 1. 全局开启 DHCP Snooping 并生成绑定表
[ACC-SW] dhcp enable
[ACC-SW] dhcp snooping enable

# 2. 仅在上联核心的聚合口开启信任（Trusted），防止合法 DHCP 响应被误杀！
[ACC-SW] interface Eth-Trunk 1
[ACC-SW-Eth-Trunk1] dhcp snooping trusted
[ACC-SW-Eth-Trunk1] quit

# 3. 业务 VLAN 内开启 DHCP Snooping、DAI 与防 ARP 泛洪限速
[ACC-SW] vlan 20
[ACC-SW-vlan20] dhcp snooping enable
[ACC-SW-vlan20] arp anti-attack check user-bind enable        # 启用 DAI 动态 ARP 校验
[ACC-SW-vlan20] quit

# 4. 终端接入端口批量加固（IPSG + 端口安全 + 广播风暴抑制）
[ACC-SW] interface range GigabitEthernet 0/0/1 to GigabitEthernet 0/0/48
[ACC-SW-port-group] ip source check user-bind enable          # 启用 IPSG 源 IP 绑定校验
[ACC-SW-port-group] port-security enable
[ACC-SW-port-group] port-security max-mac-num 2               # 兼顾 IP 话机 + PC 串联场景
[ACC-SW-port-group] port-security protect-action restrict     # 超限丢包并上报告警，避免误 shutdown 增运维量
[ACC-SW-port-group] broadcast-suppression 10                  # 限制广播报文占比不超过 10%
[ACC-SW-port-group] quit

# 5. 对必须配静态 IP 的打印机/门禁，手工添加静态绑定表（否则开启 IPSG/DAI 后会被阻断！）
[ACC-SW] user-bind static ip-address 10.10.20.200 mac-address 5489-9811-2233 interface GigabitEthernet 0/0/48 vlan 20
```

## 验证与排错命令

```text
# 验证 MQC 流策略命中字节数与丢包数（判断是否限速生效）
display traffic policy statistics interface XGigabitEthernet 0/0/1 inbound

# 验证 DHCP Snooping 绑定表、DAI/IPSG 丢包统计与端口安全状态
display dhcp snooping user-bind all
display arp anti-attack check user-bind dropped-packet        # 查看哪些端口触发了 ARP 拦截
display ip source check user-bind statistics
display port-security mac-address
```
