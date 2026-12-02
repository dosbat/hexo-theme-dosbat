---
title: MySQL数据备份及还原 (二 )-xtrabackup工具
tags:
  - MySQL
  - xtrabackup
categories:
  - 服务与中间件
  - 数据库
description: Xtrabackup是一个对InnoDB做数据备份的工具，支持在线热备份（备份时不影响数据读写），是商业备份工具InnoDB Hotbackup的一个很好的替代品。
abbrlink: dld6c6wa
permalink: dld6c6wa/
date: 2023-01-12 09:12:19
---

## 概述

`MySQL` 数据库备份和恢复是数据库管理员日常工作中的一项重要任务。在备份和恢复数据时，可以使用多种工具，其中之一就是 `xtrabackup`。`xtrabackup` 是一个 `MySQL` 数据库备份和还原工具，由 `Percona` 开发，它支持对 `InnoDB` 存储引擎的在线备份和恢复。

## 安装 xtrabackup

首先，我们需要安装 `xtrabackup` 工具。`xtrabackup` 支持多种操作系统，如 `Linux`、`macOS` 和 `Windows`。

在 `Linux` 系统上，可以使用以下命令来安装 `xtrabackup`：

```bash
$ wget https://www.percona.com/downloads/XtraBackup/Percona-XtraBackup-2.4.20/binary/tarball/percona-xtrabackup-2.4.20-Linux-x86_64.tar.gz
$ tar -xvf percona-xtrabackup-2.4.20-Linux-x86_64.tar.gz
$ cd percona-xtrabackup-2.4.20-Linux-x86_64/bin
$ sudo cp -r * /usr/local/bin/
```

## 备份 MySQL 数据库

使用 `xtrabackup` 备份 `MySQL` 数据库非常简单。只需要使用以下命令：

```bash
$ xtrabackup --backup --user=<username> --password=<password> --target-dir=/path/to/backup/directory
```

其中，`<username>` 和 `<password>` 是 `MySQL` 数据库的用户名和密码。`/path/to/backup/directory` 是备份文件存放的目录。

在备份过程中，`xtrabackup` 工具会锁定 `InnoDB` 存储引擎，但不会锁定 `MyISAM` 存储引擎。因此，在备份之前，最好将所有表转换为 `InnoDB` 存储引擎。

备份完成后，备份目录中将包含备份文件和一个 `xtrabackup_info` 文件，其中包含有关备份过程的详细信息。

## 恢复 MySQL 数据库

使用 xtrabackup 进行数据库恢复也非常简单。只需要使用以下命令：

```bash
$ xtrabackup --prepare --target-dir=/path/to/backup/directory
```

这个命令会将备份文件还原到原始数据目录中，并对备份文件进行必要的清理。在还原之前，确保 `MySQL` 数据库已经停止运行。

恢复完成后，启动 `MySQL` 数据库即可。

## 使用 xtrabackup 进行增量备份

`xtrabackup` 还支持增量备份。增量备份只备份自上次备份以来发生更改的数据。这样可以大大减少备份文件的大小和备份时间。

以下是使用 `xtrabackup` 进行增量备份的步骤：

- 首先进行完整备份，使用以下命令

```bash
$ xtrabackup --backup --user=<username> --password=<password> --target-dir=/path/to/full/backup/directory
```

- 完整备份完成后，执行增量备份，使用以下命令

```bash
$ xtrabackup --backup --user=<username> --password=<password> --target-dir=/path/to/incremental/backup/directory --incremental-basedir=/path/to/full/backup/directory
```

其中，`/path/to/incremental/backup/directory` 是增量备份文件存放的目录，`/path/to/full/backup/directory` 是完整备份文件的目录。

- 备份完成后，使用以下命令将备份文件还原到原始数据目录中

```bash
$ xtrabackup --prepare --target-dir=/path/to/full/backup/directory --incremental-dir=/path/to/incremental/backup/directory
```

恢复完成后，启动 `MySQL` 数据库即可。

## 总结

`xtrabackup` 是一个功能强大的 `MySQL` 数据库备份和恢复工具，支持对 `InnoDB` 存储引擎的在线备份和恢复。它还支持增量备份，可以大大减少备份文件的大小和备份时间。在备份和恢复 `MySQL` 数据库时，使用 `xtrabackup` 工具可以使任务变得更加简单和高效。

当然，在实际使用过程中，还有很多细节需要注意。例如，备份和恢复时需要考虑到 `MySQL` 数据库的版本和配置等因素。因此，在使用 `xtrabackup` 进行 `MySQL` 数据库备份和恢复之前，建议仔细阅读相关文档并进行充分的测试，以确保数据的安全和完整性。