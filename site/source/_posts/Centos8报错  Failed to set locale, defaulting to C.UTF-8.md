---
title: Centos8报错  Failed to set locale, defaulting to C.UTF-8
tags:
  - repo
categories:
  - Linux 系统
  - 故障排查
description: Centos8报错  Failed to set locale, defaulting to C.UTF-8
abbrlink: oejnn2od
permalink: oejnn2od/
date: 2023-06-01 12:15:29
---

## 报错场景


​    

`CentOS 8`中执行`命令`，出现报错：`Failed to set locale, defaulting to C.UTF-8`



## 错误原因

- 没有安装相应的语言包。
- 没有设置正确的语言环境。

## 解决方法

### 方法1

- 设置语言环境需使用命令 locale
- `locale -a 命令，`查看目前系统已安装的语言包
- 安装中文语言包，命令`yum install glibc-langpack-zh`
- `安装英文语言包，命令 dnf install glibc-langpack-en` 或 `dnf install langpacks-en glibc-all-langpacks -y`

### **方法2**

**设置正确的语言环境**

```
echo "export LC_ALL=en_US.UTF-8" >> /etc/profile
source /etc/profile
```

或使用命令`locale -gen en_US.UTF-8`