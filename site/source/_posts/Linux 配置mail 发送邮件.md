---
title: Linux配置mail发送qq邮箱
tags:
  - 邮箱
categories:
  - Linux 系统
  - 系统管理
description: 日常工作需要发送邮件，用于日志查询监控报警
abbrlink: 0wuerpf3
permalink: 0wuerpf3/
date: 2023-01-01 16:05:59
---

## 配置安装mailx

``` bash
yum -y install mailx
```

### 配置文件

``` bash
    vim /etc/mail.rc
```
``` bash
    set from=发送方qq邮箱
    set smtp=smtps://smtp.qq.com:465
    set smtp-auth-user=发送方qq邮箱
    set smtp-auth-password=鉴权密码
    set smtp-auth=login
    set ssl-verify=ignore
    set nss-config-dir=/etc/pki/nssdb
```


## 获取邮箱鉴权密码

-     在任何邮箱平台中开启smtp,开启后会得到一个授权码
-     这个授权码就代替了密码（邮箱设置界面开启）

## 配SSL证书

### 下载证书输出到指定目录

``` bash
echo   -n " " |  openssl s_client -connect smtp.qq.com:465 | sed -ne  '/-BEGIN CERTIFICATE-/,/-END CERTIFIICATE-/p'  >  /etc/pki/nssdb/qq.crt
```

### 配置协议

``` bash
certutil -A -n 'qq' -t "P,P,P" -d /etc/pki/nssdb -i /etc/pki/nssdb/qq.crt
```

## 测试

``` bash
echo "hello world" | mail -s "test" 接收方邮箱地址
```
