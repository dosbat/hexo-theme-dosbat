---
title: Python3安装及设置环境变量
tags:
  - python
categories:
  - 编程开发
  - Python
description: Python由荷兰数学和计算机科学研究学会的吉多·范罗苏姆于1990年代初设计，作为一门叫做ABC语言的替代品。
abbrlink: snt3ew3v
permalink: snt3ew3v/
date: 2023-03-24 15:15:29
---

## 背景

`Python`由荷兰数学和计算机科学研究学会的吉多·范罗苏姆于`1990`年代初设计，作为一门叫做`ABC`语言的替代品。

## Centos

### 检查当前系统是否已安装Python

在终端中输入以下命令来检查系统是否已安装Python：

```
python --version
```

如果`Python`已安装，终端将显示`Python`的版本号。如果未安装，将显示错误消息。

### 安装Python环境

如果`Python`未安装，可以通过以下命令来安装：

```
sudo yum install python3
```

这将安装最新版本的`Python 3`。

### 设置环境变量

一旦`Python`被安装，需要将其添加到系统的环境变量中，以便能够在终端中直接访问它。可以使用以下命令来打开`.bashrc`文件：

```
nano ~/.bashrc
```

在文件的末尾添加以下行：

```
export PATH=$PATH:/usr/bin/python3
```

保存并关闭文件。

### 重新加载环境变量

使用以下命令重新加载环境变量，以便使更改生效：

```
source ~/.bashrc
```

### 验证Python环境

输入以下命令来验证`Python`环境是否正确设置：

```
python3 --version
```

终端将显示`Python`的版本号，表明`Python`环境已成功设置。

## Ubuntu

在`Ubuntu`上安装`Python 3`并设置环境变量需要以下步骤：

1. ### 检查当前系统是否已安装Python

在终端中输入以下命令来检查系统是否已安装Python：

```bash
python3 --version
```

如果Python已安装，终端将显示Python的版本号。如果未安装，将显示错误消息。

### 安装Python环境

如果Python未安装，可以通过以下命令来安装：

```bash
sudo apt-get update
sudo apt-get install python3
```

这将安装最新版本的`Python 3`。

### 设置环境变量

一旦`Python`被安装，需要将其添加到系统的环境变量中，以便能够在终端中直接访问它。可以使用以下命令来打开.bashrc文件：

```bash
nano ~/.bashrc
```

在文件的末尾添加以下行：

```bash
export PATH=$PATH:/usr/bin/python3
```

保存并关闭文件。

### 重新加载环境变量

使用以下命令重新加载环境变量，以便使更改生效：

```bash
source ~/.bashrc
```

### 验证Python环境

输入以下命令来验证Python环境是否正确设置：

```bash
python3 --version
```

终端将显示`Python`的版本号，表明`Python`环境已成功设置。

这样，就可以在`Ubuntu`上安装`Python 3`并设置环境变量了。