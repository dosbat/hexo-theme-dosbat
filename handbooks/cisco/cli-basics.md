## IOS-XE 与 NX-OS 命令行体系及核心差异

思科企业网与数据中心现网主力系统分为两大阵营：**IOS-XE**（Catalyst 9200/9300/9500/9600、ISR 4000、Catalyst 8000 路由器与 9800 WLC）和 **NX-OS**（Nexus 3000/5000/7000/9000 数据中心交换机）。两者语法高度相似，但在配置生效机制、特性开关、回滚方式和 RBAC 模型上有显著差异：

| 对比维度 | IOS-XE（Catalyst / ISR / C8K） | NX-OS（Nexus 9000 / 7000） |
| :--- | :--- | :--- |
| 命令行模式 | User EXEC (`>`) → Privileged (`#`) → Global Config (`(config)#`) | 登录即进入 Privileged EXEC (`#`)，无 `enable` 二次提权；支持任意子视图直接敲 `show` |
| 协议特性开关 | 多数协议默认内置，直接配 `router ospf` / `router bgp` | **模块化按需启用**：必须先 `feature ospf` / `feature lacp` / `feature vpc` |
| `do` 前缀要求 | 在 `(config)#` 下查状态必须加 `do show ...` | 原生支持在任意配置模式下直接敲 `show ...`，无需 `do` |
| 配置回滚机制 | `archive` 自动归档 + `configure replace` / `configure terminal revert timer` | 原生 `checkpoint <name>` + `rollback running-config checkpoint <name>` |
| 接口默认状态 | 路由口默认 `shutdown`，交换口默认 `no shutdown` | Nexus 接口默认 `shutdown`（可全局 `system default switchport shutdown` 调整） |
| 权限控制模型 | Privilege Level（0~15）+ Parser View / TACACS+ 命令授权 | 原生 **RBAC 角色**（`network-admin`、`network-operator`、`vdc-admin`、自定义 `role`） |

### 高效 CLI 管道过滤与防误操作基线

```cisco
! === IOS-XE 终端与日志基础优化 ===
Switch(config)# no ip domain-lookup                       ! 关闭误输命令触发的 DNS 解析卡顿
Switch(config)# service timestamps debug datetime msec localtime show-timezone
Switch(config)# service timestamps log datetime msec localtime show-timezone
Switch(config)# service password-encryption
Switch(config)# logging buffered 65536 informational       ! 开启足够大的本地内存日志缓冲
Switch(config)# line console 0
Switch(config-line)# logging synchronous                   ! 日志输出不打断当前命令输入行
Switch(config-line)# exec-timeout 15 0
Switch(config-line)# exit

! 常用输出管道过滤（IOS-XE 与 NX-OS 通用，NX-OS 额外支持 grep/egrep/sed）
Switch# show running-config | section router ospf          ! 仅查看 OSPF 配置段
Switch# show ip interface brief | exclude unassigned       ! 隐藏未配置 IP 的接口
Switch# show logging | include ERR_DISABLE|ADJCHG|UPDOWN   ! 正则筛选关键告警
```

## SSHv2、AAA 与 TACACS+ 安全基线加固

生产设备严禁明文 Telnet 与默认弱口令，必须强制 **SSHv2 + 本地逃生账户 + TACACS+ 集中 AAA 认证授权审计**，并通过管理 ACL 限制允许登录的运维跳板机网段：

```cisco
! === IOS-XE SSHv2 + AAA + TACACS+ 标准加固模板 ===
Switch(config)# hostname CORE-C9500-A
Switch(config)# ip domain name corp.internal
Switch(config)# crypto key generate rsa modulus 2048       ! 生成 >=2048 bit 密钥（建议 ECC/RSA2048+）
Switch(config)# ip ssh version 2
Switch(config)# ip ssh time-out 60
Switch(config)# ip ssh authentication-retries 3
Switch(config)# ip ssh logging events

! 创建强哈希本地逃生账号（Algorithm-Type scrypt 优于 Type 5 MD5，严禁 Type 7）
Switch(config)# username netops-breakglass privilege 15 algorithm-type scrypt secret StrongP@ss2026!

! 启用 AAA 新模型与 TACACS+ 服务器组（带本地回退，防止 TACACS+ 宕机锁死设备）
Switch(config)# aaa new-model
Switch(config)# tacacs server ISE-01
Switch(config-server-tacacs)# address ipv4 10.254.10.11
Switch(config-server-tacacs)# key 0 TacacsSharedKey#99
Switch(config-server-tacacs)# timeout 3
Switch(config-server-tacacs)# exit
Switch(config)# aaa group server tacacs+ TACACS-GRP
Switch(config-sg-tacacs+)# server name ISE-01
Switch(config-sg-tacacs+)# ip tacacs source-interface Loopback0
Switch(config-sg-tacacs+)# exit

! 认证、授权与全量命令审计（若 TACACS+ 不可达自动降级为 local）
Switch(config)# aaa authentication login VTY-AUTH group TACACS-GRP local
Switch(config)# aaa authorization exec VTY-AUTHZ group TACACS-GRP local if-authenticated
Switch(config)# aaa authorization commands 15 VTY-CMD group TACACS-GRP local if-authenticated
Switch(config)# aaa accounting commands 15 default start-stop group TACACS-GRP

! 绑定带外管理 ACL 到 VTY，仅放行跳板机且仅允许 SSH
Switch(config)# ip access-list standard ACL-MGMT-VTY
Switch(config-std-nacl)# permit 10.254.10.0 0.0.0.255 log
Switch(config-std-nacl)# deny any log
Switch(config-std-nacl)# exit
Switch(config)# line vty 0 15
Switch(config-line)# access-class ACL-MGMT-VTY in vrf-also ! 关键：vrf-also 确保 Mgmt-vrf 同样受控
Switch(config-line)# transport input ssh
Switch(config-line)# login authentication VTY-AUTH
Switch(config-line)# authorization exec VTY-AUTHZ
Switch(config-line)# authorization commands 15 VTY-CMD
Switch(config-line)# exec-timeout 15 0
Switch(config-line)# logging synchronous
Switch(config-line)# exit
```

