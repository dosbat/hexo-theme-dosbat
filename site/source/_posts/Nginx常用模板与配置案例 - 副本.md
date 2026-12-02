---
title: Nginx常用模板与配置案例
tags:
  - Nginx
categories:
  - 服务与中间件
  - Web 服务
description: Nginx是一个非常强大的Web服务器，其模块化的设计使得它非常灵活，可以通过各种不同的模块来扩展其功能。
abbrlink: kync6pf0
permalink: kync6pf0/
date: 2023-02-21 10:11:22
---

## ngx_http_proxy_module

该模块提供了`Nginx`作为反向代理服务器的功能，常用于将请求代理到其他`Web`服务器上。

示例配置：

```nginx
location / {
    proxy_pass http://localhost:8080;
}
```

上述配置将所有请求代理到本地`8080`端口的`Web`服务器上。

## ngx_http_rewrite_module

该模块允许通过正则表达式修改或重写`URL`，常用于将旧的URL重定向到新的`URL`上。

示例配置：

```nginx
location /old-url {
    rewrite ^/old-url(.*)$ /new-url$1 permanent;
}
```

上述配置将所有以`/old-url`开头的URL重定向到`/new-url`上。

## ngx_http_gzip_module

该模块提供了对响应内容的压缩功能，可以大幅减少传输数据量，加快网站的加载速度。

示例配置：

```nginx
gzip on;
gzip_types text/plain text/css application/json;
```

上述配置启用了gzip压缩，并指定了需要压缩的文件类型。

## ngx_http_access_module

该模块提供了访问控制功能，允许根据`IP`地址或其他条件来限制或允许访问。

示例配置：

```nginx
location /admin {
    allow 192.168.1.0/24;
    deny all;
}
```

上述配置只允许`192.168.1.0/24`网段的IP地址访问`/admin`目录。`ngx_http_proxy_module`

该模块提供了`Nginx`作为反向代理服务器的功能，常用于将请求代理到其他`Web`服务器上。

示例配置：

```nginx
location / {
    proxy_pass http://localhost:8080;
}
```

上述配置将所有请求代理到本地`8080`端口的`Web`服务器上。

## ngx_http_rewrite_module

该模块允许通过正则表达式修改或重写`URL`，常用于将旧的`URL`重定向到新的`URL`上。

示例配置：

```nginx
location /old-url {
    rewrite ^/old-url(.*)$ /new-url$1 permanent;
}
```

上述配置将所有以/old-url开头的URL重定向到/new-url上。

## ngx_http_gzip_module

该模块提供了对响应内容的压缩功能，可以大幅减少传输数据量，加快网站的加载速度。

示例配置：

```nginx
gzip on;
gzip_types text/plain text/css application/json;
```

上述配置启用了`gzip`压缩，并指定了需要压缩的文件类型。

## ngx_http_access_module

该模块提供了访问控制功能，允许根据`IP`地址或其他条件来限制或允许访问。

示例配置：

```nginx
location /admin {
    allow 192.168.1.0/24;
    deny all;
}
```

上述配置只允许`192.168.1.0/24`网段的`IP`地址访问`/admin`目录。