---
title: yum安装提示没有可用软件包
tags: yum
categories:
  - Linux 系统
  - 故障排查
description: yum安装提示没有可用软件包
abbrlink: 7c84jm0o
permalink: 7c84jm0o/
date: 2022-11-02 9:01:21
---

# 问题

```
安装软件提示没有可用的软件包
```

# 原因

出现该问题的原因是该软件包在第三方的`yum`源里面，而不在官方`yum`源里面。解决的方法，就是安装`epel`源。

# 解决方法

```bash
[root@nues ~]# yum install epel-release ##安装epel源

[root@nues ~]# yum update ##更新
```




