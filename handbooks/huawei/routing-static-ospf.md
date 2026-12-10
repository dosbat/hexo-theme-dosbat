## 静态路由联动 NQA 与 BFD 毫秒级切换

企业双线出口（如主链电信专线 + 备链联通专线）如果只配置普通浮动静态路由（修改 `preference`，默认静态路由优先级为 `60`），会面临经典的**“非直连黑洞故障”**：当运营商局端光猫死机或上联二层链路中断时，我方路由器物理口依然保持 `UP`，主静态路由不会撤销，导致全网业务中断而无法切换至备用线路。

华为提供 **NQA（网络质量分析）**与 **BFD（双向转发检测）**两种联动手段：

| 联动方案 | 典型检测周期 | 对端配合要求 | 适用场景 |
| :--- | :--- | :--- | :--- |
| **静态路由 + NQA（ICMP）** | 秒级（通常 `3~10s`） | **无需运营商配合**（仅需对端网关或公网稳定 IP 可 Ping） | 互联网出口双线路主备逃生、非受控第三方专线 |
| **静态路由 + BFD** | 毫秒级（最低 `10ms × 3 = 30ms`） | **需要两端同时开启 BFD**（单臂回声模式仅需对端支持三层转发） | 总部-分支自建专线、金融核心网、数据中心网关互备 |

### 实战 1：双出口静态路由联动 NQA 自动切换

```text
# 1. 定义 ICMP 探测实例，探测主线路下一跳（或运营商核心 DNS/探测点）
[GW-AR] nqa test-instance admin isp1_check
[GW-AR-nqa-admin-isp1_check] test-type icmp
[GW-AR-nqa-admin-isp1_check] destination-address ipv4 202.96.1.1
[GW-AR-nqa-admin-isp1_check] source-interface GigabitEthernet 0/0/1
[GW-AR-nqa-admin-isp1_check] frequency 5            # 每 5 秒探测一轮
[GW-AR-nqa-admin-isp1_check] probe-count 3          # 每轮发 3 个包
[GW-AR-nqa-admin-isp1_check] timeout 2              # 单包超时 2 秒
[GW-AR-nqa-admin-isp1_check] start now
[GW-AR-nqa-admin-isp1_check] quit

# 2. 主路由绑定 NQA（优先级默认 60），备路由设较低优先级 80
[GW-AR] ip route-static 0.0.0.0 0.0.0.0 GigabitEthernet0/0/1 202.96.1.1 track nqa admin isp1_check
[GW-AR] ip route-static 0.0.0.0 0.0.0.0 GigabitEthernet0/0/2 119.145.1.1 preference 80
```

> **NQA 探测目标避坑**：切忌在 NQA 中探测自身需要依赖默认路由才能到达的远端公网 IP 而**不指定出接口/明细主机路由**！如果主路断了，NQA 探测包会经由备路由绕通，导致 NQA 误判主路恢复，瞬间切回主路再次中断，引发恶性路由震荡。务必为探测目标补一条指向主出口的 `/32` 静态明细路由。

### 实战 2：静态路由联动静态 BFD 会话

```text
[CORE-A] bfd
[CORE-A-bfd] quit
[CORE-A] bfd to_core_b bind peer-ip 10.0.12.2 interface Vlanif 12
[CORE-A-bfd-session-to_core_b] discriminator local 101
[CORE-A-bfd-session-to_core_b] discriminator remote 201
[CORE-A-bfd-session-to_core_b] min-tx-interval 100
[CORE-A-bfd-session-to_core_b] min-rx-interval 100
[CORE-A-bfd-session-to_core_b] detect-multiplier 3     # 300ms 内无响应立刻切流
[CORE-A-bfd-session-to_core_b] commit
[CORE-A-bfd-session-to_core_b] quit
[CORE-A] ip route-static 172.16.0.0 16 10.0.12.2 track bfd-session to_core_b
```

## 基于 MQC 的策略路由（PBR）双出口分流

传统路由表仅依据**目的 IP** 查表转发；当需要“办公网走联通、生产 VIP 服务器走电信”或“特定源网段绕过核心直送防火墙清洗”时，必须启用**接口策略路由（Interface PBR）**。在华为交换机上，接口 PBR 统一通过 **MQC（模块化 QoS 命令行）**实现：

```text
# 1. 匹配需定向分流的源网段（注意：必须先放行内网互访流量，避免内网流量被强行送往外网！）
[CORE-SW] acl 3100
[CORE-SW-acl-adv-3100] rule 5 permit ip source 10.10.0.0 0.0.255.255 destination 10.0.0.0 0.255.255.255
[CORE-SW-acl-adv-3100] quit
[CORE-SW] acl 3101
[CORE-SW-acl-adv-3101] rule 10 permit ip source 10.10.20.0 0.0.0.255 destination any
[CORE-SW-acl-adv-3101] quit

# 2. 定义流分类与流行为（内网互访 permit 按正常路由表走，外网重定向并联动 NQA 防黑洞）
[CORE-SW] traffic classifier c_inner
[CORE-SW-classifier-c_inner] if-match acl 3100
[CORE-SW-classifier-c_inner] quit
[CORE-SW] traffic classifier c_vip_out
[CORE-SW-classifier-c_vip_out] if-match acl 3101
[CORE-SW-classifier-c_vip_out] quit

[CORE-SW] traffic behavior b_permit
[CORE-SW-behavior-b_permit] permit
[CORE-SW-behavior-b_permit] quit
[CORE-SW] traffic behavior b_to_isp2
[CORE-SW-behavior-b_to_isp2] redirect ip-nexthop 119.145.1.1 track nqa admin isp2_check
[CORE-SW-behavior-b_to_isp2] quit

# 3. 绑定流策略并应用在流量进入的三层/二层入接口（Inbound）
[CORE-SW] traffic policy p_dual_isp
[CORE-SW-trafficpolicy-p_dual_isp] classifier c_inner behavior b_permit precedence 5
[CORE-SW-trafficpolicy-p_dual_isp] classifier c_vip_out behavior b_to_isp2 precedence 10
[CORE-SW-trafficpolicy-p_dual_isp] quit

[CORE-SW] interface Vlanif 20
[CORE-SW-Vlanif20] traffic-policy p_dual_isp inbound
```

