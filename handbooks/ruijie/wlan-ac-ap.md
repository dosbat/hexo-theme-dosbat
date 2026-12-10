## RG-WS 无线 AC + Fit AP 组网架构与转发模式选型

锐捷园区无线网络采用 **RG-WS6008 / WS6816 无线控制器（AC）+ RG-AP820/AP840 瘦 AP（Fit AP）** 集中管控架构。AP 与 AC 之间通过 **CAPWAP 隧道**通信（控制隧道 `UDP 5246` 负责下发配置与射频管理，数据隧道 `UDP 5247` 用于集中转发用户流量）。生产设计首先需敲定转发模式：

| 对比维度 | 本地转发（Local Forwarding，园区首选） | 集中转发（Centralized Forwarding） |
| :--- | :--- | :--- |
| 数据报文路径 | AP 将无线帧直接转为对应业务 VLAN 帧，经 PoE 接入交换机**就近发往核心网关** | 所有无线业务流量全部封装进 CAPWAP UDP 5247 隧道回传至 **AC 统一解封装转发** |
| AC 性能瓶颈 | **无数据转发瓶颈**，AC 旁挂单口即可管理数千台 AP | 受限于 AC 吞吐能力，高并发 Wi-Fi 6/7 场景易打满 AC 上联口 |
| 交换机端口配置 | AP 直连接入交换机口须配 **Trunk**（Native=AP 管理 VLAN，放行业务 VLAN） | AP 直连口配 **Access（仅放 AP 管理 VLAN）** 即可，交换机侧最简单 |
| 典型适用场景 | **办公网、校园网、医院内网等大带宽主力业务** | **访客 Wi-Fi 强隔离**、需在 AC 侧统一做 Portal/行为审计的分支网 |

## 跨三层零配置上线（DHCP Option 138）实战

当 AC 旁挂在核心机房（如 Loopback IP `10.255.10.1`），而 AP 分布在各楼层不同管理 VLAN（如 `VLAN 100`，网段 `10.100.0.0/22`）时，AP 广播无法跨三层发现 AC。生产标准做法是在核心交换机 DHCP 地址池中下发 **Option 138**（RFC 5417 CAPWAP AC 地址选项）：

```cisco
! ================= 核心交换机（DHCP Server）配置 =================
service dhcp
ip dhcp pool POOL-AP-MGMT
 network 10.100.0.0 255.255.252.0
 default-router 10.100.0.1
 ! 关键：通过 Option 138 告知 AP 无线控制器 AC 的管理 IP（支持填主备双 AC IP）
 option 138 ip 10.255.10.1 10.255.10.2
 lease 7 0 0
 exit

! ================= PoE 接入交换机（连接 Fit AP 的端口，本地转发模式） =================
interface GigabitEthernet 0/1
 switchport mode trunk
 ! Native VLAN 必须为 AP 管理 VLAN 100（AP 获取 IP 与建 CAPWAP 隧道不打 Tag）
 switchport trunk native vlan 100
 switchport trunk allowed vlan only 10,30,100
 spanning-tree portfast
 description Link-To-RG-AP820
```

> **AP 上线经典卡点**：若 PoE 交换机直连 AP 的接口配成 Trunk 后漏配 `switchport trunk native vlan 100`，AP 拿不到管理地址会一直闪烁蓝/红灯无法上线；若采用本地转发，业务 VLAN（如 `10,30`）必须同时放通到 AP 端口直至核心网关。

## RG-WS 无线 AC 核心模板化配置（WLAN / 安全 / AP-Group）

在 RG-WS 控制器上，**切忌逐台 AP 手工写配置**，应按楼宇/场景构建 **`wlan-config`（SSID）+ `wlansec`（加密认证）+ `ap-group`（射频与 VLAN 映射模板）** 的分层架构，实现新 AP 插电即批量生效：

