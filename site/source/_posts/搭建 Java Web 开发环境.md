---
title: 搭建 Java Web 开发环境
tags:
  - Java
  - Web
  - Tomcat
  - Jdk
  - MySQL
categories:
  - 编程开发
  - Java 生态
description: 通过配置 JDK 、Tomcat 和 Mysql，完成Java Web 开发环境的配置
abbrlink: vcco234p
permalink: vcco234p/
date: 2022-12-16 11:12:29
---

## 概述

通过配置 `JDK` 、`Tomcat` 和 `Mysql`，完成`Java Web` 开发环境的配置

## 安装JDK

**JDK 是开发Java程序必须安装的软件，我们查看一下 yum 源里面的 JDK：**

```bash
yum list java*
```

**选择适合本机的JDK，并安装：**

```bash
yum install java-1.7.0-openjdk* -y
```

**安装完成后，查看是否安装成功：**

```bash
java -version
```

# 安装 Tomcat

**进入本地文件夹**

```bash
cd /usr/local
```

**到官网找到 `Tomcat` 的下载链接，并下载到服务器中, 这里提供了一个快速下载 `Tomcat` 的地址：**

```bash
wget https://mc.qcloudimg.com/static/archive/fa66329388f85c08e8d6c12ceb8b2ca3/apache-tomcat-7.0.77.tar.gz
```

**解压这个文件夹：**

```bash
tar -zxf apache-tomcat-7.0.77.tar.gz
```

**重命名这个文件：**

```bash
mv apache-tomcat-7.0.77 /usr/local/tomcat7
```

**进入 bin 文件夹**

```bash
cd /usr/local/tomcat7/bin
```

**给这个文件夹下的所有 shell 脚本授予权限：**

```bash
chmod 777 *.sh
```

**开启tomcat服务：**

```bash
./startup.sh
```

# 安装 MySQL

**使用 yum 安装 MySQL：**

```bash
yum install -y mysql-server mysql mysql-devel
```

**安装完成后，启动 MySQL 服务：**

```bash
service mysqld restart
```

**设置 MySQL 账户 root 密码：**

```bash
/usr/bin/mysqladmin -u root password 'Password'
```

# 测试

**访问 Tomcat**

```bash
访问 http://ip:8080 
```