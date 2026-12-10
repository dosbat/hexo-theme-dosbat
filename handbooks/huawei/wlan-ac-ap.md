## WLAN 旁挂组网架构与转发模式选型

在华为企业级无线网络（AC6508 / AC6805 / 随板 AC + AirEngine Wi-Fi 6/7 瘦 AP）中，**AC 旁挂在核心交换机上**是最主流的部署形态（不串联在业务主干路径中，即使 AC 故障也可在直接转发模式下维持已有终端通信或无缝主备切换）。

### 直接转发（本地转发）vs 隧道转发（集中转发）

| 对比维度 | 直接转发（Direct Forward） | 隧道转发（Tunnel Forward） |
| :--- | :--- | :--- |
| 数据报文路径 | AP 将 802.11 帧直接转为以太网帧，经接入/汇聚直达核心网关（**不绕行 AC**） | 全部业务流量封装在 **CAPWAP 数据隧道（UDP 5247）**上送至 AC 解封装后再转发 |
| AC 性能压力 | **极低**（AC 仅负责控制面管理与鉴权，适合大带宽 Wi-Fi 6/7 园区） | 极高（所有无线业务流量均消耗 AC 吞吐授权与上行口带宽） |
| 漫游与策略集中管控 | 三层跨网段漫游需额外规划；安全策略分散在核心/汇聚网关 | **全网安全审计、访客隔离与三层漫游高度集中**，接入交换机无需透传业务 VLAN |
| 生产推荐策略 | **办公主干高速 SSID 首选直接转发**（释放吞吐瓶颈） | **访客隔离 SSID / 分支跨广域网回总部审计**场景首选隧道转发 |

## 跨三层 Option 43 引导 AP 建立 CAPWAP 隧道实战

当 AP 所在管理网段（如 `10.100.10.0/24`）与旁挂 AC 源地址（如 `10.255.100.1/32`）不在同一二层广播域时，AP 无法靠二层广播发现 AC，必须由核心交换机 DHCP 服务器通过 **Option 43** 下发 AC 的 IP 地址。

### 核心交换机 DHCP Option 43 编码规范

华为交换机支持直接用 `sub-option 3 ascii`（明文，强烈推荐，杜绝十六进制算错）或旧式 `hex` 编码下发 AC 地址列表：

```text
# 核心交换机为 AP 管理网段（VLAN 100）分配地址并下发主备 AC IP（10.255.100.1 / .2）
[CORE-SW] ip pool POOL_AP_MGMT
[CORE-SW-ip-pool-POOL_AP_MGMT] gateway-list 10.100.10.254
[CORE-SW-ip-pool-POOL_AP_MGMT] network 10.100.10.0 mask 255.255.255.0
[CORE-SW-ip-pool-POOL_AP_MGMT] excluded-ip-address 10.100.10.200 10.100.10.253
[CORE-SW-ip-pool-POOL_AP_MGMT] option 43 sub-option 3 ascii 10.255.100.1,10.255.100.2
[CORE-SW-ip-pool-POOL_AP_MGMT] quit
```

> **CAPWAP 建连排障关键**：AP 与 AC 之间需路由双向可达，且若中间经过防火墙，必须放行 **UDP 5246（CAPWAP 控制隧道）**与 **UDP 5247（CAPWAP 数据隧道）**；同时接入交换机连接 AP 的接口需按 Hybrid 端口配置（PVID 设为管理 VLAN 100 且 Untagged，业务 VLAN 201 Tagged）。

## AC 模板化配置完整落地（AirEngine V200R021+）

华为 WLAN 采用高度解耦的**模板树架构**：`安全模板 + SSID 模板 + VAP 模板` → 绑定至 `AP 组（ap-group）`，新 AP 只要划入对应 `ap-group` 即可秒级自动下发全套无线配置：

