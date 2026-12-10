## Comware V7/V9 命令行视图与常用快捷键

华三 Comware V7/V9 采用严格分层的命令行视图与基于角色的访问控制（RBAC），相比传统 Comware V5 的 0~3 级数字权限更精细。

| 视图名称 | 提示符示例 | 进入 / 退出命令 | 典型操作范围 |
| :--- | :--- | :--- | :--- |
| 用户视图 | `<H3C>` | 登录默认进入 / `quit` 断开 | `display` 巡检、`ping`/`tracert`、文件管理、`save` |
| 系统视图 | `[H3C]` | `system-view` / `quit` 或 `return` | 全局协议、VLAN、路由、安全基线、接口视图入口 |
| 接口视图 | `[H3C-Ten-GigabitEthernet1/0/1]` | `interface <type> <num>` / `quit` | 端口模式、IP 地址、QoS、安全绑定 |
| 协议/功能视图 | `[H3C-ospf-1]` / `[H3C-bgp-default]` | `ospf 1` / `bgp 65001` | 动态路由、策略路由、ACL、安全策略 |
| 隐藏诊断视图 | `[H3C-probe]` | `probe`（V7/V9） | 底层芯片表项、硬件丢包计数、开发级排错（慎用） |

- **高效运维技巧**：在任意配置视图下可直接执行 `display this` 查看当前视图生效配置；通过管道符 `display current-configuration | include ospf` 或 `| begin interface` 快速过滤输出；使用 `Ctrl+Z` 一键退回用户视图；执行 `screen-length disable` 临时关闭分页（避免抓配置时频繁敲空格）。

## RBAC 细粒度角色权限模型

Comware V7/V9 以 RBAC 取代 V5 的 `level 3` 粗粒度权限，支持按命令读写类型与功能模块（Feature）做最小化授权：

| 预定义角色 | 权限能力 | 适用岗位 |
| :--- | :--- | :--- |
| `network-admin` | 全部配置、文件管理、升级与系统操作（不含安全审计日志删除） | 核心网络管理员 |
| `network-operator` | 只读权限（执行绝大多数 `display`、诊断测试，禁止修改配置） | 监控巡检 /  NOC 值班 |
| `security-audit` | 专门负责查看、导出与管理安全审计日志，与网管实现三权分立 | 安全审计员 |
| `level-0` ~ `level-15` | 兼容旧习惯或 TACACS+ 对接的分级角色（`level-15` 等价于 `network-admin`） | 遗留自动化系统迁移 |

```text
# 自定义只允许运维 VLAN 与接口、禁止修改路由及升级的角色
system-view
role name net-ops-access
 description L2 access port operator
 rule 10 permit read write feature interface
 rule 20 permit read write feature vlan
 rule 30 permit read feature all
 rule 40 deny write command system-view ; reboot *
quit

# 创建本地管理账户并绑定自定义角色（Comware V7/V9 强密码基线）
local-user ops_l2 class manage
 password hash Strong@Ops2026!
 service-type ssh terminal
 authorization-attribute user-role net-ops-access
quit
```

## SSH 与 AAA 登录安全加固基线

生产网络设备必须**彻底关闭 Telnet 与明文 HTTP**，强制 SSHv2 + 源 IP ACL 限制 + AAA（TACACS+/RADIUS）集中认证并保留本地逃生口令：

```text
# 1. 生成 RSA 2048 位密钥并启用 SSH 服务
public-key local create rsa
# 按提示输入密钥长度 2048
ssh server enable
undo telnet server enable
undo ip http enable

# 2. 限制仅允许跳板机网段访问设备管理面
acl basic 2099
 description MGMT_JUMP_ALLOW
 rule 10 permit source 10.250.0.0 0.0.0.255
 rule 100 deny logging
quit

# 3. 配置 HWTACACS 集中认证 + 本地逃生方案
hwtacacs scheme TAC_CORP
 primary authentication 10.250.0.10 key simple TacSecret@2026
 primary authorization 10.250.0.10 key simple TacSecret@2026
 primary accounting 10.250.0.10 key simple TacSecret@2026
 user-name-format without-domain
quit
domain corp-mgmt
 authentication login hwtacacs-scheme TAC_CORP local
 authorization login hwtacacs-scheme TAC_CORP local
 accounting login hwtacacs-scheme TAC_CORP none
quit
domain default enable corp-mgmt

# 4. 加固 VTY 远程线路与 Console 控制台
line vty 0 63
 authentication-mode scheme
 protocol inbound ssh
 acl 2099 inbound
 idle-timeout 10 0
quit
line aux 0
 authentication-mode scheme
 user-role network-admin
 idle-timeout 15 0
quit

# 5. 密码复杂度与防暴力破解策略
password-control enable
password-control length 12
password-control composition type-number 3 type-length 1
password-control login-attempt 5 exceed lock-time 15
```

> **踩坑预警**：在配置 `line vty 0 63` 的 `acl 2099 inbound` 和 `protocol inbound ssh` 时，务必**先保留当前 SSH 会话不要断开**，另开一个新终端验证跳板机可正常 SSH 登录并具备 `network-admin` 权限后，再执行 `save force`！

## 配置归档、提交回滚与 Comware IPE 升级

Comware V7/V9 支持配置自动归档与基于快照的整机回滚（Configuration Replace / Rollback），割接高危变更前强烈建议开启归档并设定定时逃生重启：

```text
# 开启本地配置自动归档（每次 save 或每隔 24 小时自动留存快照）
archive configuration location flash:/cfg-archive
archive configuration filename-prefix core-sw
archive configuration interval 1440
archive configuration max 10

# 高危变更前手动打一个干净的回滚基准点
archive configuration

# 若割接后未失联但配置错乱，一键回滚到历史快照
configuration replace file flash:/cfg-archive/core-sw_1.cfg

# 远程修改路由/ACL 前设置 15 分钟自动重启保底（成功验证后立刻取消）
<H3C> scheduler reboot delay 15
<H3C> undo scheduler reboot
```

### Comware V7/V9 IPE 镜像升级标准流程

华三 Comware V7/V9 镜像通常以 `.ipe` 复合包发布（内含 `boot.bin` 与 `system.bin`）：

```text
# 1. 上传镜像后核对 Flash 剩余空间与 MD5 校验值
<H3C> dir flash:/
<H3C> md5sum flash:/S6850-CMW710-R2702.ipe

# 2. 指定下次启动主用镜像（IRF 堆叠环境必须加 all 同步所有成员框）
<H3C> boot-loader file flash:/S6850-CMW710-R2702.ipe all main
# Comware 自动解压 .ipe 中的 boot 与 system 文件并写入所有成员 Flash

# 3. 核对下次启动项无误后保存并重启
<H3C> display boot-loader
<H3C> save force
<H3C> reboot
```

## 日常巡检与基线核验命令

```text
display version                       # 核对 Comware 版本、Patch 补丁及连续运行时间
display current-configuration diff    # 对比当前运行配置与已保存启动配置的差异
display ssh server status             # 验证 SSHv2 服务状态与算法套件
display users                         # 查看当前在线 VTY/Console 会话与源 IP
display archive configuration         # 检查配置归档列表与最近备份时间戳
```
