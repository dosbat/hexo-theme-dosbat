---
title: Ubuntu 24.04 上安装 Grafana
tags:
  - Ubuntu
  - Grafana
categories:
  - 服务与中间件
  - 监控告警
description:  Ubuntu 24.04 上安装 Grafana
abbrlink: 3ppg08sj
permalink: 3ppg08sj/
date: 2024-12-11 17:02:21
---

## Grafana简述

是一个监控仪表系统，由`Grafana Labs`公司开源的的一个系统监测 (System Monitoring) 工具。帮助用户简化监控的复杂度，用户只需要提供需要监控的数据，它就可以生成各种可视化仪表。同时它还支持报警功能，可以在系统出现问题时通知用户。并且`Grafana`不仅仅只支持`Prometheus`作为查询的数据库，它还支持如下：

- Prometheus 
- Graphite
- OpenTSDB
- InfluxDB
- MySQL/PostgreSQL
- Microsoft SQL Serve
- 等等

## 下载

`https://grafana.com/grafana/download/10.4.9?edition=oss`

## 安装

```bash
sudo apt-get install -y adduser libfontconfig1 musl
wget https://dl.grafana.com/oss/release/grafana_10.4.9_amd64.deb
sudo dpkg -i grafana_10.4.9_amd64.deb
```

## 启动

```bash
sudo systemctl daemon-reload 
sudo systemctl start grafana-server 
sudo systemctl status grafana-server
sudo systemctl enable grafana-server.service
```



## 登录

> 登录 http://localhost:3000，初始用户名和密码：admin

## 卸载

```bash
sudo apt-get remove grafana
sudo apt-get remove --auto-remove grafana
```

## 常用命令

```bash
grafana-cli plugins list-remote  # 获取可用的插件列表
grafana-cli plugins list-remote|grep zabbix    # 获取zabbix插件
grafana-cli plugins install alexanderzobnin-zabbix-app    # 安装zabbix插件
```

## 常用链接

> [仪表盘]: https://grafana.com/grafana/dashboards/
> [插件列表]: https://grafana.com/grafana/plugins/