```cisco
! 1. 定义 AC 自身 CAPWAP 隧道控制源地址（建议使用稳定 Loopback 0）与国家码
interface Loopback 0
 ip address 10.255.10.1 255.255.255.255

ac-controller
 capwap ctrl-ip 10.255.10.1
 country CN
 ! 开启与核心之间的热备或防 AP 误掉线心跳调优
 exit

! 2. 创建业务 SSID 模板（WLAN 1 办公网本地转发，WLAN 2 访客网集中转发）
wlan-config 1 Corp-WiFi
 enable-broad-ssid
 tunnel local
 exit

wlan-config 2 Guest-WiFi
 enable-broad-ssid
 ! 访客网开启二层用户隔离，防止访客之间横向扫描攻击
 peer-to-peer-blocking
 exit

! 3. 配置 WPA2-AES / WPA3 安全模板（高安全办公网建议对接 RADIUS 使用 802.1X）
wlansec 1
 security rsn enable
 security rsn ciphers aes enable
 security rsn akm psk enable
 security rsn akm psk set-key ascii 0 CorpWiFi#2026!
 exit

wlansec 2
 security rsn enable
 security rsn ciphers aes enable
 security rsn akm psk enable
 security rsn akm psk set-key ascii 0 Guest2026#Pass
 exit

! 4. 编排 AP-Group：将 WLAN 与业务 VLAN 绑定，并集中定义射频参数
ap-group Office-Building-A
 interface-mapping 1 10
 interface-mapping 2 30
 ! 禁用 2.4G 低速率（1/2/5.5/11M），大幅降低管理帧空口占用率
 ! 开启 5G 优先引导（Band Select）与弱信号终端剔除防粘滞
 band-select enable
 exit

! 5. 将上线 AP 绑定至规范名称与所属 AP-Group（或开启自动纳入默认组）
ap-config AP-F1-01
 ap-mac 1414.4b88.1001
 ap-group Office-Building-A
 exit
```

## 无线漫游（802.11k/v/r）与高密射频调优基线

园区无线“信号满格却卡顿/走动就断流”的 90% 根因在于**同频干扰、发射功率过大引发粘滞终端以及 2.4G 低速率拖累空口**。生产落地调优清单如下：

1. **2.4G 信道严格复用 `1 / 6 / 11`**：仅使用 `20MHz` 频宽（严禁开 `40MHz`），相邻 AP 蜂窝错开信道；高密区域可适当降低 2.4G 发射功率（比 5G 低 `6~9 dBm`）引导终端主动驻留 5G 频段。
2. **5G 频段频宽按密度选型**：高密教室/会议室坚持 **`20MHz` 或 `40MHz`**（优先保证可用非重叠信道数），切勿盲目全开 `80/160MHz` 导致相邻教室同频互扰。
3. **开启智能漫游与弱信号拒绝接入**：启用 **802.11k（邻居报告）+ 802.11v（BSS 切换引导）+ 802.11r（快速密钥切换）** 配合 `response-rssi` 阈值（如 `-75 dBm`），强制远离旧 AP 的终端迅速漫游至身旁信号更好的新 AP。
4. **控制单 AP 终端接入上限与限速**：在 `ap-group` 下按机型限制单射频并发数（如 Wi-Fi 6 双频 AP 建议单射频 `40~60` 人），防止单点过载。

```cisco
! 在 AP-Group 下批量优化 5G/2.4G 射频与漫游体验
ap-group Office-Building-A
 ! 拒绝低于 -78dBm 的远端弱终端接入，踢除低于 -82dBm 的粘滞终端
 response-rssi -78 radio 1
 response-rssi -75 radio 2
 sta-limit 50 radio 1
 sta-limit 60 radio 2
 ! 开启 802.11k/v 辅助终端快速漫游
 dot11k enable
 dot11v enable
 exit
```

## 无线运维巡检与故障定位命令

```cisco
! 检查所有 AP 上线状态（State 为 Run 正常；关注 Idle/Join/Image 异常状态及掉线原因）
show ap-config summary
show capwap state

! 检查在线无线终端列表、关联 AP、信号强度（RSSI）与协商速率
show ac-config client
show dot11 associations all-client

! 查看指定 AP 的当前信道、发射功率、空口利用率与接口 PoE 供电协商状态
show ap-config running AP-F1-01
show ap-config rrm-channel AP-F1-01
```
