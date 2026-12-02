---
title: Linux 交互权限 /bin/false 与/sbin/nologin区别？
tags:
  - Docker
categories:
  - Linux 系统
  - 安全加固
description: 在Linux系统中，/bin/false和/sbin/nologin是两个常用的用于限制用户登录的交互权限。
abbrlink: 7cq90uvo
permalink: 7cq90uvo/
date: 2023-02-18 14:29:20
---

在Linux系统中，`/bin/false`和`/sbin/nologin`是两个常用的用于限制用户登录的交互权限。它们的区别如下：

## /bin/false:

`/bin/false`是一个占位符命令，它会立即返回一个假值，表示命令执行失败，因此用户无法登录系统进行交互式会话。当用户尝试使用该账户登录系统时，系统将立即关闭连接。用户可以通过`ssh`或`telnet`等网络服务连接到系统，但是无法执行任何操作。可以将`/bin/false`用于一些需要存在系统账户，但不允许该用户进行任何操作的情况，如`web`服务器中的`www-data`用户。

## /sbin/nologin:

`/sbin/nologin`命令会在用户尝试登录系统时显示一条拒绝登录的消息，并立即关闭连接。与`/bin/false`不同，`/sbin/nologin`可以为用户显示一条自定义的消息。通常，这条消息用于告诉用户为什么不能登录系统，并提供一些相关的信息，例如联系管理员的电子邮件地址。`/sbin/nologin`常用于禁止shell登录，并限制用户只能通过`sftp`或`scp`等特定的服务进行访问的情况。

综上所述，`/bin/false`和`/sbin/nologin`都是用于限制用户交互权限的命令，但`/bin/false`只是简单地关闭连接，而`/sbin/nologin`则会显示自定义消息并关闭连接。因此，在选择哪种方式限制用户登录时，需要根据实际情况来进行选择。