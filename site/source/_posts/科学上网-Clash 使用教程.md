---
title: 科学上网-Clash 使用教程
tags:
  - Clash
categories:
  - 网络技术
  - 网络应用
description: Clash 是由 Go 语言开发的按规则进行代理线路自动分流的代理工具。目前 Clash 是各个翻墙机场适配最广泛的客户端之一，也是我们最推荐翻墙者使用的翻墙客户端。Clash 的 GUI 图形化界面软件在 Windows、macOS、Android、iOS 等不同的操作系统上由不同的开发者着手维护，所以也拥有不同的名字，在用户界面和使用习惯上也略有差异。
abbrlink: j1tvbaul
permalink: j1tvbaul/
date: 2023-02-11 16:11:22
---

## 特点

- 具有身份验证支持的本地 `HTTP/HTTPS/SOCKS` 服务器
- `Shadowsocks(R)、VMess、Trojan、Snell、SOCKS5、HTTP(S)` 出站支持
- 内置[假 IP](https://www.rfc-editor.org/rfc/rfc3089) `DNS` 服务器，旨在最大限度地减少 `DNS` 污染攻击的影响。支持 `DoH/DoT` 上游。
- 基于`域、GEOIP、IP-CIDR` 或进程名称的规则将数据包路由到不同的目的地
- 代理组允许用户实施强大的规则。支持自动回退、负载均衡或基于关闭延迟自动选择代理
- 远程提供商，允许用户远程获取代理列表而不是在配置中硬编码
- 透明代理：使用自动路由表/规则管理重定向 `TCP` 和 `TProxy TCP/UDP`
- 通过全面的 `HTTP RESTful API` 控制器进行热重载

## 安装Clash VPN客户端

首先需要在自己的设备上安装`Clash VPN`客户端。`Clash VPN`支持多个操作系统，例如`Windows`、`macOS`、`Linux`、`Android`和`iOS`。你可以在官方网站https://github.com/Dreamacro/clash/releases下载`Clash VPN`的最新版本。下载完成后，按照说明安装并启动`Clash VPN`客户端。

## 配置Clash VPN

在`Clash VPN`客户端中，配置文件是非常关键的部分。`Clash VPN`通过配置文件来确定`VPN`连接的规则和行为。在配置文件中，你可以设置`代理服务器`、`代理端口`、`协议`、`自定义规则`和`插件`等。

`Clash VPN`提供了多种配置文件格式，例如`YAML`和`JSON`。你可以选择你熟悉的格式来编写配置文件。以下是一个简单的`YAML`格式的配置文件示例：

```yaml
proxies:
  - name: "proxy"
    type: ss
    server: "server_address"
    port: 1234
    password: "password"
    cipher: "aes-256-gcm"
  - name: "direct"
    type: direct
  - name: "reject"
    type: reject
proxy-groups:
  - name: "global"
    type: select
    proxies:
      - proxy
      - direct
  - name: "default"
    type: select
    proxies:
      - global
      - reject
rule-providers:
  custom-rules:
    type: http
    behavior: classical
    url: "https://example.com/clash_rules.yaml"
rules:
  - RULE-SET,custom-rules,Global,reject

```

在这个配置文件中，我们定义了三个代理：一个`SS代理`，一个`直连代理`和一个`拒绝代理`。我们还定义了两个代理组：一个全局代理组和一个默认代理组。我们还添加了一个自定义规则提供者，它从一个外部URL加载规则文件。最后，我们使用规则集指令来将规则应用到默认代理组。

当然，以上是一个简单的配置示例，你可以根据自己的需求来编写配置文件。

## 启动VPN连接

在`Clash VPN`客户端中，你可以通过点击“启动”按钮来启动`VPN`连接。在连接成功后，你可以访问被封锁的网站或应用程序，同时也能够更加安全地上网。

## 监控VPN连接

`Clash VPN`客户端还提供了监控功能，你可以查看`VPN`连接的状态和实时流量。在`Clash VPN`客户端中，你可以在“监控”标签页中查看当前`VPN`连接的状态、连接时间、上传和下载速度等信息。你还可以通过点击“流量图表”按钮来查看`VPN`连接的流量使用情况。，你可以在“监控”标签页中查看当前`VPN`连接的状态、连接时间、上传和下载速度等信息。你还可以通过点击“流量图表”按钮来查看`VPN`连接的流量使用情况。

## 更新自定义规则

`Clash VPN`允许用户自定义规则来控制`VPN`连接的行为。在配置文件中，你可以设置自定义规则提供者，并从一个外部`URL`加载规则文件。当你需要更新规则文件时，你只需要编辑规则文件，然后重新启动`Clash VPN客户`端即可。

## 结论

`Clash VPN`是一款功能强大、灵活多变的`VPN`客户端，它可以帮助用户绕过网络封锁，保护隐私和安全。本文介绍了`Clash VPN`的安装、配置和使用方法，希望对读者有所帮助。如果你想深入了解`Clash VPN`，可以查阅官方文档和社区资料。