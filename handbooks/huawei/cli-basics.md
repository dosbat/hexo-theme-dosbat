## VRP 5 与 VRP 8 架构差异与视图体系

华为数通设备主要运行 **VRP 5**（S5700/S7700/S12700 园区交换机、AR 路由器、USG6000E 防火墙）与 **VRP 8**（CloudEngine CE6800/CE8800/CE12800 数据中心交换机、NE40E/NE8000 骨干路由器）。两代系统在配置生效模式、命令回滚与文件系统上存在核心差异：

| 对比维度 | VRP 5（园区/安全主力） | VRP 8（CloudEngine / NE 骨干） |
| :--- | :--- | :--- |
| 配置生效机制 | **即时生效**（敲完回车立刻写入运行态，需 `save` 落盘） | **两阶段提交**（默认进入候选配置，必须执行 `commit` 才生效） |
| 试运行自动回滚 | 需依赖计划任务或重启前不保存（`reboot` 回退） | 原生支持 `commit trial 300`，超时未确认自动回滚防断网 |
| 配置历史回滚 | 需手动开启 `configuration replace` 或比对备份文件 | 原生记录提交 ID，支持 `rollback configuration to commit-id` |
| 系统视图前缀 | `<HUAWEI>` → `system-view` → `[HUAWEI]` | `<CE6865>` → `system-view` → `[~CE6865]`（`~` 表示有未提交配置，`*` 表示已提交未保存） |
| 典型保存命令 | 用户视图执行 `save`（可带 `save force`） | 任意视图可执行 `save`（VRP 8 会先校验是否有未 `commit` 配置） |

### 常用视图跳转与高效快捷键

- **用户视图 `<Sysname>`**：只读巡检（`display`）、文件操作（`dir`/`copy`/`delete`）、抓包与保存重启。
- **系统视图 `[Sysname]`**：全局参数配置，通过 `system-view` 进入；在任意深层视图下按 `Ctrl+Z` 或输入 `return` 可一步退回用户视图，`quit` 退回上一级。
- **排障高频过滤管道**：支持 `| include`、`exclude`、`begin` 与 `section`（VRP 8），例如 `display current-configuration | include ^interface|ip address` 快速抽取全机接口 IP。

## Console 与 SSH（STelnet）生产安全基线

严禁在生产环境开启明文 Telnet、HTTP 或默认空口令登录。所有网络设备上线前必须强制落地 **AAA 分权 + SSHv2 + ACL 来源限制 + 超时自动断开**基线。

```text
<HUAWEI> system-view
[HUAWEI] sysname CORE-S12700E-A
# 1. 强制关闭不安全服务与开启加密算法
[CORE-S12700E-A] undo telnet server enable
[CORE-S12700E-A] undo http server enable
[CORE-S12700E-A] rsa local-key-pair create
  Input the bits in the modulus [default = 2048]: 3072
[CORE-S12700E-A] stelnet server enable
[CORE-S12700E-A] ssh server compatible-ssh1x disable
[CORE-S12700E-A] ssh server-source -i LoopBack0

# 2. 限制仅允许运维堡垒机网段（10.250.0.0/24）访问 VTY
[CORE-S12700E-A] acl name MGMT-SSH basic
[CORE-S12700E-A-acl-basic-MGMT-SSH] rule 10 permit source 10.250.0.0 0.0.0.255
[CORE-S12700E-A-acl-basic-MGMT-SSH] rule 100 deny
[CORE-S12700E-A-acl-basic-MGMT-SSH] quit

# 3. AAA 本地兜底账号（生产可对接 RADIUS/HWTACACS，本地账号仅作逃生）
[CORE-S12700E-A] aaa
[CORE-S12700E-A-aaa] local-user netops password irreversible-cipher Hw@2026!Core#99
[CORE-S12700E-A-aaa] local-user netops privilege level 15
[CORE-S12700E-A-aaa] local-user netops service-type ssh
[CORE-S12700E-A-aaa] quit
[CORE-S12700E-A] ssh user netops authentication-type password
[CORE-S12700E-A] ssh user netops service-type stelnet

# 4. 加固 Console 与 VTY 0 4 通道
[CORE-S12700E-A] user-interface console 0
[CORE-S12700E-A-ui-console0] authentication-mode aaa
[CORE-S12700E-A-ui-console0] idle-timeout 10 0
[CORE-S12700E-A-ui-console0] quit

[CORE-S12700E-A] user-interface vty 0 4
[CORE-S12700E-A-ui-vty0-4] acl MGMT-SSH inbound
[CORE-S12700E-A-ui-vty0-4] authentication-mode aaa
[CORE-S12700E-A-ui-vty0-4] protocol inbound ssh
[CORE-S12700E-A-ui-vty0-4] idle-timeout 15 0
[CORE-S12700E-A-ui-vty0-4] quit
```

