## Catalyst 9800 WLC（IOS-XE）三标签架构模型

思科新一代无线控制器 **Catalyst 9800（9800-L / 9800-40 / 9800-80 / 9800-CL 虚拟机）** 彻底告别了老款 AireOS（5508/5520）基于 AP Group 的僵化模型，全面转向 **IOS-XE 三标签解耦架构（Policy Tag + Site Tag + RF Tag）**。理解这三张标签的职责边界，就能轻松驾驭千级 AP 规模无线网：

| 标签类型 | 绑定核心组件 | 管控内容与生产作用 |
| :--- | :--- | :--- |
| **Policy Tag** | `WLAN Profile` + `Policy Profile` | **管业务与权限**：将 SSID（加密/802.1X）映射到业务 VLAN、ACL、QoS、Session Timeout 与转发模式 |
| **Site Tag** | `AP Join Profile` + `Flex Profile` | **管站点与转发架构**：区分本地集中转发（Local Mode）还是分支本地交换（**FlexConnect**），下发 AP 自身管理/心跳/SSH 参数 |
| **RF Tag** | `2.4GHz RF Profile` + `5GHz/6GHz RF Profile` | **管射频环境**：精细控制信道宽度（20/40MHz）、发射功率上下限、强制剔除低速率（如禁 1/2/5.5/11Mbps）与 RRM 漫游参数 |

## CAPWAP 跨三层发现与 DHCP Option 43 精准配置

企业无线管理网段通常与 WLC 不在同一个 VLAN，AP 上电获取 IP 后需通过 **DHCP Option 43（推荐，最稳定）** 或 DNS 解析 `CISCO-CAPWAP-CONTROLLER.<domain>` 跨三层找到 WLC 管理 IP 并建立 **CAPWAP 隧道（UDP 5246 控制面 / UDP 5247 数据面）**。

### Option 43 Hex 编码速算公式（Catalyst AP 专用 TLV 格式）

思科 AP 解析 Option 43 采用固定 TLV 格式：**`f1`（固定类型）+ `长度`（控制器数量 × 4 的两位十六进制：1 台填 `04`，2 台填 `08`）+ `WLC 管理 IP 十六进制`**。

- 示例：若 WLC 无线管理口 IP 为 `10.254.20.10`：
  - `10` → `0a`，`254` → `fe`，`20` → `14`，`10` → `0a`
  - 拼接结果：`f104.0afe.140a`（单台 WLC）

```cisco
! === 核心交换机（IOS-XE DHCP Server）向 AP 管理网段下发 Option 43 ===
Core(config)# ip dhcp pool POOL-AP-MGMT
Core(dhcp-config)# network 10.50.0.0 255.255.255.0
Core(dhcp-config)# default-router 10.50.0.254
Core(dhcp-config)# dns-server 10.10.1.53
Core(dhcp-config)# option 43 hex f104.0afe.140a            ! 引导所有 AP 主动向 10.254.20.10 发起 CAPWAP 注册
Core(dhcp-config)# exit
```

## Catalyst 9800 生产配置：WPA3-Enterprise（802.1X）与 FlexConnect

### 1. 企业安全无线（802.1X + WPA2/WPA3 过渡模式 + 802.11r 快速漫游）

```cisco
! === 1. 配置无线管理接口与 RADIUS（ISE）认证组 ===
WLC9800(config)# wireless management interface Vlan254
WLC9800(config)# radius server ISE-01
WLC9800(config-radius-server)# address ipv4 10.254.10.11 auth-port 1812 acct-port 1813
WLC9800(config-radius-server)# key RadiusSecret#2026
WLC9800(config)# aaa group server radius RAD-ISE-GRP
WLC9800(config-sg-radius)# server name ISE-01
WLC9800(config)# aaa authentication dot1x DOT1X-ISE group RAD-ISE-GRP
WLC9800(config)# aaa authorization network AUTHZ-ISE group RAD-ISE-GRP

! === 2. 定义 WLAN Profile（SSID、安全认证与 802.11r/k/v 智能漫游）===
WLC9800(config)# wlan CORP-WIFI 10 CORP-WIFI
WLC9800(config-wlan)# security wpa wpa2
WLC9800(config-wlan)# security wpa wpa3                    ! WPA2/WPA3 兼容过渡，兼顾旧终端与新机安全
WLC9800(config-wlan)# security wpa akm dot1x
WLC9800(config-wlan)# security wpa akm ft dot1x            ! 开启 802.11r 快速漫游（语音/视频切换零掉线）
WLC9800(config-wlan)# security pmf optional                ! 保护管理帧（防 Deauth 踢人攻击）
WLC9800(config-wlan)# security dot1x authentication-list DOT1X-ISE
WLC9800(config-wlan)# radio policy dot11 5ghz              ! 办公高密场景可按需强制 5GHz 减少 2.4G 干扰
WLC9800(config-wlan)# no shutdown
WLC9800(config-wlan)# exit

! === 3. 定义 Policy Profile（决定业务 VLAN 与转发模式）===
WLC9800(config)# wireless profile policy PP-CORP-LOCAL
WLC9800(config-wireless-policy)# vlan 10                   ! 无线终端关联后落入 VLAN 10
WLC9800(config-wireless-policy)# aaa-override              ! 允许 ISE 动态下发用户专属 VLAN / dACL
WLC9800(config-wireless-policy)# central switching         ! 总部园区用集中转发；分支站点改为 no central switching
WLC9800(config-wireless-policy)# central authentication
WLC9800(config-wireless-policy)# no shutdown
WLC9800(config-wireless-policy)# exit

! === 4. 组装 Policy Tag 并通过 Tag Filter 批量自动下发给对应站点 AP ===
WLC9800(config)# wireless tag policy PT-HQ-OFFICE
WLC9800(config-policy-tag)# wlan CORP-WIFI policy PP-CORP-LOCAL
WLC9800(config-policy-tag)# exit
```

