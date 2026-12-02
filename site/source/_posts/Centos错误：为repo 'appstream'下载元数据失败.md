---
title: CentOS 错误：为 repo 'appstream' 下载元数据失败...
tags:
  - repo
categories:
  - Linux 系统
  - 故障排查
description: 执行 sudo yum install -y yum-utils 报错
abbrlink: 1d4jg69b
permalink: 1d4jg69b/
date: 2023-01-01 11:15:29
---

## 报错场景


​    

```shell
sudo yum install -y yum-utils
```

出现如下错误的
错误：为 `repo ‘appstream’` 下载元数据失败 : `Cannot prepare internal mirrorlist: No URLs in mirrorlist`

## 错误原因

- 在2022年1月31日，CentOS团队终于从官方镜像中移除CentOS 8的所有包。
- CentOS8已于2021年12月31日寿终正非，但软件包仍在官方镜像上保留了一段时间。现在他们被转移到[https://vault.centos.org](https://vault.centos.org/)

## 解决方法

如果你仍然需要运行`CentOS 8`，你可以在`/etc/yum.repos.d`中更新一下源。使用`vault.centos.org`代替`mirror.centos.org`。

**执行一下两行代码进行修改**

```shell
sudo sed -i -e "s|mirrorlist=|#mirrorlist=|g" /etc/yum.repos.d/CentOS-* 

sudo sed -i -e "s|#baseurl=http://mirror.centos.org|baseurl=http://vault.centos.org|g" /etc/yum.repos.d/CentOS-*
```

```
wget -O /etc/yum.repos.d/CentOS-Base.repo https://mirrors.aliyun.com/repo/Centos-vault-8.5.2111.repo  #centos8官方源已下线，建议切换centos-vault源
yum clean all
yum makecache
```