> **高危踩坑预警**：在 VRP 5 新版本（如 V200R019+）中，若未显式执行 `ssh server-source -i <interface>` 或 `ssh server-source all-interface`，设备默认拒绝所有接口的 SSH 建连请求，极易导致改完配置断开 Console 后远程无法登录。操作 VTY 权限变更时，**务必保留当前已登录会话不断开，另起一个终端验证 SSH 登录成功后再执行 `save`**。

## 配置提交、回滚与防断网机制

### VRP 8 试运行提交（强烈推荐用于高危路由/ACL 变更）

在 CloudEngine 交换机上修改管理网段路由、BGP 策略或接口 ACL 时，必须利用 `commit trial` 给自己留出逃生窗口：

```text
[~CE6865] interface Vlanif 100
[~CE6865-Vlanif100] ip address 10.10.100.254 24
[~CE6865-Vlanif100] display configuration candidate changes   # 预览待提交变更
[~CE6865-Vlanif100] commit trial 180                          # 生效 180 秒，超时未 confirm 自动回滚
[*CE6865-Vlanif100] commit                                    # 验证业务与管理连通后正式固化
[CE6865-Vlanif100] quit

# 查看历史提交记录并按 commit-id 精准回滚
<CE6865> display configuration commit list
<CE6865> rollback configuration to commit-id 1000000012
```

### VRP 5 定时重启兜底与配置归档

VRP 5 没有原生 `commit trial`，远程做高危割接前可设定“定时重启倒计时”（如 15 分钟后自动按已保存的旧配置重启），验证割接无误后再取消定时重启并保存：

```text
<CORE-S12700E-A> schedule reboot delay 15          # 15 分钟后自动重启恢复旧配置
<CORE-S12700E-A> display schedule reboot           # 确认定时重启已生效
# ... 执行高危变更并验证连通性 ...
<CORE-S12700E-A> undo schedule reboot              # 业务正常，取消重启
<CORE-S12700E-A> save vrpcfg_20261210.zip          # 备份配置快照
<CORE-S12700E-A> save                              # 写入主启动配置文件
```

## 系统软件（`.cc`）与补丁（`.pat`）升级 SOP

华为设备固件主要分为系统软件包（`.cc`）、冷/热补丁包（`.pat`）与 PAF 特性包。升级前务必核对官网**版本配套表**（特别注意堆叠/CSS 成员、板卡 BootROM 版本与 AC/AP 兼容矩阵）。

```text
# 1. 升级前巡检：确认 Flash 剩余空间、当前主备启动项与运行状态
<CORE-S12700E-A> dir
<CORE-S12700E-A> display version
<CORE-S12700E-A> display startup
<CORE-S12700E-A> display patch-information

# 2. 通过 SFTP/FTP 拉取固件并校验完整性（推荐 SFTP）
<CORE-S12700E-A> sftp 10.250.0.10
sftp-client> get S12700E-V200R022C00SPC500.cc
sftp-client> get S12700E-V200R022SPH012.pat
sftp-client> bye

# 3. 指定下次启动系统包与补丁包（双主控框式设备加 all 同步至备主控）
<CORE-S12700E-A> startup system-software S12700E-V200R022C00SPC500.cc all
<CORE-S12700E-A> startup patch S12700E-V200R022SPH012.pat all

# 4. 二次核验 Next startup 字段，保存当前配置后执行重启
<CORE-S12700E-A> display startup
<CORE-S12700E-A> save
<CORE-S12700E-A> reboot
```

### 日常巡检与变更核验命令速查

| 巡检目标 | 核心命令 | 重点关注指标 |
| :--- | :--- | :--- |
| 硬件环境健康 | `display device` / `display power` / `display fan` / `display temperature all` | 单板状态 `Normal`、冗余电源在位、无高温告警 |
| CPU 与内存水位 | `display cpu-usage` / `display memory-usage` | 正常业务 CPU `< 40%`，内存 `< 75%` |
| 日志与告警缓冲 | `display trapbuffer` / `display logbuffer reverse` | 近期电源、光模块、链路震荡或协议 Flap 日志 |
| 启动文件一致性 | `display startup` | 确认 `Current` 与 `Next startup` 配置文件及镜像路径准确 |
| 时钟与 NTP 同步 | `display clock` / `display ntp-service status` | 必须同步 NTP，避免故障排障时日志时间戳错乱 |
