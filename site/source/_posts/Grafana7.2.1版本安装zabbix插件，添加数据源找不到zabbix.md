---
title: Grafana7.2.1版本安装zabbix插件，添加数据源找不到zabbix
tags:
  - Grafana
  - Zabbix
categories:
  - 服务与中间件
  - 监控告警
description: Grafana7.2.1版本安装zabbix插件，添加数据源找不到zabbix
abbrlink: 3nbtw43n
permalink: 3nbtw43n/
date: 2022-12-20 9:15:21
---

## 报错场景

`Grafana7.2.1`版本安装`zabbix`插件，添加数据源找不到`zabbix`

## 解决方法

```ini
[root@prometheus ~]# vim /etc/grafana/grafana.ini

在690行 加上

[plugins]
;enable_alpha = false
;app_tls_skip_verify_insecure = false
allow_loading_unsigned_plugins = alexanderzobnin-zabbix-datasource#添加这行
```

**重启服务**

```bash
[root@prometheus ~]# systemctl restart grafana-server.service
```