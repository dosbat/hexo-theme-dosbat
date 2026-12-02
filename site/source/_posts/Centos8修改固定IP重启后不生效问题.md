---
title: Centos8修改固定IP重启后不生效问题
categories:
  - Linux 系统
  - 系统管理
cover: https://s21.ax1x.com/2024/10/19/pAUT7dI.png
description: 在CentOS8中已废弃网络network.service因此需要使用nmcli配置ip地址
abbrlink: wza302k5
permalink: wza302k5/
date: 2021-11-18 10:11:21
---



```bash
Centos
查看IP 执行命令: ip addr

修改IP vi /etc/sysconfig/network-scripts/ifcfg-ens160修改IP地址

重启 执行命令: ifdown ens160 && ifup ens160
```



# Centos 8

```bash
在CentOS8中已废弃网络network.service
因此需要使用nmcli配置ip地址
在修改好静态ip地址后，依次使用命令

[root@dosbat ~]# nmcli c reload

[root@dosbat ~]# nmcli networking off

[root@dosbat ~]# nmcli networking on
```