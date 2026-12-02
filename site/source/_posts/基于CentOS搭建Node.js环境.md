---
title: 基于CentOS搭建Node.js环境
tags:
  - Node.js
categories:
  - 服务与中间件
  - Web 服务
description: Node.js 是运行在服务端的 JavaScript, 是基于 Chrome JavaScript V8 引擎建立的平台。
abbrlink: y7jsajp9
permalink: y7jsajp9/
date: 2022-12-03 20:15:29
---

# 安装Node.js环境

**1.下载最新的稳定版到本地**

```bash
[root@dosbat ~]# wget https://nodejs.org/dist/v6.10.3/node-v6.10.3-linux-x64.tar.xz
```

**2.将其解压**

```bash
[root@dosbat ~]# tar xvJf node-v6.10.3-linux-x64.tar.xz
```

**3.将解压的 Node.js 目录移动到 /usr/local 目录下**

```bash
[root@dosbat ~]# mv node-v6.10.3-linux-x64 /usr/local/node-v6
```

**4.配置 node 软链接到 /bin 目录**

```bash
[root@dosbat ~]# ln -s /usr/local/node-v6/bin/node /bin/node
```

# 配置和使用npm

`npm` 是 `Node.js` 的包管理和分发工具。它可以让 `Node.js` 开发者能够更加轻松的共享代码和共用代码片段

**1.下载 `node` 的压缩包中已经包含了 `npm` , 我们只需要将其软链接到 `bin` 目录下即可**

```bash
[root@dosbat ~]# ln -s /usr/local/node-v6/bin/npm /bin/npm
```

**2.配置环境变量**

**2.1将 `/usr/local/node-v6/bin` 目录添加到 `$PATH` 环境变量中可以方便地使用通过 `npm` 全局安装的第三方工具**

```bash
[root@dosbat ~]# echo 'export PATH=/usr/local/node-v6/bin:$PATH' >> /etc/profile
```

**2.2生效环境变量**

```bash
[root@dosbat ~]# source /etc/profile
```

**3.使用 npm**

通过 `npm` 安装进程管理模块 `forever`

```bash
[root@dosbat ~]# npm install forever -g
```



- [参阅](https://cloud.tencent.com/developer/labs/lab/10040)