---
title: Centos7使用pip3命令安装Ansible 2.11
tags:
  - Ansible
categories:
  - 容器与自动化
  - 自动化运维
description: Ansible是新出现的自动化运维工具，基于Python开发，集合了众多运维工具（puppet、cfengine、chef、func、fabric）的优点，实现了批量系统配置、批量程序部署、批量运行命令等功能。
abbrlink: rrxcmfbh
permalink: rrxcmfbh/
date: 2022-12-14 17:15:20
---

# Ansible简介

- 批量管理Server的工具
- 无需部署Agent，通过ssh管理
- 流行的自动化运维工具：https://github.com/ansible/ansible

# 环境说明

```bash
Centos7.6
```

# 使用源码安装Python3.9.8

## 升级pip

```bash
pip3 install --upgrade pip
```

## 安装Ansible最新版本

```bash
#/usr/local/python/bin/pip3 install ansible
pip3 install ansible
 
#/usr/local/python/bin/ansible --version
ansible --version
 
ln -s /usr/local/python/bin/ansible /usr/local/bin/
ansible --version
```

## 安装Ansible指定版本

```bash
#/usr/local/python/bin/pip3 install ansible==2.1.1
#/usr/local/python/bin/pip3 install ansible==1.9.1
pip3 install ansible==2.1.1
pip3 install ansible==1.9.1
```

## 查看帮助

```bash
/usr/local/python/bin/ansible-doc -l    #查看总帮助
/usr/local/python/bin/ansible-doc -s shell  #查看shell模块的帮助
/usr/local/python/bin/ansible-doc -s raw
```