---
title: Linux关闭防火墙，Docker容器启动失败问题
tags:
  - Docker
  - 防火墙
categories:
  - 容器与自动化
  - Docker
description: >-
  由于Docker自身内部有一套网络，这套内部网路会依托Linux系统的防火墙，所以当我们将Linux系统的防火墙关闭时，Docker内部网络会被破坏，导致Docker容器启动异常报错
abbrlink: 77bz9l91
permalink: 77bz9l91/
date: 2023-01-04 10:11:29
---

# 问题

**Linux关闭防火墙，Docker容器启动失败**

由于`Docker`自身内部有一套网络，这套内部网路会依托`Linux`系统的防火墙，所以当我们将`Linux`系统的防火墙关闭时，`Docker`内部网络会被破坏，导致`Docker`容器启动异常报错。

# 解决 

## 重建Docker0网络

### 按照进程名杀死docker进程

    pkill docker

### 清空防火墙规则-清空nat表的所有链

```shell
iptables -t nat -F
```

### 查看定义规则的详细信息

```shell
iptables -L -n -v 
```

### 关闭docker0接口

```shell
ifconfig docker0 down
```

### 删除docker0接口

```shell
brctl delbr docker0
```

## 重启docker

```shell
systemctl restart docker
```

### 查看是否启用

```shell
docker ps -a
```