### 2. 分支广域网架构：FlexConnect 本地交换模式

如果总部的 9800 WLC 跨广域网/VPN 管控异地分支 AP，切忌使用默认的集中转发（否则分支员工互访本地打印机也要把流量绕总部一圈，一旦广域网断连整个分支立刻断网）。必须在分支站点启用 **FlexConnect**：

- 在 `Site Tag` 中关闭 `local-site`（即开启 FlexConnect 模式），并绑定 `Flex Profile`（声明分支本地 VLAN 映射与 Native VLAN）；
- 在 `Policy Profile` 中关闭 `central switching` 与 `central dhcp`（用户业务直接由分支接入交换机 Trunk 口本地转发，CAPWAP 仅传控制信令，**广域网中断期间分支本地无线业务与本地认证照常运行**）。

```cisco
WLC9800(config)# wireless profile flex FP-BRANCH-SH
WLC9800(config-wireless-flex-profile)# native-vlan-id 50   ! 与分支交换机接 AP 的 Trunk Native VLAN 一致
WLC9800(config-wireless-flex-profile)# vlan-name CORP-LAN
WLC9800(config-wireless-flex-profile-vlan)# vlan-id 10
WLC9800(config-wireless-flex-profile-vlan)# exit
WLC9800(config)# wireless tag site ST-BRANCH-SH
WLC9800(config-site-tag)# no local-site                    ! 切换为 FlexConnect 模式
WLC9800(config-site-tag)# flex-profile FP-BRANCH-SH
WLC9800(config-site-tag)# ap-profile default-ap-profile
```

> **9800 WLC 三大高频上线暗坑**：
> 1. **未配国家码与信任证书**：新装 9800 必须先配 `ap country CN` 并生成无线管理 Trustpoint（`wireless config vwlc-ssc key-size 2048` 针对 9800-CL 虚拟机），否则所有 AP 卡在 DTLS 握手被拒！
> 2. **AP 拿到地址却不上电或反复重启**：核对交换机接口 PoE 供电功率——Wi-Fi 6/6E（Catalyst 9120/9130/9166）全功率运行要求 **PoE+（802.3at 30W）甚至 UPOE（60W）**，普通 15.4W 802.3af 会导致 AP 降频或反复掉线。
> 3. **防火墙/ACL 放行不全**：跨三层必须同时放行 **UDP 5246（CAPWAP 控制）与 UDP 5247（CAPWAP 数据）**，且检查路径 MTU 防止 CAPWAP 大包分片丢弃。

## AP 上线与无线客户端排障命令清单

```cisco
! 1. 核对 AP 在线状态、标签分配与下线根因（9800 排障最常用四件套）
WLC9800# show ap summary                                   ! 一览全部在线 AP 型号、IP、国家码与在线时长
WLC9800# show ap tag summary                               ! 核对每台 AP 是否命中预期 Policy/Site/RF Tag（防落入 default）
WLC9800# show wireless stats ap join summary               ! 精准定位 AP 卡在 Discovery / DTLS / Join 哪一步失败
WLC9800# show wireless stats ap history                    ! 查 AP 历史掉线时间与断连原因（如 Heartbeat timeout）

! 2. 射频信道与客户端漫游/认证定位（IOS-XE 内置 Radioactive Trace 追踪神器！）
WLC9800# show ap dot11 5ghz summary                        ! 查看全部 AP 5GHz 信道、发射功率与信道利用率
WLC9800# show wireless client summary                      ! 核对客户端状态（RUN=正常 / Authenticating / IP-Learn）
WLC9800# debug wireless mac aaaa.bbbb.cccc internal        ! 开启单客户端放射性日志追踪（生产安全，零性能冲击）
WLC9800# show logging profile wireless filter mac aaaa.bbbb.cccc to-file bootflash:client-trace.txt
```
