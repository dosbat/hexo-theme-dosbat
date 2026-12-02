---
title: Docker加速器收集-国内
tags:
  - Docker
categories:
  - 容器与自动化
  - Docker
description: >-
  Docker是一个用于开发、传送和运行应用程序的开放平台。Docker 使您能够将应用程序与基础设施分开，以便您可以快速交付软件。使用
  Docker，您可以像管理应用程序一样管理基础设施。通过利用 Docker
  的快速交付、测试和部署代码的方法，您可以显着减少编写代码和在生产中运行代码之间的延迟。
abbrlink: 1l3cjofg
permalink: 1l3cjofg/
date: 2024-12-01 13:11:22
---

#### 可用镜像地址

> 1、https://docker.m.daocloud.io
>
> 2、https://dockerpull.com
>
> 3、https://atomhub.openatom.cn
>
> 4、https://docker.1panel.live
>
> 5、https://dockerhub.jobcher.com
>
> 6、https://hub.rat.dev
>
> 7、https://docker.registry.cyou
>
> 8、https://docker.awsl9527.cn
>
> 9、https://do.nark.eu.org/
>
> 10、https://docker.ckyl.me
>
> 11、https://hub.uuuadc.top
>
> 12、https://docker.chenby.cn
>
> 13、https://docker.ckyl.me

使用方法

```bash
sudo tee /etc/docker/daemon.json <<-'EOF'
{
  "registry-mirrors": [
    "https://2a6bf1988cb6428c877f723ec7530dbc.mirror.swr.myhuaweicloud.com",
    "https://docker.m.daocloud.io",
    "https://hub-mirror.c.163.com",
    "https://mirror.baidubce.com",
    "https://your_preferred_mirror",
    "https://dockerhub.icu",
    "https://docker.registry.cyou",
    "https://docker-cf.registry.cyou",
    "https://dockercf.jsdelivr.fyi",
    "https://docker.jsdelivr.fyi",
    "https://dockertest.jsdelivr.fyi",
    "https://mirror.aliyuncs.com",
    "https://dockerproxy.com",
    "https://mirror.baidubce.com",
    "https://docker.m.daocloud.io",
    "https://docker.nju.edu.cn",
    "https://docker.mirrors.sjtug.sjtu.edu.cn",
    "https://docker.mirrors.ustc.edu.cn",
    "https://mirror.iscas.ac.cn",
    "https://docker.rainbond.cc"
  ]
}

EOF
----
systemctl daemon-reload
systemctl restart docker

```

