---
title: Grafana导入node_exporter图标后，页面显示Panel plugin not found:table-old
tags:
  - Grafana
categories:
  - 服务与中间件
  - 监控告警
description: 执行 sudo yum install -y yum-utils 报错
abbrlink: hjrgzzap
permalink: hjrgzzap/
date: 2023-01-10 9:15:21
---

## 报错场景

`Grafana`导入`node_exporter`图标后，页面显示`Panel plugin not found:table-old`

## 错误原因

- 可能是`Grafana`的版本比较老，建议将版本升级为`7.x`

## 解决方法

升级`Grafana`

### 查看Grafana版本

```bash
[root@prometheus ~]# grafana-server -v
Version 6.6.0 (commit: 5c11bbdfb4, branch: HEAD)
```

### 下载、升级

```bash
[root@prometheus ~]# wget https://dl.grafana.com/oss/release/grafana-7.2.1-1.x86_64.rpm
[root@prometheus ~]# yum localinstall grafana-7.2.1-1.x86_64.rpm
```

### 重启服务

```bash
[root@prometheus ~]# systemctl start grafana-server
```

### 验证

```bash
刷新页面即可
```

