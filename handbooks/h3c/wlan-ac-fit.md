## Fit AP 跨网段零配置上线（DHCP Option 43）

企业级无线普遍采用 **WX 系列无线控制器（AC）+ 瘦 AP（Fit AP）** 架构，AP 通过 CAPWAP 隧道（UDP `5246` 控制面 / `5247` 数据面）向 AC 注册并自动拉取镜像与射频配置。当 AP 与 AC 不在同一个二层广播域时，必须通过 **DHCP Option 43** 下发 AC 管理 IP：

### 华三 Option 43 十六进制编码规则

华三 Fit AP 识别的 Option 43 固定编码格式为：`80`（1 字节子选项类型） + `长度`（1 字节：`07` 表示 1 个 AC IP，`0b` 表示 2 个 AC IP） + `0000`（2 字节固定服务器类型） + `IP 数量`（1 字节：`01` 或 `02`） + `AC IP 十六进制`（每 IP 占 4 字节）。

- 示例：AC 管理 IP 为 `10.10.10.100` → 十六进制 `0a0a0a64` → 拼接完整值 **`80070000010a0a0a64`**。
- 双 AC 主备示例：`10.10.10.100` 与 `10.10.10.101` → 长度 `2+1+8 = 11 (0x0b)` → **`800b0000020a0a0a640a0a0a65`**。

```text
# 核心交换机 DHCP 地址池为 AP 管理网段（VLAN 100）分配地址并注入 Option 43
system-view
dhcp enable
dhcp server ip-pool POOL_AP_MGMT
 gateway-list 10.100.0.1
 network 10.100.0.0 mask 255.255.255.0
 option 43 hex 80070000010a0a0a64
quit
```

## 集中转发 vs 本地转发架构选型

| 对比维度 | 集中转发（Centralized Forwarding） | 本地转发（Local Forwarding） |
| :--- | :--- | :--- |
| 数据流路径 | 终端 → AP 封装 CAPWAP → AC 解封装 → 核心网 | 终端 → AP 直接打业务 VLAN Tag → 接入交换机本地转发 |
| AC 性能开销 | 高（全网无线业务流量均穿透 AC 转发引擎与上行口） | **极低**（AC 仅承载 CAPWAP 控制信令与认证，吞吐无瓶颈） |
| 漫游与审计体验 | 跨三层漫游天然平滑，安全策略与审计集中在 AC 侧 | 需在接入/汇聚交换机放行全部业务 VLAN；大带宽 Wi-Fi 6/7 首选 |
| 典型适用场景 | 访客网强隔离、分支集中审计、中小规模园区 | **高密度办公楼、高校教室、Wi-Fi 6/7 千兆大并发园区** |

## AC 服务模板与 AP 组批量下发实战（Comware V7/V9）

生产环境切忌逐台手工绑定 AP 参数，应开启自动注册持久化（`auto-ap`）并通过 **AP Group** 按楼层/型号批量下发模板：

```text
# 1. 创建无线服务模板（办公网 802.1X + WPA2/WPA3 AES 加密，启用本地转发至 VLAN 20）
wlan service-template ST_CORP
 ssid Corp-WiFi
 akm mode dot1x
 cipher-suite ccmp
 security-ie rsn
 client forwarding-location ap vlan 20   # 若需集中转发，删去此行改配 vlan 20 即可
 client-security authentication-mode dot1x
 service-template enable
quit

# 2. 开启 AP 自动发现与配置持久化（便于零配置批量上架）
wlan auto-ap enable
wlan auto-persistent enable

# 3. 创建 AP 组按射频统一绑定服务模板（Radio 1 通常为 5GHz，Radio 2 为 2.4GHz）
wlan ap-group OFFICE_FLOOR3
 ap-model WA6630
  radio 1
   radio enable
   channel band-width 40                # 办公区 5GHz 推荐 40MHz（严禁高密场景盲开 80/160MHz 导致同频干扰！）
   service-template ST_CORP
  quit
  radio 2
   radio enable
   channel band-width 20                # 2.4GHz 严格固定 20MHz，仅使用 1/6/11 三个非重叠信道
   service-template ST_CORP
  quit
 quit
quit
```

> **交换机侧对接关键点**：采用**本地转发**时，接入交换机连接 AP 的 PoE 端口必须设为 `Trunk`，PVID 设为 **AP 管理 VLAN**（`port trunk pvid vlan 100`），且放行业务 VLAN（`port trunk permit vlan 20 100`）；若用**集中转发**，该端口只需配置 `Access` 划入 AP 管理 VLAN 即可。

## 射频 RRM 智能调优与高密优化

无线卡顿 80% 并非带宽不足，而是**信道重叠、发射功率过大导致终端“粘滞不漫游”**以及 2.4GHz 频段低速率管理帧抢占空口时间：

```text
# 1. 开启 RRM 自动信道与发射功率校准（避开干扰并防止功率拉满引发远近效应）
wlan rrm
 dot11a calibrate-channel
 dot11a calibrate-power
 dot11g calibrate-channel
 dot11g calibrate-power
quit

# 2. 开启 5G 优先接入（Band Navigation）与低速率剔除，提升整体空口效率
wlan service-template ST_CORP
 band-navigation enable
 client max-count 45                    # 单射频限制并发终端数防雪崩
quit

# 3. 限制 2.4GHz 禁用过低 1/2/5.5Mbps 速率（减少 Beacon 与弱信号终端拖垮全屋空口）
wlan rrm
 dot11g disabled-rate 1 2 5.5
 dot11g mandatory-rate 11 12
quit
```

## 无线控制器双机热备（IRF vs N+1 备份）

- **1+1 IRF2 堆叠热备（园区核心最推荐）**：两台同型号 WX AC 组建 IRF2 虚拟化，配置、License 与在线终端状态实时同步，切换耗时毫秒级且 AP 不断线。
- **N+1 双链路热备（跨机房容灾）**：在 AP 组或全局下发备 AC 地址，AP 同时与主/备 AC 维持 CAPWAP 隧道（或主断后秒级重连），并开启抢占回切：

```text
wlan ap-group OFFICE_FLOOR3
 backup-ac ip 10.10.10.101
 tunnel-preempt enable                  # 主 AC 恢复稳定后自动平滑切回主 AC
quit
```

## WLAN 无线排错与状态巡检命令

```text
display wlan ap all                           # 核查所有 Fit AP 状态（R/M 表示在线 Run/Master，I 为 Idle 离线）
display wlan ap name AP-F3-01 verbose         # 查看单台 AP 型号、版本、上线时长、PoE 供电功率与射频状态
display wlan client                           # 查看在线无线终端列表、关联 AP、协商速率与 RSSI 信号强度
display wlan rrm channel-allocation           # 核对全网自动规划后的信道与发射功率分布
display wlan ap-failed-record                 # 定位 AP 无法上线原因（镜像不匹配 / License 满 / CAPWAP 超时）
```