> **血泪避坑（`vrf-also` 漏配漏洞）**：Catalyst 9000 带外管理口默认位于 `vrf Mgmt-vrf`。如果 `line vty` 下只写 `access-class ACL-MGMT-VTY in` 而未加 `vrf-also`，**通过 Mgmt-vrf 进入的 SSH 连接将完全绕过 ACL 过滤**！

## 变更防失联与配置原子回滚（IOS-XE vs NX-OS）

远程修改 ACL、路由、网关或管理接口时，**绝对禁止裸配**。根据平台选择对应防失联保护：

### 1. IOS-XE：Config Archive + 自动试运行回滚 + `reload in` 兜底

```cisco
! 步骤 1：永久开启配置归档（每次 write memory 自动落盘快照，最多保留 14 份）
Switch(config)# archive
Switch(config-archive)# path bootflash:archive-cfg
Switch(config-archive)# maximum 14
Switch(config-archive)# write-memory
Switch(config-archive)# log config
Switch(config-archive-log-cfg)# logging enable
Switch(config-archive-log-cfg)# notify syslog
Switch(config-archive-log-cfg)# hidekeys                  ! 日志脱敏，避免密码明文刷入 syslog
Switch(config-archive-log-cfg)# end

! 步骤 2：高危变更前开启“试运行自动回滚计时器”（无需重启设备即可秒级还原！）
Switch# configure terminal revert timer 5                  ! 5 分钟内未确认则自动原子回滚
Switch(config)# interface GigabitEthernet1/0/1
Switch(config-if)# ip access-group NEW-STRICT-ACL in
Switch(config-if)# end

! 确认 SSH 与业务均正常后，立即取消回滚计时器并保存
Switch# configure confirm
Switch# write memory

! 若已失误但仍在线，可指定任意历史快照瞬间原子替换（对比差异后全量回滚）
Switch# show archive config differences bootflash:archive-cfg-1 system:running-config
Switch# configure replace bootflash:archive-cfg-1 force

! 终极物理兜底（用于无 archive 或改底层管理路由/堆叠参数前）：
Switch# reload in 10 reason "Emergency rollback guard"     ! 10 分钟后强制重启恢复 startup-config
Switch# reload cancel                                      ! 变更验证通过后务必取消！
```

### 2. NX-OS：`checkpoint` 快照、原子 `rollback` 与 RBAC 角色

```cisco
! === NX-OS 变更前打快照与一键回滚 ===
N9K-LEAF1# checkpoint pre-bgp-change description "Before BGP route-map update"
N9K-LEAF1# show checkpoint summary
N9K-LEAF1# show diff rollback-patch checkpoint pre-bgp-change running-config

! 发现异常，秒级原子回滚（atomic 模式下若部分回滚失败则保持原状不留半截配置）
N9K-LEAF1# rollback running-config checkpoint pre-bgp-change atomic

! === NX-OS 自定义只读排障 RBAC 角色（最小权限原则）===
N9K-LEAF1(config)# role name L1-NETOPS-RO
N9K-LEAF1(config-role)# rule 10 permit read
N9K-LEAF1(config-role)# rule 20 permit command ping *
N9K-LEAF1(config-role)# rule 30 permit command traceroute *
N9K-LEAF1(config-role)# rule 40 deny write
N9K-LEAF1(config-role)# exit
N9K-LEAF1(config)# username noc-monitor password 0 Monitor#2026 role L1-NETOPS-RO
```

## 常用核验与系统健康巡检命令

```cisco
! IOS-XE 配置与运行态巡检
Switch# show version | include Version|uptime|System image
Switch# show archive                                       ! 核对归档历史与最近快照编号
Switch# show ssh                                           ! 查看当前活跃 SSHv2 会话与加密套件
Switch# show users                                         ! 检查当前在线 VTY/Console 管理员
Switch# show boot                                          ! 升级前核对 bootflash 引导镜像与 INSTALL 模式

! NX-OS 特性与回滚状态巡检
N9K-LEAF1# show feature | include enabled                  ! 核对已启用的功能模块
N9K-LEAF1# show role                                       ! 核对当前 RBAC 角色规则
N9K-LEAF1# show running-config diff                        ! 快速比对 running 与 startup 未保存差异
```
