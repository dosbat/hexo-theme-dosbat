---
title: Grafana忘记密码解决
tags:
  - Grafana
categories:
  - 服务与中间件
  - 监控告警
description: Grafana忘记密码解决,通常有两种方式
abbrlink: 9uafifqe
permalink: 9uafifqe/
date: 2023-08-20 9:15:21
---

## 报错场景

`Grafana`登录密码忘记

## 解决方法

#### 一、基于命令修改

##### 1）修改密码

```
grafana-cli admin reset-admin-password dosbat.com
```

注意：dosbat.com表示新密码；

##### 2）重启服务

```
systemctl restart grafana-server
```

------

#### 二、基于修改数据库信息

##### 1）查看Grafana配置文件，确定grafana.db的路径

配置文件路径：/etc/grafana/grafana.ini

```
[paths]
;data = /var/lib/grafana
[database]
# For "sqlite3" only, path relative to data_path setting
;path = grafana.db
```

通过配置文件得知`grafana.db`的完整路径如下：

`/var/lib/grafana/grafana.db`

或可通过`find`直接全盘查找`grafana.db`的路径：

`ind / -name "grafana.db"`

------

##### 2）使用sqlites修改admin密码

```bash
打开数据库

[root@local]# sqlite3 /var/lib/grafana/grafana.db

修改user表admin用户的password



#查看数据库中包含的表

.tables

#查看user表内容

select * from user;

#重置admin用户的密码为默认admin

update user set password = '59acf18b94d7eb0694c61e60ce44c110c7a683ac6a8f09580d626f90f4a242000746579358d77dd9e570e83fa24faa88a8a6', salt = 'F3FAxVm33R' where login = 'admin';

#退出sqlite3

.exit

好了，可以使用admin、admin登录了
```



------

##### 3）修改指定用户为管理员

`update user set is_admin = 1 where login = 'xxxx';`

修改完成并登录成功后不要忘记把`admin`用户名密码修改成自己的

### 测试验证

`网页登录即可`

