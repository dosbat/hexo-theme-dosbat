---
title: Grafana设置免登陆访问
tags:
  - Grafana
categories:
  - 服务与中间件
  - 监控告警
description: Grafana设置免密查看监控
abbrlink: l2afjj7m
permalink: l2afjj7m/
date: 2023-08-25 14:15:21
---

## 报错场景

## 需求场景

更方便查看Grafana监控数据，设置免登陆访问。

## 解决方法

#### 修改Grafana配置文件 

在`Grafana`的配置文件`/etc/grafana/grafana.ini` 中，找到`[auth.anonymous]`配置块，将其下的匿名访问控制`enabled`设置为`true`，组织权限设置为`Viewer`。

```ini
（Viewer：只读模式，Editor：可编辑模式，Admin：管理员模式）

[auth.anonymous]

# enable anonymous access

enabled = true

# specify organization name that should be used for unauthenticated users

org_name = Main Org.

# specify role for unauthenticated users

org_role = Viewer
```

#### 重启Grafana服务

```shell
systemctl restart grafana-server
```



#### 验证测试

访问`grafana`