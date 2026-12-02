---
title: 【Docker存储】容器迁移
tags:
  - Docker
categories:
  - 容器与自动化
  - Docker
comments: true
description: 迁移在许多情况下都是不可避免的。硬件升级、数据中心变化、过时的操作系统，所有这些都可能成为迁移的触发点。
abbrlink: p6uku8d2
permalink: p6uku8d2/
date: 2023-08-31 11:12:12
---

## 背景

- 迁移在许多情况下都是不可避免的。硬件升级、数据中心变化、过时的操作系统，所有这些都可能成为迁移的触发点。

- `Docker`容器迁移通常是迁移任务的一部分。今天我们将看到将`Docker`容器从现有服务器迁移到另一台服务器的不同方法。

- 如何将`Docker`容器迁移到另一台服务器，没有直接将`Docker`容器从一台服务器迁移到另一台服务器的方法，我们通过使用下面这些方法中的一个或多个来解决`Docker`容器迁移的问题。

## Docker镜像迁移

通过将Docker镜像导出为文件，然后在目标环境中导入该文件，可以实现镜像的迁移。

导出镜像：在源环境中运行以下命令，将镜像导出为文件。

docker save -o image.tar image_name
导入镜像：将导出的镜像文件传输到目标环境，并在目标环境中运行以下命令，将镜像导入。

docker load -i image.tar

## Docker容器迁移

容器迁移包括容器的`停止`、`导出`、`传输`和`导入`。

- 停止容器：在源环境中停止容器。


```bash
docker stop container_name
```

- 
  导出容器：在源环境中运行以下命令，将容器导出为文件。

```bash
docker export -o container.tar container_name
```

- 传输容器：将导出的容器文件传输到目标环境。
- 导入容器：在目标环境中运行以下命令，将容器导入。

```bash
docker import container.tar
```

- 
  运行容器：在目标环境中启动导入的容器。

```bash
docker run container_name
```



## Docker容器数据卷迁移

容器的数据卷可以存储容器中的数据。如果需要迁移包含数据卷的容器，可以使用以下步骤：

- 创建数据卷容器：在源环境中创建一个仅用于数据卷的容器。


```
docker create -v /data --name data_container busybox
```

- 
  将数据卷挂载到源容器：在源容器中使用 --volumes-from选项将数据卷容器挂载到源容器。

```
docker run -d --volumes-from data_container --name source_container image_name
```

- 迁移数据卷：将数据卷容器的数据目录复制到目标环境。
- 创建目标容器：在目标环境中创建一个仅用于数据卷的容器。

```
docker create -v /data --name data_container busybox
```


将数据卷挂载到目标容器：在目标容器中使用 `--volumes-from`选项将数据卷容器挂载到目标容器。

```
docker run -d --volumes-from data_container --name target_container image_name
```


通过以上方式，可以在不同的`Docker`环境中迁移容器和相关的数据。根据具体需求和环境情况，选择适合的迁移方式。