## OSPF 多区域规划、特殊区域与生产加固

### 华为 OSPF 生产设计核心规范

1. **手动指定 Router-ID**：严禁放任系统自动选举，必须使用规划好的 `LoopBack0` IP 手动固定 `ospf 1 router-id 10.255.0.1`，防止接口变动导致重启后 Router-ID 变化引发全网 SPF 重算。
2. **调整参考带宽**：默认参考带宽仅 `100 Mbit/s`，在千兆/万兆/100G 园区网中所有链路 Cost 都会被算成 `1`，丧失选路区分度。必须全网统一执行 `bandwidth-reference 100000`（单位 Mbit/s，对应 100G）。
3. **静默业务网关接口（Silent-Interface）**：接入用户网段的 `Vlanif` 必须配为 `silent-interface`，只通告网段路由而不收发 Hello 报文，杜绝终端伪造 OSPF 邻居注入恶意路由。
4. **点到点互联改网络类型**：两台三层设备通过独立 VLAN 互联时，将接口改为 `ospf network-type p2p`，跳过 DR/BDR 40 秒等待时间，实现毫秒级邻接收敛且减少 2 类 LSA。

### 特殊区域路由精简对比

| 区域类型 | 阻断的 LSA 类型 | 自动下发默认路由 | 核心命令（区域内所有设备一致） | 适用场景 |
| :--- | :--- | :--- | :--- | :--- |
| **Stub** | Type 4 / 5 | Type 3 默认路由（ABR） | `stub` | 单出口分支区域，无需引入外部路由 |
| **Totally Stub** | Type 3 / 4 / 5 | Type 3 默认路由（ABR） | ABR 配 `stub no-summary`，其余 `stub` | 极致精简分支路由表，路由条目压至个位数 |
| **NSSA** | Type 4 / 5 | 需显式配 `default-route-advertise` | `nssa` | 分支区域需本地引入静态/直连外部路由（以 Type 7 传给 ABR 转 Type 5） |
| **Totally NSSA** | Type 3 / 4 / 5 | Type 3 默认路由（ABR） | ABR 配 `nssa no-summary`，其余 `nssa` | 分支既有外部路由引入、又不想接收骨干海量明细路由 |

### 生产级 OSPF 多区域 + 认证 + BFD 联动模板

```text
[CORE-ABR] ospf 1 router-id 10.255.0.1
[CORE-ABR-ospf-1] bandwidth-reference 100000
[CORE-ABR-ospf-1] bfd all-interfaces enable              # 全接口联动 BFD 实现毫秒级感知邻居失效
[CORE-ABR-ospf-1] silent-interface Vlanif 20
[CORE-ABR-ospf-1] area 0.0.0.0
[CORE-ABR-ospf-1-area-0.0.0.0] authentication-mode hmac-sha256 1 cipher Ospf@Area0#2026
[CORE-ABR-ospf-1-area-0.0.0.0] network 10.255.0.1 0.0.0.0
[CORE-ABR-ospf-1-area-0.0.0.0] network 10.0.12.0 0.0.0.3
[CORE-ABR-ospf-1-area-0.0.0.0] quit
[CORE-ABR-ospf-1] area 0.0.0.10
[CORE-ABR-ospf-1-area-0.0.0.10] nssa no-summary          # 设为 Totally NSSA 精简分支表项
[CORE-ABR-ospf-1-area-0.0.0.10] abr-summary 10.10.0.0 255.255.0.0
[CORE-ABR-ospf-1-area-0.0.0.10] network 10.10.0.0 0.0.255.255
[CORE-ABR-ospf-1-area-0.0.0.10] quit

# 点到点三层互联接口优化
[CORE-ABR] interface Vlanif 12
[CORE-ABR-Vlanif12] ospf network-type p2p
[CORE-ABR-Vlanif12] ospf mtu-enable                      # 若两端 MTU 不一致，开启检查防 ExStart 卡死
```

## 验证与排错命令清单

```text
# NQA / BFD / 路由表状态验证
display nqa results test-instance admin isp1_check
display bfd session all
display ip routing-table 0.0.0.0 0 verbose

# OSPF 邻居、LSDB 与报错统计（排障核心！）
display ospf peer brief                                  # 确认邻居均处于 Full 状态
display ospf error                                       # 一眼看穿 MTU、Area ID、Hello/Dead、认证不匹配计数
display ospf lsdb router self-originate
display ospf routing
```
