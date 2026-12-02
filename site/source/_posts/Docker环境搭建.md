---
title: Docker环境搭建
tags:
  - Docker
categories:
  - 容器与自动化
  - Docker
description: Docker是一个开源的应用容器引擎，让开发者可以打包他们的应用以及依赖包到一个可移植的镜像中，然后发布到任何流行的Linux或Windows机器上，也可以实现虚拟化。容器是完全使用沙箱机制，相互之间不会有任何接口。Docker是一个开源的应用级别的虚拟化工具，可以将任何应用包装在LXC容器中运行。
abbrlink: 7iil4clw
permalink: 7iil4clw/
date: 2023-02-01 11:11:12
---

`Docker` 是一个开源的应用容器引擎，让开发者可以打包他们的应用以及依赖包到一个可移植的镜像中，然后发布到任何流行的 `Linux`或`Windows` 机器上，也可以实现虚拟化。容器是完全使用沙箱机制，相互之间不会有任何接口。`Docker` 是一个开源的应用级别的虚拟化工具，可以将任何应用包装在`LXC容器`中运行。

# 操作系统要求

要安装 `Docker` 引擎，您需要 `CentOS 7 或 8` 的维护版本。不支持或测试存档版本。

该`centos-extras库`必须启用。默认情况下启用此存储库，但如果您已禁用它，则需要 重新启用它。

`overlay2`推荐使用存储驱动。

# 卸载旧版本

旧版本的 `Docker` 被称为`docker`或d`ocker-engine`。如果安装了这些，请卸载它们以及相关的依赖项。

```ini
[root@nues ~]# yum remove docker \
                  docker-client \
                  docker-client-latest \
                  docker-common \
                  docker-latest \
                  docker-latest-logrotate \
                  docker-logrotate \
                  docker-engine
```

# 安装与配置

**1.首先安装 Docker 必要依赖包 ：**

```csharp
[root@nues ~]# yum install -y yum-utils device-mapper-persistent-data lvm2
```

**2.由于自带 `yum` 没有 `Docker-CE` 所以我们需要先增加 `docker repo`(官方源国内访问不到，添加阿里云的源)：**

```arduino
[root@nues ~]# yum-config-manager --add-repo http://mirrors.aliyun.com/docker-ce/linux/centos/docker-ce.repo
```

**3.用 yum 安装 Docker：**

```csharp
[root@nues ~]# yum install -y docker-ce
```

**4.直接yum安装，安装成功后查看版本**

```csharp
[root@nues ~]# docker -v
```

**5.启动docker**

```csharp
[root@nues ~]# systemctl start docker
```

**6.设置开机启动**

```csharp
[root@nues ~]# systemctl enable docker
```

**7.查看docker状态**

```csharp
[root@nues ~]# systemctl status docker
```

**8.配置镜像加速器**
因为国内访问`Docker Hub`较慢,可以使用腾讯云提供的国内镜像源,加速访问`Docker Hub`（采用阿里云提供镜像源）

```perl
[root@nues ~]# mkdir -p /etc/docker
[root@nues ~]# tee /etc/docker/daemon.json <<-'EOF'
> {
>   "registry-mirrors": ["https://自已的编码.mirror.aliyuncs.com"]
> }
> EOF
{
  "registry-mirrors": ["https://自已的编码.mirror.aliyuncs.com"]
}

[root@nues ~]# systemctl daemon-reload  #重新加载服务配置文件
[root@nues ~]# systemctl restart docker #重启服务
```

# 验证与应用

**1.下载一个官方的 hello-world 镜像到本地**

```arduino
[root@nues ~]# docker run hello-world
Unable to find image 'hello-world:latest' locally
latest: Pulling from library/hello-world
2db29710123e: Pull complete 
...
```

**2.下载好的镜像就会出现在镜像列表里**

```csharp
[root@nues ~]# docker images
REPOSITORY    TAG       IMAGE ID       CREATED        SIZE
hello-world   latest    feb5d9fea6a5   26 hours ago   13.3kB
```

**3.运行容器**

```csharp
[root@nues ~]# docker run hello-world

Hello from Docker!
This message shows that your installation appears to be working correctly.
...
```

**4.查看所有的容器信息**

```erlang
[root@nues ~]# docker ps -a
CONTAINER ID   IMAGE         COMMAND    CREATED          STATUS                      PORTS     NAMES
6a0df7b2d4eb   hello-world   "/hello"   44 seconds ago   Exited (0) 44 seconds ago             intelligent_franklin
部分参数释义：
.CONTAINER ID  容器ID
.Image 镜像ID
.COMMAND  指令
.Created 创建容器的时间点.
.Ports 暴露的端口.
.Status 容器状态.
.Names 容器名称.
```

# 参考

参考文章:https://docs.docker.com/engine/install/centos/