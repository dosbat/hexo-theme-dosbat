---
title: 每天一个Linux命令--过滤器xargs
tags:
  - Xargs
categories:
  - Linux 系统
  - 命令与 Shell
description: >-
  xargs命令是给其他命令传递参数的一个过滤器，也是组合多个命令的一个工具.它擅长将标准输入数据转换成命令行参数,`xargs`能够处理管道或者
  `stdin` 并将其转换成特定命令的命令参数.
abbrlink: zme43ppd
permalink: zme43ppd/
date: 2023-01-05 15:15:29
---

## 语法

```bash
 xargs [参数]
```

## 参数

| 参数 | 定义                     |
| ---- | ------------------------ |
| -n   | 多行输出                 |
| -d   | 自定义一个定界符         |
| -I   | 指定一个替换字符串{}     |
| -t   | 打印出 xargs 执行的命令  |
| -p   | 执行每一个命令时弹出确认 |

## 示例

### 多行输出

```bash
[root@dosbat ~]#cat test.txt | xargs -n3
```

### 自定义一个定界符：

```bash
[root@dosbat ~]#echo "nameXnameXnameXname" | xargs -dX

name name name name
```

### 指定一个替换字符串

```bash
[root@dosbat ~]#cat arg.txt | xargs -I {} ./sk.sh -p {} -l
-p aaa -l
-p bbb -l
-p ccc -l
```

### 打印出 xargs 执行的命令

```bash
[root@linuxcool ~]#ls | xargs -t -I{} echo {}
```

### 执行每一个命令时弹出确认，当你需要非常准确的确认每一次操作时

```bash
[root@linuxcool ~]#find . -maxdepth 1 -name "*.log" | xargs -p -I{} rm {}
```

