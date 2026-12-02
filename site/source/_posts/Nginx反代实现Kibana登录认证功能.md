---
title: Nginx反代实现Kibana登录认证功能
tags:
  - Nginx
categories:
  - 服务与中间件
  - Web 服务
description: Kibana是一个流行的开源数据可视化和分析平台，它通常与Elasticsearch一起使用。然而，Kibana并不提供内置的身份验证和授权机制，这就需要我们自己实现。Nginx是一款高性能的Web服务器和反向代理服务器，具有灵活、可扩展的特点。通过配置Nginx反向代理，我们可以为Kibana添加身份验证和授权的功能，从而限制访问和保护数据安全。
abbrlink: um7d77cm
permalink: um7d77cm/
date: 2023-04-21 12:00:15
---

## 前言

`Kibana`是一个流行的开源数据可视化和分析平台，它通常与`Elasticsearch`一起使用。然而，`Kibana`并不提供内置的身份验证和授权机制，这就需要我们自己实现。
`Nginx`是一款高性能的`Web`服务器和反向代理服务器，具有灵活、可扩展的特点。通过配置`Nginx`反向代理，我们可以为`Kibana`添加身份验证和授权的功能，从而限制访问和保护数据安全。

## 实现步骤

### 安装Nginx

使用命令行或者包管理器安装`Nginx`，并启动服务。例如，在`Ubuntu`系统上执行以下命令：

```bash
sudo apt-get update
sudo apt-get install nginx
sudo systemctl start nginx
```

### 配置Nginx反向代理

编辑`Nginx`配置文件`/etc/nginx/nginx.conf`，在`http`块中增加以下配置：

```bash
server {
    listen 80;
    server_name kibana.example.com;

    location / {
        proxy_pass http://localhost:5601/;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;

        auth_basic "Restricted Area";
        auth_basic_user_file /etc/nginx/.htpasswd;
    }
}
```

其中，`listen`用于指定监听端口和协议；`server_name`用于指定域名；`proxy_pass`用于指定反向代理的地址和端口号；`auth_basic`用于启用基本身份验证；`auth_basic_user_file`用于指定存储用户名和密码的文件路径。
##创建用户账号
使用`htpasswd`工具创建用户账号。例如，执行以下命令：

```bash
sudo apt-get install apache2-utils
sudo htpasswd -c /etc/nginx/.htpasswd username
```

其中，`-c`用于创建新的文件，`username`是要创建的用户名。

### 重启Nginx服务

编辑完配置文件后，重启`Nginx`服务使新配置生效：

```bash
sudo systemctl restart nginx
```

现在，访问`http://kibana.example.com/`将会出现身份验证提示框，输入用户名和密码后即可访问`Kibana`界面。

### 总结

通过`Nginx`反向代理实现`Kibana`登录认证功能，可以有效保护数据安全和隐私。需要注意的是，在生产环境中应该采用更加严格和复杂的身份验证和授权机制，以避免恶意攻击和数据泄露的风险。

## 取消认证

如果您想取消使用`Nginx`反向代理实现`Kibana`登录认证功能，可以按照以下步骤进行：

### 编辑Nginx配置文件

使用文本编辑器打开`Nginx`配置文件`/etc/nginx/nginx.conf`，找到之前添加的`Kibana`反向代理的配置。
注释或删除相关配置
将之前添加的`Kibana`反向代理的配置注释掉或者直接删除。例如，将以下代码注释或删除：

```bash
server {
    listen 80;
    server_name kibana.example.com;

    location / {
        proxy_pass http://localhost:5601/;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;

        auth_basic "Restricted Area";
        auth_basic_user_file /etc/nginx/.htpasswd;
    }
}
```

### 重启Nginx服务

编辑完配置文件后，重启`Nginx`服务使新配置生效：

```bash
sudo systemctl restart nginx
```

这样就成功取消了使用`Nginx`反向代理实现`Kibana`登录认证功能，现在可以直接访问`Kibana`界面而无需输入用户名和密码。
如果您不再需要使用`htpasswd`工具创建用户账号，可以直接删除其生成的.htpasswd文件。例如，执行以下命令删除该文件：

```bash
sudo rm /etc/nginx/.htpasswd
```

需要注意的是，如果您以后还需要使用`htpasswd`工具创建其他的基本身份验证账号，可以重新执行相应的命令。