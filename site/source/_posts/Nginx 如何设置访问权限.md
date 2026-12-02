---
title: Nginx 如何设置访问权限
tags:
  - Nginx
categories:
  - 服务与中间件
  - Web 服务
description: Nginx是一款高性能、可靠的Web服务器软件，同时也是一款功能丰富的反向代理服务器。在使用Nginx搭建Web服务时，有时需要对访问权限进行设置，以保障服务器的安全性。本文将介绍如何使用Nginx设置访问权限。
abbrlink: 7vu0rh1r
permalink: 7vu0rh1r/
date: 2023-03-07 11:00:15
---

## 前言

`Nginx`是一款高性能、可靠的`Web`服务器软件，同时也是一款功能丰富的反向代理服务器。在使用`Nginx`搭建`Web`服务时，有时需要对访问权限进行设置，以保障服务器的安全性。本文将介绍如何使用`Nginx`设置访问权限。

## 配置

### 使用基本身份验证

基本身份验证`（Basic Authentication`）是一种简单但有效的身份验证方式，通过在`HTTP`请求头中添加用户名和密码信息，来验证用户身份。`Nginx`提供了基本身份验证的功能，可以在`nginx.conf`文件中进行配置。具体步骤如下：

#### 安装`Apache`工具包

基本身份验证需要使用`htpasswd`工具，该工具可以生成密码文件，记录用户名和密码的加密信息。在`Ubuntu`系统中，可以使用以下命令安装`Apache`工具包：

```bash
sudo apt-get install apache2-utils
```

#### 生成密码文件

使用以下命令生成密码文件：

```bash
sudo htpasswd -c /etc/nginx/.htpasswd username
```

#### 配置`Nginx`

在`nginx.conf`文件中添加以下配置：

```nginx
location / {
    auth_basic "Restricted"; # 自定义验证信息
    auth_basic_user_file /etc/nginx/.htpasswd; # 密码文件路径
    # other configuration
}
```

其中，`auth_basic`指定验证信息，`auth_basic_user_file`指定密码文件路径。保存配置文件后，使用以下命令重载`Nginx`：

```bash
sudo nginx -s reload
```

### 使用IP地址限制

`IP`地址限制是一种限制访问来源的方式，只有在白名单中的`IP`地址才能够访问服务器。`Nginx`也提供了`IP`地址限制的功能，可以在`nginx.conf`文件中进行配置。具体步骤如下：

#### 编辑nginx.conf文件

在nginx.conf文件中添加以下配置：

```nginx
location / {
    allow 192.168.1.0/24; # 允许访问的IP地址范围
    deny all; # 拒绝其他IP地址的访问
    # other configuration
}
```

其中，`allow`指定允许访问的IP地址范围，`deny all`指定拒绝其他`IP`地址的访问。保存配置文件后，使用以下命令重载`Nginx`：

```bash
sudo nginx -s reload
```

### 使用SSL/TLS加密通信

`SSL/TLS`是一种常用的加密通信方式，可以保障客户端与服务器之间的通信安全。`Nginx`可以通过配置`SSL/TLS`证书来启用加密通信。具体步骤如下：

#### 获取SSL/TLS证书

可以从证书颁发机构`（CA）`或自己创建一个自签名证书。在`Ubuntu`系统中，可以使用以下命令生成自签名证书：

```bash
sudo openssl req -x509 -nodes -days 365 -newkey rsa:2048 -keyout /etc/nginx/cert.key -out /etc/nginx/cert.crt
```

该命令将生成一个自签名证书，有效期为`365`天，私钥存储在`/etc/nginx/cert.key`文件中，证书存储在`/etc/nginx/cert.crt`文件中。可以根据实际情况修改参数。

#### 配置Nginx

在`nginx.conf`文件中添加以下配置：

```nginx
server {
    listen 443 ssl;
    server_name example.com; # 服务器域名
    ssl_certificate /etc/nginx/cert.crt; # 证书路径
    ssl_certificate_key /etc/nginx/cert.key; # 私钥路径
    # other configuration
}
```

其中，`listen`指定监听端口和使用`SSL/TLS`加密，`server_name`指定服务器域名，`ssl_certificate`和`ssl_certificate_key`指定证书和私钥的路径。保存配置文件后，使用以下命令重载`Nginx`：

```bash
sudo nginx -s reload
```

## 总结

本文介绍了使用`Nginx`设置访问权限的三种方式：基本身份验证、`IP`地址限制和`SSL/TLS`加密通信。这些方式都可以有效地保障服务器的安全性，可以根据实际需求选择适合的方式。在配置`Nginx`时，需要仔细检查配置文件，确保配置正确无误，以避免不必要的安全风险。

