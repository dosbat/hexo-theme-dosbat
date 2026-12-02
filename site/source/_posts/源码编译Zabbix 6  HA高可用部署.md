---
title: 源码编译Zabbix 6  HA高可用部署
tags:
  - HA
  - Zabbix
categories:
  - 服务与中间件
  - 监控告警
description:  Zabbix 6  HA高可用部署
abbrlink: q5jxdojr
permalink: q5jxdojr/
date: 2023-12-13 17:15:21
---

# Zabbix HA概述

`Zabbix HA`解决方案由多个`zabbix_zabbix-mysql`实例或节点组成。每个节点独立配置，但数据库是使用同一个实例。

Zabbix HA节点包括以下几种状态：

- `active`（活动）
- `standby`（备用）
- `unavailable`（不可用）
- `stopped`（停止）

在同一个`Zabbix HA`集群中，只有一个实例或节点处于`active`（活动）状态，`standby`（备用）节点不进行数据收集、处理或其他任务，并且不监听端口，并保持一个最少的数据库连接。

`Zabbix 6.0 LTS` 是第一个在这个流行的监控工具中包含备受期待的本机高可用性的主要版本。

详细的官方文档说明大家可以参考：[官方HA介绍](https://www.zabbix.com/documentation/current/en/manual/concepts/zabbix-mysql/ha)

# 环境说明

## 环境准备

| 主机名            | `IP地址`         | 系统版本  | 安装方式 | 软件                 |
| ----------------- | ---------------- | --------- | -------- | -------------------- |
| `zabbix-server01` | `192.168.40.106` | `6.0 LTS` | `源码`   | `Zabbix、PHP、Nginx` |
| `zabbix-server02` | `192.168.40.107` | `6.0 LTS` | `源码`   | `Zabbix、PHP、Nginx` |
| `zabbix-server03` | `192.168.40.108` | `6.0 LTS` | `源码`   | `Zabbix、PHP、Nginx` |
| `zabbix-mysql`    | `192.168.40.104` | `8.0`     | `YUM`    | `MySQL`              |

### 免密认证

- `Zabbix-server01`实现免密认证另外2台节点



### 组件部署



## 编译安装Zabbix