## RGOS 命令行视图体系与高频操作差异

锐捷 RGOS 11.x/12.x 采用**类 Cisco IOS 风格**的分层命令行体系，熟悉思科语法的工程师可以快速上手，但在接口命名、配置查看及部分特色命令（如 `AggregatePort`、`rldp`、`nfpp`、`enable service`）上存在显著差异：

| 命令行视图 | 提示符示例 | 进入 / 返回方式 | 典型操作范围 |
| :--- | :--- | :--- | :--- |
| 用户模式（User EXEC） | `Ruijie>` | Console/SSH 登录默认进入 | 基础状态查看、`ping`/`traceroute` |
| 特权模式（Privileged EXEC） | `Ruijie#` | `enable` 进入，`disable` 退出 | 全面 `show` 诊断、`write` 保存、文件与升级操作 |
| 全局配置模式（Global Config） | `Ruijie(config)#` | `configure terminal` 进入，`end` 返回特权 | 主机名、VLAN、路由协议、ACL、AAA 与安全基线 |
| 接口/子配置模式 | `Ruijie(config-if-GigabitEthernet 0/1)#` | `interface Gi 0/1` 进入，`exit` 退回上一层 | 端口速率双工、Trunk、IP、VRRP、RLDP 与 QoS |
| 线路配置模式（Line） | `Ruijie(config-line)#` | `line vty 0 4` / `line console 0` | SSH/Telnet 接入控制、超时注销与认证绑定 |

> **跨视图快捷技巧**：在任意配置模式下，无需退出到特权视图即可通过 `do show running-config interface Gi 0/1` 或 `do write` 直接执行特权命令；通过 `show running-config | include|begin|section <关键字>` 可快速过滤目标段落。

## SSHv2 远程管理与设备安全加固基线

生产环境严禁使用明文 Telnet 与默认空密码，必须强制启用 **SSHv2 + 本地/AAA 认证 + VTY ACL 源地址限制 + 密码加密**：

```cisco
! 1. 基础主机名、时区、NTP 与 Syslog（排错时间对齐前提）
hostname Core-SW-01
clock timezone UTC 8 0
ntp server 10.10.254.10 prefer
logging buffered 65536
logging server 10.10.254.20
service timestamps log datetime localtime
service password-encryption

! 2. 启用 SSHv2 服务端并生成 2048 位 RSA 密钥
enable service ssh-server
no enable service telnet-server
no enable service web-server
ip ssh version 2
ip ssh time-out 60
ip ssh authentication-retries 3
crypto key generate rsa
! 按提示输入密钥模长：2048

! 3. 配置强口令本地管理员与特权密码（逃生账户）
username netadmin privilege 15 secret Str0ng#Adm!2026
enable secret Str0ng#Ena!2026

! 4. 仅放行运维堡垒机网段访问 VTY 线路
ip access-list standard ACL-MGMT-VTY
 10 permit 10.10.254.0 0.0.0.255
 20 deny any log

line vty 0 15
 access-class ACL-MGMT-VTY in
 login local
 transport input ssh
 exec-timeout 10 0
```

> **RGOS 特有踩坑点**：许多工程师配完 `crypto key generate rsa` 与 `transport input ssh` 后仍连不上 SSH，原因几乎都是漏敲了锐捷全局服务开关 **`enable service ssh-server`**！同理，若需关闭存在风险的默认 Web 网管，必须显式执行 `no enable service web-server`。

## 企业级 AAA（TACACS+ / RADIUS）集中认证与审计

中大型园区建议接入堡垒机或 TACACS+（如 Cisco ISE / 锐捷 SMP / tac_plus）实现账号集中下发、命令分级授权与全量命令审计，同时**必须保留 `local` 逃生兜底**：

```cisco
aaa new-model
! 定义 TACACS+ 服务器组与共享密钥
tacacs-server host 10.10.254.30 key 0 Tacacs#SharedKey2026
tacacs-server timeout 5

! 登录认证优先走 TACACS+，服务器失联时自动降级到本地用户（local）
aaa authentication login default group tacacs+ local
! 特权模式授权与 15 级高危命令审计上报
aaa authorization exec default group tacacs+ local
aaa authorization commands 15 default group tacacs+ local
aaa accounting commands 15 default start-stop group tacacs+

! Console 口单独使用本地认证，避免 AAA 故障时现场无法接串口抢修
aaa authentication login CON-LOCAL local
line console 0
 login authentication CON-LOCAL
 exec-timeout 15 0
```

## 配置保存、自动归档、回滚与防失联铁律

RGOS 内存中的实时配置为 `running-config`，持久化在 Flash 中的启动文件为 `flash:config.text`（即 `startup-config`）。远程变更核心设备前，务必落实防失联与自动备份机制：

```cisco
! 1. 远程高危变更前设置 15 分钟自动定时重启（未保存配置重启后自动回滚）
Ruijie# reload in 15
! 变更验证 SSH/业务均正常后，立即取消定时重启并落盘保存
Ruijie# reload cancel
Ruijie# write

! 2. 开启配置自动归档（RGOS 11.x+ 支持每次 write 自动保存历史快照）
Ruijie(config)# archive
Ruijie(config-archive)# path flash:cfg-bak
Ruijie(config-archive)# maximum 10
Ruijie(config-archive)# write-memory

! 3. 对比当前运行配置与启动配置差异，必要时按历史快照回滚
Ruijie# show diff
Ruijie# configure replace flash:cfg-bak-1 force

! 4. 定期将当前配置备份至 TFTP/FTP 服务器
Ruijie# copy running-config tftp://10.10.254.100/Core-SW-01_20261210.txt
```

## RGOS 镜像升级标准操作流程（SOP）

交换机与路由器版本升级（如 RGOS 11.4 升至 11.9 或补丁升级）严禁跳过空间与校验检查：

1. **升级前检查硬件与剩余空间**：核对设备型号、板卡版本与 Flash 可用空间（至少保留新镜像 `1.5` 倍以上空间），备份当前 `config.text` 与旧版 `.bin` 镜像。
2. **传输并校验镜像**：通过 TFTP/FTP/U 盘将 `.bin` 镜像传至 `flash:`，使用 `upgrade flash:<文件名>.bin` 执行升级（RGOS `upgrade` 命令会自动校验镜像头、板卡兼容性并写入启动区，优于手工改 `boot system`）。
3. **重启与升级后验证**：重启后核对所有业务线卡、光模块及协议邻接是否完全恢复。

```cisco
! 升级前巡检与上传
Ruijie# show version detail
Ruijie# show slot
Ruijie# dir flash:
Ruijie# copy tftp://10.10.254.100/S5750H_RGOS11.9(6)B4.bin flash:

! 执行校验并升级主备引擎/板卡（VSU 环境下会自动同步至备机）
Ruijie# upgrade flash:S5750H_RGOS11.9(6)B4.bin
Ruijie# reload

! 升级后健康度验证
Ruijie# show version
Ruijie# show cpu
Ruijie# show memory
Ruijie# show ssh
```

> **升级避坑提示**：切勿在升级写 Flash 期间断电，否则会损坏主镜像进入 `Ctrl+C` 底层 `BOOTLOADER` 菜单（需现场串口通过 XMODEM/TFTP 抢救）；对于 VSU 双机或框式双引擎设备，务必在维护窗口操作并提前确认 `show switch virtual` 或 `show redundancy` 状态处于双机同步 `Ready`。
