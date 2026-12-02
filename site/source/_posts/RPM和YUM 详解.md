---
title: RPM和YUM 详解
tags:
  - rpm
  - yum
categories:
  - Linux 系统
  - 系统管理
description: >-
  RPM一种用于互联网下载包的打包及安装工具,它生成具有RPM扩展名的文件。Yum是一个Shell前端软件包管理器.基于RPM包管理，能够从指定的服务器自动下载.RPM包并且安装,可以自动处理依赖性关系.并且一次性安装所有依赖的软件包.
abbrlink: xjnzat4t
permalink: xjnzat4t/
date: 2022-12-06 15:15:29
---

# RPM

## 1.0 介绍



`RPM`一种用于互联网下载包的打包及安装工具,它生成具有`RPM`扩展名的文件



## 1.1指令

### 1.11 rpm包的查询指令

```bash
#查询已安装的所有rpm包
rpm -qa
#查询所安装的rpm包并进行过滤
rpm -qa | grep xxx
#分页显示
rpm -qa | more
#查询软件是否安装
rpm -q 软件包名
#查看软件包信息
rpm -qi 软件报名
#查询软件包中的文件
rpm -ql软件报名
#查询文件所属的软件包
rpm -qf文件全路径名
```

### 1.2 安装rpm 包

```bash
**rpm -ivh RPM** 包全路径名称
i=install 安装
v=verbose 提示
h=hash 进度条
```

## 1.3安装步骤

```bash
 挂载上centos 的iso文件.
 到/media/Centos_x_x_Final/Packages下面找需要的rpm包.
 rpm -ivh RPM包全路径名称.
 安装完成.
```

## 1.4卸载rpm包

```bash
rpm -e RPM包的名称
```

**注意事项**

```bash
如果其他软件包依赖于要卸载的软件包,卸载时则会产生错误信息.
如果强制删除，可以增加参数-nodeps,但是不推荐这样做。
rpm-e --nodepes RPM包名称
```

# YUM

## 2.0介绍



`Yum`是一个`Shell`前端软件包管理器.基于`RPM`包管理，能够从指定的服务器自动下载.`RPM`包并且安装,可以自动处理依赖性关系.并且一次性安装所有依赖的软件包.



## 2.1 指令

```bash
查询yum服务器是否有需要安装的软件
yum list|grep xxx软件名
安装指定的yum包
yum install xxx
卸载指定的yum包
yum remove xxx
列出软件包的依赖
yum deplist xxx
显示软件包的秒数信息和摘要信息
yum info xxx
升级所有软件包
yum update
升级指定软件包
yum update xxx
```