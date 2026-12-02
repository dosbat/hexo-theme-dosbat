---
title: Maven 配置阿里源
tags:
  - Maven
  - Spring
  - Jar
categories:
  - 编程开发
  - Java 生态
description: Maven是一个项目管理工具，它包含了一个对象模型。一组标准集合，一个依赖管理系统。和用来运行定义在生命周期阶段中插件目标和逻辑。
abbrlink: 4vg519qs
permalink: 4vg519qs/
date: 2023-03-24 11:12:29
---

## 什么是Maven?

如今我们构建一个项目需要用到很多第三方的类库，如写一个使用`Spring`的`Web`项目就需要引入大量的`jar`包。一个项目Jar包的数量之多往往让我们瞠目结舌，并且`Jar`包之间的关系错综复杂，一个`Jar`包往往又会引用其他`Ja`r包，缺少任何一个`Jar`包都会导致项目编译失败。

以往开发项目时，程序员往往需要花较多的精力在引用`Jar`包搭建项目环境上，而这一项工作尤为艰难，少一个`Jar`包、多一个`Jar`包往往会报一些让人摸不着头脑的异常。

而`Maven`就是一款帮助程序员构建项目的工具，我们只需要告诉`Maven`需要哪些`Jar` 包，它会帮助我们下载所有的`Jar`，极大提升开发效率。

## 什么是Maven仓库？

`Maven`仓库用来存放`Maven`管理的所有`Jar`包。分为：`本地仓库` 和 `中央仓库`。

- 本地仓库：`Maven`本地的`Jar`包仓库。

- 中央仓库： `Maven`官方提供的远程仓库。

当项目编译时，`Maven`首先从本地仓库中寻找项目所需的`Jar`包，若本地仓库没有，再到`Maven`的中央仓库下载所需Jar包。


## 阿里云的maven仓库列表

https://maven.aliyun.com/mvn/view

## maven 配置指南

打开 `maven` 的配置文件（ `windows` 机器一般在 `maven` 安装目录的 **conf/settings.xml** ），在`<mirrors></mirrors>`标签中添加 `mirror` 子节点:

```xml
<mirror>
  <id>aliyunmaven</id>
  <mirrorOf>*</mirrorOf>
  <name>阿里云公共仓库</name>
  <url>https://maven.aliyun.com/repository/public</url>
</mirror>
```

解决无法下载`maven`依赖，如果想使用其它代理仓库，可在`<repositories></repositories>`节点中加入对应的仓库使用地址。以使用 `spring` 代理仓为例：

首先在  [maven仓库列表](https://maven.aliyun.com/mvn/view)找对应仓库使用地址；

其次`<repositories></repositories>`节点中加入对应的仓库使用地址；

```xml
<repository>
  <id>spring</id>
  <url>https://maven.aliyun.com/repository/spring</url>
  <releases>
    <enabled>true</enabled>
  </releases>
  <snapshots>
    <enabled>true</enabled>
  </snapshots>
</repository>
```

在你的 **pom.xml** 文件`<denpendencies></denpendencies>`节点中加入你要引用的文件信息：

```xml
<dependency>
  <groupId>[GROUP_ID]</groupId>
  <artifactId>[ARTIFACT_ID]</artifactId>
  <version>[VERSION]</version>
</dependency>
```

执行拉取命令：

```bash
mvn install
```

## 参考

https://developer.aliyun.com/mvn/guide