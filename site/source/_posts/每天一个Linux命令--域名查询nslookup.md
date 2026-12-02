---
title: 每天一个Linux命令--域名查询nslookup
tags:
  - Nslookup
categories:
  - Linux 系统
  - 命令与 Shell
description: nslookup命令的英文全称为 “query Internet name server interactively ”。nslookup命令主要用来查询域名的DNS信息。在使用nslookup之前，先确保已经安装了它，nslookup属于bind-utils包下一个命令 。nslookup有两种工作模式：“交互模式”和“非交互模式”。在命令行中直接输入nslookup，无需输入任何参数即进入交互模式，由“>”提示。
abbrlink: qbnrk9ie
permalink: qbnrk9ie/
date: 2023-01-08 9:12:21
---

# 语法

```bash
nslookup [参数] [域名]
```

# 参数

| 参数         | 含义                     |
| ------------ | ------------------------ |
| -sil         | 不显示任何警告信息       |
| exit         | 退出命令                 |
| server       | 指定解析域名的服务器地址 |
| set type=soa | 设置查询域名授权起始信息 |
| set type=a   | 设置查询域名A记录        |
| set type=mx  | 设置查询域名邮件交换记录 |

# 示例

## 在非交互模式下查询域名基本信息

```bash
[root@dosbat ~]# nslookup dosbat.com
Server:         183.60.83.19
Address:        183.60.83.19#53

Non-authoritative answer:
Name:   dosbat.com
Address: 42.192.42.243
```

## 进入交互模式下查询域名信息

```bash
[root@dosbat ~]# nslookup
> dosbat.com
Server:         183.60.83.19
Address:        183.60.83.19#53

Non-authoritative answer:
Name:   dosbat.com
Address: 42.192.42.243
>
```
## 在交互模式下使用“set”选项设置域名查询类型进行查询

```bash
[root@dosbat ~]# nslookup
> set type=mx
> dosbat.com
Server:         183.60.83.19
Address:        183.60.83.19#53

Non-authoritative answer:
dosbat.com      mail exchanger = 10 mx.ym.163.com.

Authoritative answers can be found from:
```