```text
# 1. 指定 CAPWAP 源接口（生产必须用 LoopBack 接口，便于做双机热备 HSB）
[AC-6805] capwap source interface LoopBack 0

# 2. 进入 WLAN 视图配置监管域、安全、SSID 与 VAP 模板
[AC-6805] wlan
[AC-6805-wlan-view] regulatory-domain-profile name RD_CN
[AC-6805-wlan-regulate-domain-RD_CN] country-code CN
[AC-6805-wlan-regulate-domain-RD_CN] quit

# 安全模板（推荐 WPA2-WPA3 混合或 WPA2-PSK AES，禁用明文/TKIP/WEP）
[AC-6805-wlan-view] security-profile name SEC_CORP
[AC-6805-wlan-sec-prof-SEC_CORP] security wpa2 psk pass-phrase CorpWifi@2026# aes
[AC-6805-wlan-sec-prof-SEC_CORP] quit

# SSID 模板
[AC-6805-wlan-view] ssid-profile name SSID_CORP
[AC-6805-wlan-ssid-prof-SSID_CORP] ssid Corp-Office-5G
[AC-6805-wlan-ssid-prof-SSID_CORP] quit

# VAP 模板（绑定直接转发模式、业务 VLAN 与 802.11r 快速漫游）
[AC-6805-wlan-view] vap-profile name VAP_CORP
[AC-6805-wlan-vap-prof-VAP_CORP] forward-mode direct-forward
[AC-6805-wlan-vap-prof-VAP_CORP] service-vlan vlan-id 201
[AC-6805-wlan-vap-prof-VAP_CORP] security-profile SEC_CORP
[AC-6805-wlan-vap-prof-VAP_CORP] ssid-profile SSID_CORP
[AC-6805-wlan-vap-prof-VAP_CORP] dot11r enable                 # 开启 802.11r 毫秒级快速切换
[AC-6805-wlan-vap-prof-VAP_CORP] quit

# 3. 创建 AP 组并绑定监管域与双频射频 VAP（radio 0 为 2.4G，radio 1 为 5G）
[AC-6805-wlan-view] ap-group name APG_FLOOR3
[AC-6805-wlan-ap-group-APG_FLOOR3] regulatory-domain-profile RD_CN
[AC-6805-wlan-ap-group-APG_FLOOR3] vap-profile VAP_CORP wlan 1 radio 0
[AC-6805-wlan-ap-group-APG_FLOOR3] vap-profile VAP_CORP wlan 1 radio 1
[AC-6805-wlan-ap-group-APG_FLOOR3] quit

# 4. 离线导入 AP MAC 认证上线（生产慎用 no-auth 防止私接非法 AP 蹭用 License）
[AC-6805-wlan-view] ap auth-mode mac-auth
[AC-6805-wlan-view] ap-id 10 ap-mac 00e0-fc12-3456
[AC-6805-wlan-ap-10] ap-name AP-3F-EAST-01
[AC-6805-wlan-ap-10] ap-group APG_FLOOR3
[AC-6805-wlan-ap-10] quit
```

## 高密办公射频调优与 802.11k/v/r 智能漫游优化

企业无线体验差（“信号满格但网速慢”、“走廊走动视频会议掉线”）90% 并非带宽不足，而是**同频干扰严重、2.4G 低速率粘滞终端拖垮空口以及漫游切换超时**。上线前必须固化以下射频与漫游调优基线：

1. **信道与频宽规划**：
   - **2.4GHz** 仅允许使用互不重叠的 **1 / 6 / 11** 信道且锁死 **20MHz** 频宽（严禁开 40MHz）；
   - **5GHz** 高密办公区优先采用 **20MHz 或 40MHz**（避免盲目开 80/160MHz 导致可用信道不足引发严重同频干扰），开启自动信道/功率校准（`calibrate auto-channel-select enable`、`calibrate auto-txpower-select enable`）。
2. **双频优先（Band Steering）与低速率剔除**：引导支持 5G 的终端优先接入 5G 频段，并开启智能漫游阈值，踢除信号极差（如 RSSI `< -75 dBm`）却死赖在旧 AP 上不走的“粘滞终端”。
3. **开启 802.11k / 802.11v / 802.11r 漫游铁三角**：`11k` 提供邻居 AP 列表省去全信道扫描耗时、`11v` 主动引导终端切换到更优 AP、`11r` 将 802.1X/PSK 四次握手压缩至 `< 50ms`，保障语音/视频会议零卡顿。

```text
[AC-6805-wlan-view] rrm-profile name RRM_OFFICE
[AC-6805-wlan-rrm-prof-RRM_OFFICE] smart-roam enable
[AC-6805-wlan-rrm-prof-RRM_OFFICE] smart-roam roam-threshold snr 20
[AC-6805-wlan-rrm-prof-RRM_OFFICE] sta-load-balance dynamic enable
[AC-6805-wlan-rrm-prof-RRM_OFFICE] quit
```

## WLAN 排障与日常巡检命令

```text
# 1. 查看全网 AP 在线状态（正常为 nor，若停在 fault/idle/ver-mismatch 需查版本、License 或网络）
display ap all
display ap online-fail-record all                             # 一键看穿 AP 上线失败精确原因（如 License 不足、版本不匹配）

# 2. 查看无线终端接入详情、协商速率、信号强度 RSSI 与漫游轨迹
display station all
display station mac-address xxxx-xxxx-xxxx
display station roam-track sta-mac xxxx-xxxx-xxxx

# 3. 排查射频同频干扰率与空口信道利用率（若利用率长期 > 70% 需降频宽或加 AP）
display radio all
```
