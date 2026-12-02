---
title: Centos8网络相关命令
categories:
  - Linux 系统
  - 命令与 Shell
description: 因为`CentOS 8`系统，弃用了`network.service` ，采用`NetworkManager（NM）`为网卡启用命令，当然`CentOS 8` 也可以安装`network.service`作为网卡服务，但是为了适应版本，我们在这里还是得来看下`nmcli`的命令的使用。
abbrlink: 7tp55bem
permalink: 7tp55bem/
date: 2022-11-19 11:12:20
---

# 概述



因为`CentOS 8`系统，弃用了`network.service` ，采用`NetworkManager（NM）`为网卡启用命令，当然`CentOS 8` 也可以安装`network.service`作为网卡服务，但是为了适应版本，我们在这里还是得来看下`nmcli`的命令的使用。

## 网卡停止和启动命令



```bash
启动 nmcli connection down ens33

停止 nmcli connection up ens33
```

# 重启命令

```bash
[root@dosbat ~]# nmcli connection reload
```



# 查看网卡设备详细信息

```bash
[root@dosbat ~]# nmcli device show / nmcli device show eth0
```



# 查看网卡设备状态

```bash
[root@dosbat ~]# nmcli device status
```



# 查看网卡信息

```bash
[root@dosbat ~]# nmcli c / nmcli connection show #c就是connection
```



# 查看所有活动连接

```bash
[root@dosbat ~]# nmcli c show --active #c就是connection
```

