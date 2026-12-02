---
title: Centos错误：Local Time与实际相差8小时
tags:
  - repo
categories:
  - Linux 系统
  - 故障排查
description: Centos错误：Local Time与实际相差8小时
abbrlink: 7pwfbdlf
permalink: 7pwfbdlf/
date: 2022-05-01 11:15:29
---

## 报错场景


​    `Local Time`与实际相差8小时

## 解决步骤

这通常是时区设置不正确引起的。可以按照以下步骤检查和更正时区设置：

1. 使用`timedatectl`命令查看当前系统的时区设置：

   ```bash
   timedatectl
   ```

2. 如果时区设置不正确，则可以使用以下命令更改时区设置：

   ```bash
   timedatectl set-timezone <timezone>
   ```

   其中`<timezone>`应替换为您所在的时区，例如`Asia/Shanghai`。

3. 更改后，再次运行`timedatectl`命令来验证时区设置是否正确。

   ```bash
   timedatectl
   ```

4. 如果仍然存在问题，可能需要同步系统时钟。可以使用以下命令手动同步系统时钟：

   ```bash
   sudo systemctl stop chronyd
   sudo ntpdate pool.ntp.org
   sudo systemctl start chronyd
   ```

   这将停止`chronyd`服务，使用`ntpdate`工具从`pool.ntp.org`同步系统时钟，然后重新启动`chronyd`服务。