---
title: 关于本站
heading_icon: info
description: Dosbat 是基于 Hexo 与自研 Dosbat 主题构建的工程知识库，收录工程实践、技术手册与排障记录，并提供运维与网络工具。
date: 2026-12-02 09:00:00
updated: 2026-12-07
related_links:
  - title: 文章归档
    path: archives/
    icon: archive
    description: 按年回看配置与排障记录
  - title: 技术手册
    path: manuals/
    icon: book
    description: 命令、速查与操作指南
  - title: 运维工具
    path: tools/all/
    icon: terminal
    description: 计算、连通性与生命周期查询
  - title: 资源收藏
    path: favorites/
    icon: bookmark
    description: 常用文档、项目与工具
---
## 工程经验，随时可查

记录编程、网络、系统运维和弱电工程中的配置、排障与实践。

## 内容与写作

这里是 Dosbat 的个人工程知识库。文章尽量写清环境、现象、检查过程和验证结果，方便下次遇到同类问题时复用。归档按发布日期排列，可从年份索引展开对应列表；长列表按月分段。「最近更新」显示更新日期。

[技术手册](/manuals/) 整理 Linux、Docker、Kubernetes、Python、Shell 等常用命令和操作指南。[资源收藏](/favorites/) 可按名称、用途、域名与标签组合搜索，也可分享结果链接。

[运维工具](/tools/all/) 收录 [镜像连通性](/tools/net/)、[端口速查](/tools/ports/) 和 [运维计算器](/tools/calc/)。计算器支持 Cron、RAID 和 IPv4 子网划分。[版本与生命周期](/tools/lifecycle/?view=eol) 可查询软件的常规维护和延长支持期限。

## 建站历程

1. **Hexo 博客** — 从记录工程实践和排障过程开始。
2. **自研主题** — 围绕长文阅读、命令搜索与资料索引开发 Dosbat 主题。
3. **手册与工具** — 将长期维护的资料集中到手册，加入运维查询、计算和生命周期工具。

## 技术与开源

本站以 [Hexo](https://hexo.io/) 和 [EJS](https://ejs.co/) 生成静态页面，由 [GitHub Actions](https://github.com/dosbat/hexo-theme-dosbat/actions) 检查、构建并部署到 [GitHub Pages](https://pages.github.com/)。[Pagefind](https://pagefind.app/) 提供文章和手册的全文索引，部分实时工具数据由 [Vercel](https://vercel.com/) 接口提供。

[Dosbat 主题](https://github.com/dosbat/hexo-theme-dosbat#阅读与组件) 采用 MIT 许可。安装、主题切换和阅读组件见 README。Hexo 站点可按 [运维工具箱启用说明](https://github.com/dosbat/hexo-theme-dosbat#运维工具箱) 使用浏览器本地的计算与查询功能。

## 反馈与资料许可

遇到问题或有改进建议，欢迎在 [GitHub Issues](https://github.com/dosbat/hexo-theme-dosbat/issues) 留言，也可以提交 Pull Request。想直接联系作者，可发邮件至 [dosbat666@gmail.com](mailto:dosbat666@gmail.com)。

手册中的部分资料来自 [linux-command](https://github.com/jaywcjlove/linux-command) 与 [Quick Reference](https://github.com/jaywcjlove/reference)，相应许可随项目保留。主题代码的 MIT 许可适用于主题代码；文章、图片与第三方内容遵循各自原有许可。
