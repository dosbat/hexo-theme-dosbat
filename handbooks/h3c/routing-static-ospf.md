## 静态路由联动 Track / NQA / BFD

传统静态路由仅感知本地直连接口物理 Up/Down。当经过光电转换器、运营商专线或中间二层交换机时，对端已断但本端接口依然 Up，静态路由不会撤销从而造成**路由黑洞**。生产环境必须采用 **NQA + Track**（跨多跳公网探活）或 **BFD**（直连毫秒级感知）：

| 联动方案 | 检测速度 | 适用链路场景 | 对端配合要求 |
| :--- | :--- | :--- | :--- |
| **NQA + Track** | 秒级（通常 3~6s） | 互联网双线出口、跨多跳网关、无 BFD 条件的运营商线路 | 无需对端配置（仅需目标 IP 响应 ICMP/TCP/DNS） |
| **静态路由 + BFD** | 毫秒级（50~300ms） | 数据中心互联、MSTP/裸纤点对点专线 | BFD Control 需双方配置；**BFD Echo 模式仅需单端配置** |

### 方案一：双出口静态路由联动 NQA + Track

```text
# 1. 配置 NQA ICMP 探测任务（每 2 秒探测一次，连续失败 3 次触发联动）
system-view
nqa entry admin isp_ct
 type icmp-echo
  destination ip 202.100.1.1
  source ip 202.100.1.2
  frequency 2000
  probe timeout 1000
  reaction 1 checked-element probe-fail threshold-type consecutive 3 action-type trigger-only
 quit
quit
nqa schedule admin isp_ct start-time now lifetime forever

# 2. 创建 Track 项绑定 NQA Reaction 1
track 1 nqa entry admin isp_ct reaction 1

# 3. 主链路绑定 Track 1（优先级 60），备链路设浮动优先级 80
ip route-static 0.0.0.0 0 202.100.1.1 track 1 preference 60 description ISP_CT_MAIN
ip route-static 0.0.0.0 0 218.85.1.1 preference 80 description ISP_CU_BACKUP
```

### 方案二：专线静态路由联动 BFD 单臂回声（Echo 模式）

```text
# 指定 BFD Echo 源地址（建议使用本机互联口之外的 Loopback，避免触发对端 ICMP 重定向）
bfd echo-source-ip 10.255.0.1

# 静态路由直接关联 BFD Echo（必须同时指定出接口与下一跳）
ip route-static 10.20.0.0 16 GigabitEthernet1/0/1 172.16.1.2 bfd echo-packet
```

> **踩坑预警**：使用 NQA 探测公网网关或 DNS（如 `223.5.5.5`）时，若本机有多条默认路由，**务必为探测目标 IP 单独写一条指定出接口和下一跳的 `/32` 静态路由**，否则主链路切换后探测报文可能绕道备链路依然 Ping 通，导致主备路线反复震荡（路由震荡环）！

## 策略路由（Policy-Based-Route）多出口精细选路

当需要根据**源网段、应用端口或业务类型**覆盖常规路由表（例如办公网走电信、研发测试走联通，或特定内网流量强制引流至安全审计设备）时，使用 Comware PBR：

```text
# 1. 定义匹配不同业务源网段的 ACL
acl advanced 3101
 rule 10 permit ip source 10.10.10.0 0.0.0.255 destination any
quit
acl advanced 3102
 rule 10 permit ip source 10.10.20.0 0.0.0.255 destination any
quit
# 排除内网互访流量（关键！避免内网互访也被强行扔给公网出口）
acl advanced 3100
 rule 10 permit ip source 10.0.0.0 0.255.255.255 destination 10.0.0.0 0.255.255.255
quit

# 2. 编排策略路由（node 5 优先放行内网走普通路由表，node 10/20 分别绑定 Track）
policy-based-route PBR_MULTI_ISP permit node 5
 if-match acl 3100
 # 不写 apply 动作即直接跳过 PBR，回退查询常规 FIB 路由表
quit
policy-based-route PBR_MULTI_ISP permit node 10
 if-match acl 3101
 apply next-hop 202.100.1.1 track 1
quit
policy-based-route PBR_MULTI_ISP permit node 20
 if-match acl 3102
 apply next-hop 218.85.1.1
quit

# 3. 在内网流量入接口下应用策略路由（注意方向为入方向生效）
interface Vlan-interface 10
 ip policy-based-route PBR_MULTI_ISP
quit
```

