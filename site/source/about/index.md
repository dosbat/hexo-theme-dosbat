---
title: 关于本站
heading_icon: info
description: Dosbat 是基于 Hexo 与自研 Dosbat 主题构建的工程知识库，收录工程实践、技术手册与排障记录，并提供运维与网络工具。
date: 2026-12-02 09:00:00
updated: 2026-12-06
related_links:
  - title: 文章库
    path: articles/
    icon: file
    description: 工程实践与排障记录
  - title: 手册总览
    path: manuals/
    icon: book
    description: 命令、速查与操作指南
  - title: 运维工具箱
    path: tools/calc/
    icon: terminal
    description: Cron、RAID 与子网计算
  - title: 收藏
    path: favorites/
    icon: folder
    description: 常用文档、项目与工具
---
## 工程经验，随时可查

这里是 Dosbat 的个人工程知识库，记录编程开发、网络技术、系统运维与弱电工程中的问题、配置和实践，也把值得反复查阅的资料整理成手册与收藏。

写给下一次遇到同样问题的自己，也分享给正在寻找答案的同行。尽量把环境、现象、检查过程和验证结果写清楚，让记录可以再次使用。

## 本站主题

本站使用自行开发的 [Dosbat 主题](https://github.com/dosbat/hexo-theme-dosbat)，基于 Hexo 构建。界面按设备本地时间在 06:00 切换浅色、20:00 切换深色。点击月亮进入深色，点击太阳进入浅色，支持的浏览器会短暂淡入新主题。同一标签页内换章节时会保留选择，直到下次自动切换。翡翠绿强调色、等宽代码和终端窗格兼顾桌面与手机阅读。 [主题阅读与组件说明](https://github.com/dosbat/hexo-theme-dosbat#阅读与组件)

主题包含文章、分类、标签、手册、收藏和年月归档。按 `/` 可以打开搜索面板，按 Linux 命令、技术文档或文章筛选结果，也可以点击示例关键词开始搜索。阅读手册时，左侧可切换条目，右侧目录会标出正在阅读的小节。代码块提供语法高亮、语言标识、行号和复制按钮。文章末尾可复制链接或使用分享按钮。

文章顶部按分类展示背景图案，集中显示标题、摘要与阅读信息。分类列表使用对应的领域图案与简介，全部文章、归档、收藏、手册和工具页也有各自的标题卡片。 [主题阅读与组件说明](https://github.com/dosbat/hexo-theme-dosbat#阅读与组件)

首页「领域探索」按分类展示入口图标，常用手册卡片可直接打开 Docker、Linux、Kubernetes、Python 和 Shell 手册。[手册总览](/manuals/) 也提供技术速查入口，六张卡片均显示对应 Logo 与用途简介。页脚可通过 Logo 和名称识别本站使用的技术。 [README 的首页说明](https://github.com/dosbat/hexo-theme-dosbat#首页与终端)

打开任一手册后，索引顶部会显示与手册对应的图案和简介。

[Python 手册](/manuals/python/) 包含数据处理、并发、配置、时区和断点调试。[Shell 手册](/manuals/shell/) 包含 Bash 参数、日志处理、定时任务、备份恢复和脚本自测。两本手册各 16 章，附有代码示例、排错方法及官方参考。 [README 的手册配置说明](https://github.com/dosbat/hexo-theme-dosbat#手册与收藏夹配置)

主题以 MIT 许可开源，可按 README 安装到自己的 Hexo 博客，修改配置即可使用。欢迎通过 GitHub Issues 反馈问题，或提交 Pull Request 改进。

## 使用的技术

| 技术 | 在本站中的用途 |
| --- | --- |
| [Hexo](https://hexo.io/) | 将 Markdown 文章与主题模板生成静态网页 |
| [Node.js](https://nodejs.org/) | 本地与自动化构建环境 |
| [EJS](https://ejs.co/) | 页面布局、导航、目录与局部模板 |
| HTML、CSS | 语义结构、响应式排版与主题配色 |
| JavaScript | 键盘搜索面板、目录滚动高亮、代码复制和标签筛选 |
| [Pagefind](https://pagefind.app/) | 在构建后为文章和手册生成索引，由浏览器按需加载 |
| Markdown、YAML | 文章、手册、站点配置与收藏数据 |
| [GitHub Actions](https://github.com/dosbat/hexo-theme-dosbat/actions) | 自动检查、构建与部署 |
| [GitHub Pages](https://pages.github.com/) | 静态网站托管与 HTTPS 访问 |
| [Vercel](https://vercel.com/) | 为本站工具栏目提供服务状态、项目榜单等实时接口 |

## 建站历程

本站早期用 Hexo 整理文章，后来为工程笔记自研了 Dosbat 主题，并陆续加入文档、Linux 命令、技术速查、Docker 和 Kubernetes 手册。现在通过手册目录统一查阅长期维护的资料，通过文章和年月归档回看具体实践。

## 内容与资料

[文章](/articles/) 保留问题处理过程；[手册](/manuals/) 提供命令、技术速查和操作指南；[收藏](/favorites/) 收集常用文档与工具，可按名称、用途、域名和标签组合搜索，也可分享当前结果链接。可以通过 [标签](/tags/) 和 [归档](/archives/) 查找相关记录。

「浏览本站」卡片可直达常用栏目，桌面端位于正文旁，手机端位于正文下方。

手册中的部分资料来自 [linux-command](https://github.com/jaywcjlove/linux-command) 与 [Quick Reference](https://github.com/jaywcjlove/reference)，相应许可随项目保留。站内维护的章节可从页底打开对应源码。主题代码的 MIT 许可不自动改变文章、图片和第三方内容原有的许可。

## 工具与运维工具箱

桌面端悬停「分类」或「工具」即可展开，手机端使用点击。「工具」菜单按使用频率排列，[工具总览](/tools/all/) 可按每日必看、运维与网络、AI 与模型、选型与比价查找。[镜像测速](/tools/net/) 按国内镜像、海外与官方源、第三方代理分组展示响应状态与耗时，并附接入说明。[命令行工具与开源软件平替](/favorites/software/) 可从「收藏」打开。

主题自带可选的运维工具箱，包含 [Cron 解析](/tools/calc/?view=cron)、[RAID 计算](/tools/calc/?view=raid)、[IPv4 子网计算与划分](/tools/calc/?view=cidr) 和 [端口速查](/tools/calc/?view=ports)。Cron 支持常用模板、北京时间和 UTC，也可以查看未来 5 或 10 次执行。端口表支持端口范围、服务名和 TCP／UDP 筛选，并附公网暴露与加固建议。这些计算和查询在浏览器中完成。Hexo 站点可在 `_config.dosbat.yml` 中将 `toolbox.enable` 设为 `true` 来启用，无需配置 Vercel 或 API 密钥。[主题 README 启用说明](https://github.com/dosbat/hexo-theme-dosbat/blob/master/README.md#运维工具箱)

本站的 [系统版本与生命周期](/tools/lifecycle/) 提供 Linux、Windows、Windows Server 和 macOS 的版本日期、支持期限及官方下载入口。[域名注册与续费](/tools/deals/?view=domains) 分列普通首注、续费、促销条件和最低购买年限，并支持人民币和美元换算。

[今日简报](/tools/) 汇总市场行情、平台状态、GitHub 与 Gitee 项目榜、工程动态和运维公告，由 GitHub Actions 生成静态快照。行情区以币种图标、国旗和市场徽标辅助识别。Gitee 卡片显示快照日期和官方榜单入口。[工具总览](/tools/all/) 支持用 ip、cron、btc 等缩写查找工具。

[Skill 热门榜](/tools/ai/?view=skills) 收录 ClawHub 的总榜、热门榜及趋势榜，展示中文简介及项目标识。[版本与生命周期](/tools/lifecycle/?view=ops) 汇总 CISA KEV，也可在 [EOL 倒计时](/tools/lifecycle/?view=eol) 查询 Redis、MongoDB、PostgreSQL 等常用软件的常规维护与延长支持期限。台账支持按名称或版本搜索，以及按分类和状态筛选；点击版本详情可查看日期和厂商资料。Windows Server 分列主流支持、延长支持及扩展安全更新（ESU），并显示下一支持节点。倒计时按北京时间计算，截止日当天仍计入支持期。延长支持的适用范围、资格和费用以厂商政策为准。另设有 [停服与协议预警](/tools/lifecycle/?view=notices) 页签。

## 构建与维护

站点源文件和主题一起保存在 [GitHub 仓库](https://github.com/dosbat/hexo-theme-dosbat)。提交更新后，GitHub Actions 执行检查与 Hexo 构建，再将生成的静态文件发布到 GitHub Pages。工具栏目的低频数据由 GitHub Actions 更新为静态 JSON，实时服务状态等数据由 Vercel 接口提供。

本站访问地址：[dosbat.com](https://dosbat.com/)。安装、配置、写作与部署方法见仓库 README；Logo、页脚和技术栈的修改方法见 [定制指南](https://github.com/dosbat/hexo-theme-dosbat/blob/master/docs/customization.md)。