## OSPF 多区域规划、特殊区域与安全认证

中大型园区与数据中心普遍采用 OSPF 作为 IGP。为控制 LSDB 规模、隔离链路抖动，需合理划分骨干区域 `Area 0` 与常规/特殊非骨干区域：

| 区域类型 | 阻断的 LSA | 下发默认路由方式 | 典型场景 |
| :--- | :--- | :--- | :--- |
| **Stub（末节区域）** | Type 4、Type 5 | ABR 自动生成 Type 3 缺省 LSA | 仅单/双归属核心、无外部路由引入的分支汇聚 |
| **Totally Stub** | Type 3（除缺省）、4、5 | ABR 仅下发一条 Type 3 缺省路由 | **接入汇聚首选**，LSDB 最精简 |
| **NSSA（次末节区域）** | Type 4、Type 5（允许本地 Type 7 引入） | 需在 ABR 配 `nssa default-route-advertise` 或 `no-summary` | 分支需引入静态/直连外部路由（如防火墙/专线） |

```text
# 1. 调优参考带宽为 100Gbps（默认 100Mbps 会导致千兆/万兆/百G 链路的 Cost 全等于 1！）
ospf 1 router-id 10.255.0.1
 bandwidth-reference 100000
 silent-interface all                  # 默认所有接口静默，防止终端接入网段收发 Hello
 undo silent-interface Ten-GigabitEthernet1/0/49
 undo silent-interface Ten-GigabitEthernet1/0/50

 # 2. 骨干区域开启 MD5 密文认证
 area 0.0.0.0
  authentication-mode md5
  network 10.255.0.1 0.0.0.0
  network 172.16.0.0 0.0.0.3
 quit

 # 3. 非骨干区域配置为 Totally NSSA 并做区域间路由汇总（大幅缩减路由表）
 area 0.0.0.10
  nssa no-summary
  abr-summary 10.10.0.0 255.255.0.0
  network 10.10.0.0 0.0.255.255
 quit
quit

# 4. 互联接口配置点对点网络类型（免 DR 选举秒收敛）、MD5 密钥与 BFD 联动
interface Ten-GigabitEthernet1/0/49
 ospf network-type p2p
 ospf authentication-mode md5 1 cipher H3cOspf@2026
 ospf bfd enable
quit
```

> **OSPF 邻接建不起来六大高频排错项**：
> 1. **卡在 `Init`/`Attempt`**：单向链路故障、ACL 拦截协议号 `89` 或组播 `224.0.0.5`、MD5 认证密钥/Key-ID 不一致。
> 2. **卡在 `2-Way`**：两端均为广播网且 `ospf dr-priority 0` 导致无法选出 DR。
> 3. **卡在 `ExStart`/`Exchange`**：**接口 MTU 不一致**（最常见于华三互联思科/防火墙或经过 GRE/IPsec 隧道），可在接口配 `ospf mtu-enable` 核查或统一调整 MTU。
> 4. **邻居无法建立（静默丢弃）**：区域号不一致、Hello/Dead 计时器不等、Stub/NSSA 标志位（E/N bit）不匹配、掩码长度不一致或 Router-ID 冲突。

## 路由与 OSPF 诊断核验命令

```text
display nqa result                           # 查看 NQA 探测成功率与 RTT 时延
display track all                            # 确认 Track 当前状态（Positive/Negative）
display bfd session                          # 核对 BFD 会话是否处于 Up 及检测间隔
display ip policy-based-route statistics interface Vlan-interface 10  # 检查 PBR 命中计数
display ospf peer brief                      # 查看 OSPF 邻居状态（正常应为 Full）
display ospf error                           # 精准定位错包原因（Bad auth / MTU mismatch / Area mismatch）
display ip routing-table protocol ospf       # 验证 OSPF 路由表与等价多路径（ECMP）
```
