# dosbat

**工程师的个人知识库。把经验留下，让知识可查。**

面向开发、网络、运维与电气等领域的 Hexo 主题。参考 Apple Developer 文档与 macOS 系统设置视觉规范：浅色 `#F6F8FA` / `#FFFFFF`、深色 `#000000` / `#1C1C1E`、1px 极细边框、Apple 工程蓝强调色（`#0969DA` / `#2997FF`）、系统无衬线与 `SF Mono` / `JetBrains Mono` 等宽字体栈以及零闪烁明暗切换，围绕搜索、分类、文章阅读、归档、文档与运维工具组织知识。

当前版本 **0.4.0**。正式主题已从单文件原型拆分为 EJS 布局、局部模板、样式、脚本和内容模块。当前提供 **Git 源码安装**，按下方命令安装并修改配置即可使用。主题无需发布到 npm 才能使用或申请 Hexo 官方主题目录收录；`npm install` 用于安装构建依赖。

## 0.4.0 更新

- 新品牌标识：蓝青流线图形与双行字标，配套 SVG favicon。
- 48px macOS 风格毛玻璃吸顶导航，精简 6 项核心一级入口（网络、运维、弱电、文档、工具、导航），适配 `1280×800` 及窄屏无重叠；「工具」展开全宽 4 列毛玻璃 Mega Menu（24 项常用工具直达），支持 `Alt + T` 快捷键唤起实时搜索过滤。
- 搜索输入为空时不显示结果；输入后显示正文命中片段与关键词高亮，保留缓存、失败重试与键盘操作。
- 紧凑标签云默认展示最多 10 个主要标签，More 进入全部标签页面；文章标题下展示标签。
- 代码块使用统一深色底，工具栏提供语言名与复制按钮。启用文章导读时，换行和全屏使用图标按钮，悬停可查看名称。
- 归档提供年份索引与可折叠列表，长年份按月分段。
- 收藏夹支持分组、筛选、站点图标与轻微悬停反馈；相关文章只展示标题。
- 手册提供 Linux 命令、技术速查与 20 套深度章节手册（网络设备：华为/华三/锐捷/思科；运维交付：Docker/Kubernetes/Nginx/Ansible/Jenkins/Kafka；数据库：MySQL/PostgreSQL/Oracle/SQL Server/Redis/MongoDB；编程语言：Shell/Python/Go/Rust），共 22 个资料库，内置 575 个 Linux 命令、210 份技术速查、60+ 张本地 SVG 架构图及经 WebP 本地压缩的官方架构图（含 Docker Apache-2.0 与 Kubernetes CC BY 4.0 合规署名）。

## 安装与创建站点

需要 Git、Node.js 18+、Hexo 7+。下面命令在终端中执行，不要复制代码框的三个反引号。Windows 可以使用 PowerShell；若系统阻止 npm.ps1，可将 `npm` 换成 `npm.cmd`，将 `npx` 换成 `npx.cmd`。

### 从零创建 Hexo 博客

已有 Hexo 站点可以跳过这一段，直接进入站点根目录安装主题。

```bash
node --version
npm --version
git --version
npm install -g hexo-cli
hexo init my-blog
cd my-blog
npm install
```

后续 `hexo` 命令均在这个站点根目录执行。主题仓库有独立的示例构建命令，见后面的“主题开发与示例站”。

### 安装主题

```bash
git clone https://github.com/dosbat/hexo-theme-dosbat.git themes/dosbat
npm install hexo-renderer-ejs hexo-renderer-marked hexo-generator-index hexo-generator-archive hexo-generator-category hexo-generator-tag hexo-server
```

编辑站点 `_config.yml`，按实际站点地址填写：

```yaml
title: 我的工程知识库
author: 你的名字
language: zh-CN
theme: dosbat
url: https://USERNAME.github.io
root: /
```

已有博客应保留原来的 `url`、`root`、`permalink`。新建 `USERNAME.github.io` 站点时，把 USERNAME 换成自己的 GitHub 用户名。

复制主题默认配置到站点根目录。PowerShell：

```powershell
Copy-Item themes/dosbat/_config.yml _config.dosbat.yml
```

macOS / Linux：

```bash
cp themes/dosbat/_config.yml _config.dosbat.yml
```

以后在 `_config.dosbat.yml` 中修改品牌、首页、领域、终端和搜索选项。已有配置文件时直接编辑，不重复复制。

## 本地预览与构建

在站点根目录执行：

```bash
hexo clean
hexo generate
hexo server
```

访问 `http://localhost:4000/`，按 Ctrl+C 停止预览。静态文件生成到站点的 `public/`，可交给静态托管平台或 Web 服务器。

| 目的 | 命令 |
| --- | --- |
| 新建文章 | `hexo new post "文章标题"` |
| 新建草稿 | `hexo new draft "草稿标题"` |
| 预览草稿 | `hexo server --draft` |
| 发布草稿 | `hexo publish "草稿标题"` |
| 新建关于页 | `hexo new page about` |
| 清理生成缓存 | `hexo clean` |
| 构建静态站点 | `hexo generate` 或 `hexo g` |
| 启动本地预览 | `hexo server` 或 `hexo s` |
| 指定预览端口 | `hexo server --port 4001` |
| 持续生成文件 | `hexo generate --watch` |
| 构建并部署 | `hexo generate --deploy` 或 `hexo g -d` |

修改文章后通常可以在本地预览中看到更新；修改主题 `scripts/` 后需要重启 Hexo。修改主题或重要配置后，重新执行 `hexo clean` 和 `hexo generate`。

也可以在站点根目录添加 npm 快捷命令：

```bash
npm pkg set "scripts.build=hexo generate" "scripts.clean=hexo clean" "scripts.server=hexo server" "scripts.deploy=hexo generate --deploy"
npm run build
npm run server
```

## 首页与终端

```yaml
brand: dosbat
hero_title: 工程经验，随时可查。
intro: 把排障过程、配置与现场经验整理下来。给下一次遇到问题的自己，也给正在寻找答案的人。
recent_posts: 9
featured_docs: 5
tag_cloud_limit: 30
since: '2022-01-01'
motd_notice: ''
domains:
  - { name: 开发, icon: code, description: 代码、工具与工程实践 }
  - { name: 网络, icon: network, description: 协议、链路与问题定位 }
  - { name: 运维, icon: server, description: 系统、交付与稳定性 }
  - { name: 电气, icon: bolt, description: 设备、回路与现场记录 }
motd:
  enable: true
  host: ''
  welcome: Welcome to
  command: CAT DOSBAT.STATUS
  latest: true
  author: true
  category: true
  fields: [posts, tags, uptime, latest]
  login: true
  tail: true
```

「领域探索」卡片按配置顺序显示，使用与文章分类对应的图标。首页默认展示五张带 Logo 的常用手册卡片，小屏会自动换行。`featured_docs: 0` 关闭首页常用手册区，`tag_cloud_limit: 0` 关闭标签云。页脚提供栏目、订阅、源码和反馈入口。

最近更新按 `updated` 倒序，同时间按 `date` 倒序；文章与归档按发布时间排列。`brand` 是个人品牌名称，不强行赋予英文缩写。站点标题、作者、描述和 URL 在站点主配置中维护。

终端文章、分类、文章数、标签数与月份柱形来自真实内容；`since` 留空从最早文章起算。`host` 留空使用站点 URL。站点状态公告默认留空。Last login 是浏览器时间，from 是当前主机，不查询访客公网 IP。关闭 `login`、`tail` 或删减 `fields` 可以精简终端。终端默认展示最近更新的三篇文章及文章、手册、标签数量。可用 `hero_examples: [["查看端口", "manuals/linux/ss/"]]` 自定义搜索框下的直达链接。每次加载首页时随机抽取最多四项，关闭 JavaScript 时显示前四项，未设置时展示热门标签。启用 JavaScript 后，可切换到常用命令和站点状态，常用命令链接到主题自带的 Linux 手册，并提供纯前端迷你命令行（`help`、`status`、`ls`、`tags`、`about`、`search <关键词>`、`clear`），无需任何后端服务。

完整选项见 [配置说明](docs/configuration.md)。

## 文章、专题与文档

文章放在站点 `source/_posts/`：

```yaml
---
title: 定位 TCP 重传：从现象到验证
date: 2026-11-28 09:00:00
updated: 2026-12-02 09:00:00
categories: 网络
tags: [TCP, 抓包, 排障]
description: 从环境与证据出发，建立可以复用的排查路径。
series: 网络排障
series_order: 0
related: [dns-check, service-check]
---
```

专题按 `series_order` 升序排列，0 有效，未设置排后；文章展示专题清单和专题上下篇。已有 `layout: series`、`series: 网络排障` 的普通页面会保留其路径。没有显式页面时自动生成稳定哈希路径；需要固定友好地址时创建 `source/series/network/index.md` 并设置这两个字段。

`related` 可引用文章 slug、生成路径或文档 ID，按作者填写顺序优先展示，再补充共同标签内容。文章和文档可以互相关联。

常驻文档放在站点 `source/docs/`：

```yaml
---
title: 服务上线验收清单
doc: true
doc_id: service-check
doc_group: 运维
doc_order: 0
description: 上线前需要确认的配置与检查清单。
---
```

子文档填写 `doc_parent: linux-baseline`。文档索引和阅读侧栏显示层级目录；重复 ID、缺失父级和循环引用会在构建时明确报错。目录支持全站 `toc` 配置和单页 `toc: false`。

主题自动生成 `/articles/`、`/docs/`、`/categories/`、`/tags/`、`/series/` 与专题明细；已有同路径普通页面会被保留。分类、标签和年月归档明细由标准 Hexo 生成器输出。已有自定义集合页可使用 `layout: collection` 和 `dosbat_kind: docs` 等字段；兼容旧 `type: docs/categories/tags`。

## 写作模板

内置排障、操作手册与复盘模板，包含环境、证据、步骤、验证、回退和改进项。在主题目录执行：

```bash
node tools/new-content.cjs --site /path/to/hexo-site --type troubleshooting --title "TCP 重传排查" --slug tcp-retransmission
node tools/new-content.cjs --site /path/to/hexo-site --type runbook --title "Linux 上线检查" --slug linux-checklist
node tools/new-content.cjs --site /path/to/hexo-site --type postmortem --title "一次 DNS 故障复盘" --slug dns-review
```

将路径换成真实站点目录，Windows 路径有空格时加引号。排障与复盘写入 `source/_posts/`，手册写入 `source/docs/`，已有文件不会被覆盖。也可以复制 `scaffolds/` 中的模板自行写作。

## 在线工具总览

作者站点在 `source/tools/index.md` 使用 `layout: tool-overview` 和 `radar_section: overview`，今日简报使用 `tools/brief/`。其他站点按需启用，依赖主题内置的工具目录和已有 radar 页面，无需额外服务。总览、搜索和工具数量共用 `lib/tool-catalog.js`。按 Alt K 聚焦工具搜索。星标和最近打开的六个工具只在当前浏览器保存标识，不记录输入值。示例见 [工具箱](https://dosbat.com/tools/)。

## 文章阅读导读

在站点的 `_config.dosbat.yml` 中设置 `article_guide: true`，即可为全部博客文章启用导读、章节跳转、代码换行与全屏、打印和本机收藏。主题默认关闭，单篇可用 Front Matter 的 `quick_summary` 单独开启。导读依次读取该字段、`source/_data/article_guides.json` 中按文章标题保存的记录和原有摘要。记录用 `cause` 写要点，可选 `environment` 与 `risk`。跳转从实际章节生成。设置 `article_feedback` 为 GitHub Issues 新建地址可启用反馈。无需新增依赖，浏览器使用 localStorage 保存收藏与阅读位置。示例见 [Docker 排障文章](/77bz9l91/)。

## grep 搜索

标题、摘要、分类、标签和正文在构建时生成 `/search.json`。搜索按需加载，支持超时、HTTP/JSON 失败提示、重试、内存缓存及当前标签页的会话缓存。缓存按内容版本和有效期失效，存储不可用时回落网络/内存。配置见 [搜索与缓存](docs/configuration.md#搜索与缓存)。

搜索忽略大小写，空格分隔的词需要同时命中；grep 是视觉表达，不执行系统命令或正则。默认最多显示 50 条，可配置。`search: false` 可从索引排除单篇内容，`search.enable: false` 全站关闭搜索。

`Ctrl/⌘ + K` 或 `/` 打开搜索，`↑ ↓` 选择结果，`Enter` 打开，`Esc` 关闭并返回打开前的焦点。中文输入法组合输入时不拦截快捷键。

## 文章配套工具

默认按文章标题、标签和简介中的明确任务匹配工具目录，无需额外插件。每篇最多两款，仅显示已生成的工具。导读提供高匹配工具的直接入口，侧栏和文末列出相关资源。推荐区不参与 Pagefind 正文索引。

可在文章 Front Matter 或 `source/_data/article_guides.json` 的对应条目中设置 `related_tools: ["calc:cidr", "calc:transfer"]`。文章配置优先，空数组关闭该文推荐。工具 ID 见 `lib/tool-catalog.js`。

## 最近浏览与使用

默认启用，点击顶栏「最近」或手机上的时钟图标。依赖 JavaScript、原生 dialog 和 localStorage，无需账号或数据库。按访问时间保留最近 100 个不同入口。文章和手册正文保存相对阅读位置，工具只记录目录中预设的名称、标识、入口和访问时间，不采集表单内容。删除单条或确认清空会同步清理对应的工具箱最近记录和关联阅读位置，不影响收藏。

## 顶部导航

桌面和手机共用主题的 `nav` 配置，无需额外依赖。默认在首页后显示「技术文章」，包含[全部文章](/articles/)与分类。配置中保留 `path: archives/` 时，文章归档显示在该菜单底部。网址导航沿用 `favorites/`，在线工具随工具配置启用。

## 阅读与组件

文章顶部默认将标题、摘要、分类、标签和阅读时间集中在一张横幅卡片中。背景复用主题的线框图标，根据 `domains` 中与文章分类同名的条目选取 `icon`，其余使用通用图案。适配深浅主题，无需外部图片。

**文章内容时效提醒（默认开启，阈值 730 天 / 2 年）**：当文章的发布日期（或 front matter 显式声明的 `updated` 日期）距今超过设定天数时，正文开头会自动展示与「版本提示」同款的琥珀色「时效提醒」横幅，标明发布/更新日期、已过去时长并提供 `/articles/` 入口；无需外部依赖，禁用 JavaScript 时按构建时间静态输出，启用 JavaScript 后按访客当前时间动态计算并自动显现到期文章。可在站点 `_config.dosbat.yml` 中调整或关闭，也支持单篇文章 front matter 设置 `outdated_notice: false`（关闭）或正整数天数（如 `outdated_notice: 365`）单独覆盖：

```yaml
outdated_notice:
  enable: true
  days: 730
```

全部文章、分类、标签文章列表、归档、收藏、手册和工具栏目共用紧凑的顶部卡片。分类页从 `domains` 读取同名领域的图标和简介。普通页面也可在 front matter 设置 `heading_icon`，例如使用 `info` 为「关于」页启用卡片。

页面可在 front matter 中填写 `related_links`，为「浏览本站」卡片指定 `title`、站内 `path`、`icon` 和 `description`。桌面端显示在正文旁，手机端显示在正文下方。

主题自动生成根目录 `404.html`，提供首页、归档、标签、手册与搜索入口。GitHub Pages 会使用该文件显示未找到的路径；页面包含 `noindex`，不加入站点地图。关闭 JavaScript 时，普通导航链接仍可使用。其他托管服务需自行将错误页配置为 `/404.html`。本地可直接访问 `/404.html` 预览；普通静态服务器未必会自动将不存在的路径映射到它。自定义布局在 `layout/404.ejs`，样式以 `.not-found` 开头；站点自行提供 `404.html` 时，主题不会重复生成。

正文、元信息、分类、标签、专题、文档树和导航由 Hexo 输出，禁用 JavaScript 仍可阅读和跳转。文章和站内 Markdown 手册共用 Hexo 的代码渲染流程，带语言标记的代码块在构建时生成语法高亮；正文与手册内图片在构建期自动注入 `loading="lazy" decoding="async"` 懒加载属性（`scripts/prose-images.js`），启用 JavaScript 后点击架构图或截图可唤起原生 `<dialog>` 放大灯箱（支持 `Esc` 与点击背景关闭，零外部依赖）。脚本同时增强目录高亮、代码复制、深浅色切换、移动导航和浮层，主字体在 `<head>` 中预加载。长代码与宽表格在内容区域内横向滚动。

界面遵循 Apple Developer 文档与 macOS 系统设置视觉规范（浅色 `#F6F8FA` / 纯白卡片 / `#0969DA` 工程蓝，深色 `#000000` / `#1C1C1E` / `#2997FF`），全站使用浅网格，文章正文使用纯色背景、16 至 16.5px 正文与 1.8 倍行距：正文 `pre/code` 代码块采用 Xcode 风格极简语言顶栏与对勾反馈复制按钮，技术参数表采用无竖线、仅保留水平浅灰分隔线（Hairline）的 Apple 规格表样式；书签导航页（`/favorites/`）配备左侧 macOS 粘性分类边栏、顶部圆角实时搜索框（匹配名称与域名）与统一高度的 28px 圆角图标卡片；右下角保留紧凑型半透明毛玻璃胶囊快捷栏，支持目录浮窗、全站搜索、主题切换与顶/底跳转。无注册、认证和账号系统。

顶部吸顶导航提供「首页、技术文章、技术手册、在线工具、网址导航、关于」六个入口。悬停或点击「在线工具」（或按 `Alt + T`）展开全宽 4 列 28 项毛玻璃 Mega Menu（含独立「财税与财务」分栏）并支持实时关键词过滤。设置 `heading_icon: info` 的「关于」页自动展示站点头卡、四项动态统计 KPI 卡片与底部免责声明条。键盘或触摸设备可用各自的展开按钮操作。

启用 JavaScript 后，主题默认按访客设备的本地时间自动切换，06:00 起使用浅色，20:00 起使用深色，无需额外配置。浅色时显示月亮，点击切到深色；深色时显示太阳，点击切到浅色。同一标签页内切换章节或刷新时会保留手动选择，直到下一个自动切换时间。

支持 View Transitions 且未开启减少动态效果时，点击主题按钮使用短暂的全页淡入淡出。

## 部署到 GitHub Pages

下面采用 Hexo 的 Git 部署插件。它将构建结果发布到站点仓库的 `gh-pages` 分支。主题源码仍放在 `hexo-theme-dosbat`；博客使用自己的站点仓库，例如 `USERNAME.github.io`。

### 1. 准备站点仓库与部署插件

在 GitHub 创建 `USERNAME.github.io` 仓库，并在本地站点根目录安装插件：

```bash
npm install hexo-deployer-git --save
```

编辑站点 `_config.yml` 的 `deploy` 段，合并已有配置，避免出现两个 `deploy` 键：

```yaml
url: https://USERNAME.github.io
root: /
deploy:
  type: git
  repo: https://github.com/USERNAME/USERNAME.github.io.git
  branch: gh-pages
```

将两处 USERNAME 换成自己的用户名。Git 身份认证通过系统 Git 凭据管理器或已经配置好的 SSH 密钥完成；不要把访问令牌写入仓库文件。

### 2. 构建并首次部署

```bash
hexo clean
hexo generate
hexo deploy
```

以后每次更新可以执行：

```bash
hexo clean
hexo generate --deploy
```

### 3. 开启 Pages

首次推送成功后，打开**站点仓库**的 Settings → Pages：Source 选择 **Deploy from a branch**，Branch 选择 **gh-pages**，目录选择 **/ (root)**。等待 GitHub 发布完成，访问 `https://USERNAME.github.io/`。发布状态与最终地址以 Pages 页面显示为准。

### 项目子目录与自定义域名

如果博客部署在名为 `blog` 的项目仓库，配置改为：

```yaml
url: https://USERNAME.github.io/blog
root: /blog/
deploy:
  type: git
  repo: https://github.com/USERNAME/blog.git
  branch: gh-pages
```

使用自己的域名时，按 GitHub Pages 要求配置 DNS 和 Custom domain，将 `url` 改为完整域名，`root` 按部署路径设置；并在站点 `source/CNAME` 中填写域名，例如 `notes.example.com`。文件不带协议或路径。

也可以使用 GitHub Actions 构建部署；完整流程参考 [Hexo 官方 GitHub Pages 指南](https://hexo.io/docs/github-pages)。Git 插件参数见 [Hexo 官方部署说明](https://hexo.io/docs/one-command-deployment)。

## 部署到自己的服务器

在本地站点根目录构建：

```bash
hexo clean
hexo generate
```

将 `public/` 内的全部文件上传到 Nginx、Apache 或静态托管平台的站点目录。例如服务器已准备好 `/var/www/blog/` 和相应写入权限时：

```bash
scp -r public/. user@server:/var/www/blog/
```

将 `user@server` 和目录换成实际值，并将 Web 服务器的站点根目录指向该目录。上传 `public/` 内部内容后，首页应位于站点目录的 `index.html`。上述 scp 命令不会清除服务器上的旧文件；删除文章后应通过自己的发布流程同步清理失效文件。

## 更新主题与常见问题

在站点根目录更新已通过 Git 安装的主题：

```bash
git -C themes/dosbat pull --ff-only
hexo clean
hexo generate
hexo server
```

- **主题没有生效**：确认站点 `_config.yml` 中是 `theme: dosbat`，目录为 `themes/dosbat`。
- **提示缺少 EJS 或 Markdown 渲染器**：在站点根目录补装安装章节中的依赖。
- **搜索加载失败**：使用 `hexo server` 或已部署的 HTTP/HTTPS 地址访问，确认 `/search.json` 或子目录下的对应文件能访问；不要双击 `public/index.html` 以 file 协议预览。
- **子目录样式或链接丢失**：确认站点 `url` 和 `root` 包含实际部署路径，再清理并重新构建。
- **Pages 404**：确认部署到了正确仓库、`gh-pages` 分支存在、Pages 来源选择正确，以及构建已完成。
- **部署显示连接重置或认证失败**：先解决到 GitHub 的网络连接或 Git 身份认证，再执行部署命令；这属于 Git 推送阶段的问题。

## 作者博客与域名部署

本仓库只公开可独立安装的主题代码，不保存 dosbat.com 的文章、收藏夹或站点配置。作者博客源码位于私有仓库 `dosbat/dosbat-blog`；GitHub Actions 构建时使用仓库 Secret `BLOG_REPO_TOKEN` 将它临时检出到 `site/`。安装主题到其他 Hexo 站点时，不会导入作者文章。

在仓库根目录执行：

```bash
npm ci
# 先将有权限访问的 dosbat/dosbat-blog 检出到 site/
npm run site:build
npm run site:serve
```

真实博客生成到 `.site-build/public/`，本地预览地址默认为 `http://localhost:4000/`；需要更换端口时可执行 `node tools/build-site.cjs --serve --port 4001`。`site:build` 会重新创建生成目录，但不会复制或提交私有文章到本仓库。只开发公开主题时使用 `npm run demo:build`、`npm run demo:serve` 和 `npm test`，不需要访问私有仓库。

仓库的 `.github/workflows/pages.yml` 在推送 `master` 后运行测试、构建真实博客并发布到 GitHub Pages。工作流中的 `BLOG_REPO_TOKEN` 必须是仅限 `dosbat/dosbat-blog`、`Contents: Read-only` 的细粒度令牌。工作流也在每小时第 12、42 分钟运行，因此私有内容更新最迟约 30 分钟会进入下一次部署；需要立即发布时可手动运行 **Deploy blog to GitHub Pages**。

1. 仓库 Settings → Pages → Source 选择 **GitHub Actions**。
2. Custom domain 填写 `dosbat.com` 并保存。
3. DNS 为根域添加四条 A 记录，主机记录均为 `@`：`185.199.108.153`、`185.199.109.153`、`185.199.110.153`、`185.199.111.153`。切换根域会让 `dosbat.com` 展示本站，应替换 `@` 下冲突的旧网站解析，保留邮件等其他用途记录。
4. 等待 Actions 部署完成、DNS 检查通过与证书签发完成，再启用 Enforce HTTPS。

本站配置位于私有仓库的 `_config.yml`：`url: https://dosbat.com`、`root: /`。`source/CNAME` 同步保存域名。修改域名时同时更新以上配置和 GitHub Pages 设置；Actions 部署以 Pages 设置中的域名为准。

以后文章和站点内容只提交到私有 `dosbat-blog`，主题代码只提交到本仓库。主题推送会立即触发部署，私有内容由定时任务或手动运行工作流发布。在 Actions 中查看 **Deploy blog to GitHub Pages** 的 build / deploy 结果。

## 生产站点地图

作者站点已安装 `hexo-generator-sitemap`，每次 `npm run site:build` 自动生成 `sitemap.xml`。GitHub Actions 使用锁定的依赖安装并同步部署，无需手动上传 XML。

- 站点地图：`https://dosbat.com/sitemap.xml`
- 搜索引擎发现入口：`https://dosbat.com/robots.txt`
- 配置位置：私有仓库 `_config.yml` 的 `sitemap` 字段，包含文章、源文件页面、标签和分类；插件默认不收录主题生成器产生的手册详情路由。
- 排除某篇文章：在 front matter 设置 `sitemap: false`。

安装主题到其他 Hexo 博客时，需要在该博客根目录单独安装插件，而不是安装到主题目录：

```bash
npm install hexo-generator-sitemap --save
hexo clean
hexo generate
```

配置该博客的站点 `url` 和 `sitemap` 字段，并将 `robots.txt` 中的域名替换为自己的地址。上线后可将站点地图地址提交到自己的搜索引擎站长平台；生成站点地图不代表搜索引擎立即收录。

生产站点使用 `pretty_urls.trailing_index: false`，规范链接和站点地图均采用目录地址。分享卡片优先使用文章的 `cover`，站点默认图片由私有仓库 `_config.dosbat.yml` 中的 `social_image` 指定。

### RSS 订阅源与 `llms.txt`（默认开启，零外部依赖）

主题内置 `scripts/feeds.js` 生成器，无需额外安装插件即可在构建时自动输出：

- **Atom 1.0 订阅源（`/atom.xml`）**：默认收录最新 40 篇文章，并在 `<head>` 自动注入 `<link rel="alternate" type="application/atom+xml">` 供 RSS 阅读器发现。
- **LLM 索引文件（`/llms.txt`）**：按 `llmstxt.org` 规范生成全站核心入口、在线工具与按分类整理的技术文章清单，便于 AI 搜索引擎与助手检索。

可在 `_config.dosbat.yml` 中调整条数或关闭（若站点自行提供同名文件，主题不会覆盖）：

```yaml
feed:
  enable: true
  limit: 40
llms:
  enable: true
```

此外，作者站构建脚本 `tools/build-site.cjs` 集成了 `esbuild` 自动对构建产物 `css/` 与 `js/` 进行无损压缩；纯本地工具页（计算器、探测、编码、电工、财税、实用 API）改用轻量 `radar-local.js`（压缩后 ~1.5 KB）替代完整雷达脚本，并按模块拆分为 `radar-wb-core.js` 与 `radar-probe/dev/util/electric/finance.js` 按需加载。

## 运维工具箱

在 Hexo 站点根目录的 `_config.dosbat.yml` 中启用工具箱：

```yaml
toolbox:
  enable: true
```

重新生成站点后，桌面和手机导航会添加「工具」入口。访问 `/tools/` 可使用 Cron 解析、RAID 计算、IPv4 子网计算与常用网络排障命令、Chmod 权限换算、传输耗时估算，以及端口速查。计算均在浏览器中完成，端口数据随主题以静态 JSON 提供，无需配置 Vercel 或 API 密钥。工具箱默认关闭。站点已有 `source/tools/index.md` 时，主题会保留该页面。

可通过 `/tools/?view=cron`、`/tools/?view=raid`、`/tools/?view=cidr`、`/tools/?view=chmod`、`/tools/?view=transfer` 和 `/tools/?view=ports` 直接打开对应工具。

- **Cron 解析**提供常用模板和五字段速查，支持北京时间、UTC，以及未来 5 或 10 次执行预览。
- **RAID 计算**输出可用容量、原始总容量、空间利用率、容错盘数与理论读写倍率。
- **CIDR 子网计算**支持子网划分、掩码换算、按主机数反算、IPv4 进制转换，以及常用网络排障命令（`nc`、`curl` 耗时、`mtr`、`dig +trace`）一键复制。
- **Chmod 权限换算**支持八进制值与所有者／用户组／其他人权限复选框双向联动，输出文件／目录符号表示、安全建议与 `chmod` 命令一键复制。
- **传输耗时估算**根据数据大小与链路带宽估算理论峰值速率及按 85% 吞吐折算的实际耗时，提供常见速率预设。
- **端口速查**支持端口号、范围和服务名搜索，并按 TCP／UDP 或公网暴露建议筛选。结果附有协议、加固建议与 `ss -tulnp | grep :<端口>` 排查命令一键复制。
- **财税与财务工作台**（纯前端零外部依赖，默认关闭，在站点新建 `source/tools/finance/index.md` 并设置 `layout: radar` 与 `radar_section: finance` 即可启用）：聚合 **税金税率计算器**（`/tools/finance/`，含税/不含税双向价税分离、1%/3%/6%/9%/13% 快捷税率、附加税与六税两费减半及发票大写联动）、**个人劳务报酬所得税**（`/tools/finance/?view=labor`，税前算税后与税后反推税前双向核算）、**人民币大写转换器**（`/tools/finance/?view=rmb`，符合《支付结算办法》票据规范）、**工资个税与五险一金**（`?view=salary`，12 月累计预扣）、**年终奖个税与盲区避坑**（`?view=bonus`）、**房贷月供对比**（`?view=loan`）与 **复利定投收益测算**（`?view=compound`）。

```yaml
# 独立启用财税与财务工作台示例：source/tools/finance/index.md
---
title: 财税与财务
layout: radar
radar_section: finance
---
```

作者站的工具菜单按「运维速查」与「资讯与选型」分组。命令行工具与开源软件平替归入收藏。镜像连通性依赖单独部署的 API，用于查看预设公共镜像源的 HTTP 连通性和响应耗时。主题用户启用 `toolbox.enable` 后可使用本节全部本地运维计算器与端口速查。 [本站工具页](https://dosbat.com/tools/calc/) · [本站数据与部署说明](docs/radar.md)

本站「今日简报」与工具工作台采用紧凑型 macOS Bento 桌面小组件网格（卡片圆角 16px、内边距 16px、间距 12px）：首行并排展示**今日黄历**（纯浏览器本地计算公历/农历干支、二十四节气、建除十二神宜忌、冲煞吉神方位与年度进度条，零外部依赖）、**实时天气**（调用免费免登录的 Open-Meteo 接口，支持自动定位或手动切换 14 座常见城市）、**所属地与出口网络**（调用免费免登录的 IP.SB / ipwho.is 自动识别归属地、国旗、公网 IP 一键复制、运营商 ASN 与实时时钟）；第二行全宽展示**历史上的今日**三列卡片（并排呈现「历史大事件」「重要人物出生」「重要人物逝世」，支持类别筛选与前/后一天切换，内置近 15 天免登录静态快照并由 `tools/radar/onthisday.cjs` 每日自动刷新，窗口外自动回退维基百科 OnThisDay 公共接口）；下方依次排布**核心基建状态**、**汇率金价及加密行情**（国际黄金、USD/CNY 与 BTC/ETH/SOL 2-over-3 子网格）、**运维安全与 CVE 快讯**、每日 60 秒以及 GitHub/Gitee/HN/V2EX/Hugging Face 科技热榜。所有价格、延迟、状态码与 IP 数据均开启 `font-variant-numeric: tabular-nums` 等宽数字对齐，状态标签采用 Apple 风格微透明绿/黄/红语义胶囊；全部查询类工具（IP/Whois、DNS/HTTP、编码转换、格式化、加解密等）统一使用 10px 圆角浅灰内嵌输入/输出框，输出区右上角自动挂载悬浮毛玻璃「一键复制」按钮（点击切换对勾图标并附微震反馈）。CISA KEV、常用软件 EOL 及停服预警归入「版本与生命周期」。数据源、图标和发版巡检见 [部署说明](docs/radar.md)。主题默认配置无需开通外部服务。

## 手册与收藏夹配置

文档和手册详情页使用三栏布局。左侧目录可以折叠并切换条目，右侧小节目录随滚动高亮。手机端可展开目录查看条目。

作者站点的 `npm run site:build` 在 Hexo 生成 HTML 后为文章、Linux 手册和技术文档生成 Pagefind 索引。搜索面板通过 `/` 或 `Ctrl K` 打开，支持输入完整报错，按标题相关性排序并高亮关键词。构建时自动从已有工具页面生成 `search-tools.json`，搜索「子网」「掩码」或 `CIDR` 可直达子网计算器。打开结果后在当前标签页的 sessionStorage 中保留最近 5 条短查询，可清除。启用 Pagefind 后可按「全部」「工具」「命令」「手册」「文章」筛选，使用上下方向键选择结果、回车打开。其他站点使用主题时，可保留内置 JSON 搜索，也可在生成后运行 `npx pagefind --site public`，并在主题配置中设置 `search.pagefind: true`。

Docker 手册位于 `/manuals/docker/`，包括 14 篇基于 Docker 官方资料整理的中文章节，保留实用命令、配置示例与官方原文链接。范围包含引擎、安装、运行、镜像、网络、数据卷、Dockerfile、多阶段构建、Compose、资源限制、日志、containerd 和安全。各章节按本站阅读需求编写。

中文 Markdown 在 `handbooks/docker/`，阅读数据在 `handbooks/docker-official.json`，由 `scripts/chapter-manuals.js` 生成。中文正文覆盖官方资料的主要内容，精简了较长的参数说明和平台差异，完整细节可从各章来源链接查阅。原项目 Apache-2.0 许可和说明位于 `source/manual-assets/docker-docs-LICENSE.txt` 与 `docker-docs-NOTICE.txt`，页面附有来源链接。

Kubernetes手册位于 `/manuals/kubernetes/`，共 14 章。从本地集群练习与 kubectl 入门，逐步覆盖工作负载、网络、配置、RBAC、存储、探针、弹性伸缩、Kustomize、节点维护和排障。章节顺序在 `handbooks/kubernetes/index.json`，正文从同目录下的 Markdown 直接构建。两个手册共用章节目录和阅读模板，文档中的命令只用于展示。

Python 手册位于 `/manuals/python/`，覆盖语法、测试、HTTP、SQLite、并发，以及配置、时区、断点调试和校验清单。Shell 手册位于 `/manuals/shell/`，覆盖参数、管道、Cron、后台任务、POSIX 兼容，以及运行环境诊断、备份恢复和脚本自测。两本手册各 16 章，默认生成，共用章节导航和搜索索引，无需额外配置。正文和章节顺序分别维护在 `handbooks/python/` 和 `handbooks/shell/`。

Go 手册位于 `/manuals/go/`（14 章，含 GMP 调度与优雅停机 SVG 图），覆盖 Go Modules、切片与接口陷阱、Goroutine/Channel/Context 并发、标准库 `net/http`、gRPC/Protobuf、OpenTelemetry/Prometheus 可观测性、`database/sql` 连接池、内存逃逸与 `GOMEMLIMIT` GC 调优及容器化部署排障；Rust 手册位于 `/manuals/rust/`（14 章，含所有权内存模型与 Tokio 异步架构 SVG 图），覆盖所有权与生命周期、Trait 与错误链、智能指针、Tokio 异步并发、宏与 Type-State 设计模式、SQLx 异步数据库、`tracing` 可观测性、musl 静态打包优化及 `unsafe`/FFI 边界。

数据库运维手册同样默认生成，无需额外配置，且配套内置多节点、持久化与缓存防护 SVG 架构图（维护在 `source/manual-assets/diagrams/`，共 15 张）：

- **MySQL 手册**（`/manuals/mysql/`，16 章）：覆盖 InnoDB 与 2PC 日志、B+Tree 索引与 MVCC/死锁、慢查询与 `EXPLAIN` 调优、核心监控指标与告警阈值、GTID 半同步主从复制与 MGR 多节点高可用架构、XtraBackup 热备与 Binlog PITR 恢复、抗雪崩与缓存协同、分区表/分库分表、`sysbench` 压测容量规划与跨机房升级割接。
- **Redis 手册**（`/manuals/redis/`，16 章）：覆盖数据结构编码、RDB COW/AOF 混合持久化与备份、内存淘汰与 BigKey/HotKey 治理、缓存雪崩/穿透/击穿纵深防御、主从复制、Sentinel 哨兵防脑裂与 16384 槽位 Cluster 分片架构、SLOWLOG 延迟诊断、监控告警、Linux 内核调优、ACL 安全、高并发秒杀/热榜实战及跨机房在线迁移。
- **MongoDB 手册**（`/manuals/mongodb/`，16 章）：覆盖 WiredTiger 脏页水位线与监控、ESR 复合索引、聚合管道、Profiler 与 `explain` 慢查询剖析、多节点副本集选举与分片集群架构、Hidden 节点备份与 Oplog PITR 恢复、雪崩防护、生产 Schema 分桶/子集建模、Change Streams 实时同步、Linux 内核容量规划与零停机滚动升级。

顶部导航通过“手册”下拉面板或总览页进入 `/manuals/`。页面提供全站搜索和二十二个资料库入口（Linux 命令、技术速查及 20 套深度章节手册）。相关清单与指南链接到原文章。Linux 命令和技术速查也可通过各自索引页的搜索框查找。

各手册索引页的标题卡片从手册目录复用本地图标，并采用各自的主题色。

配置 `edit_repository` 后，站内维护的章节和工程文档可显示源码编辑入口。Linux 命令和技术速查正文页保留资料来源与许可说明。

本站旧版三份工程文档已下线，`/docs/` 会跳转到手册总览。其他使用主题的站点可继续维护自己的工程文档，存在文档时旧索引会跳转到第一篇。

[本站手册页](https://dosbat.com/manuals/) 用图标、标题和简介展示 Linux、技术速查、Docker 与 Kubernetes 入口。Linux 手册首页按用途展示常用命令，搜索覆盖完整命令库。技术速查按主题折叠并为全部条目自动匹配本地 SVG Logo 或分类图标，筛选命中和分组锚点可展开对应分组。屏外分组使用 `content-visibility` 降低渲染成本，仍保留静态 HTML 和无 JavaScript 阅读能力。构建和搜索结果展示均按规范化 URL 去重；只有真实的别名内容才应设置 `canonical_path`，不要将不同文章 canonical 到 `/articles/` 列表。

`/tags/` 展示文章统计：近 12 个月发布数量、Top 10 标签排名、分类占比和可搜索的完整标签云。数据由真实文章在构建时生成，关闭 JavaScript 仍可阅读统计和访问标签。没有文章的月份跳转到归档总页；分类统计按分类归属计数，一篇文章可能属于多个分类。底部间距由 `source/css/dosbat.css` 中 `.stats-directory` 及其相邻页脚规则控制。

手册入口：`/manuals/`；Linux 手册：`/manuals/linux/`；技术手册：`/manuals/technical/`。内容在本站布局内渲染，可用目录、复制代码和分类筛选；页面不包含来源站的赞助、推广、镜像部署说明或页脚。原项目许可随内容保留于 `source/manual-assets/`。

已有文章标题含“手册、指南、清单、速查”时自动列入手册页；也可在 front matter 中设置 `manual: true` 加入、`manual: false` 排除。

收藏夹读取站点的 `source/_data/bookmarks.yml`，例如：

```yaml
groups:
  - id: official-docs
    name: 官方文档
    items:
      - name: Hexo
        url: https://hexo.io/
        host: hexo.io
        description: Hexo 官方文档
        icon: https://hexo.io/icon/favicon-32x32.png
```

收藏页为**只读站长精选模式**，由站点仓库 `source/_data/bookmarks.yml` 统一维护，不向访客开放任意添加或删除入口。启用 JavaScript 后可用空格分隔多个关键词，搜索名称、用途、域名或可选的 `tags` 标签，并支持每张卡片一键复制链接；搜索词保存在链接的 `?q=` 参数中，可分享或一键清除。未配置收藏时页面展示空状态。品牌副标题通过 `brand_tagline` 配置，设置 `false` 可隐藏；`tag_cloud_limit` 可控制首页默认展示的标签数量（最多 10 个），支持原位展开更多热门标签，全部标签始终可从 More 进入。

## 导航与阅读体验

精选工具的分组与顺序在 `lib/tool-navigation.json` 配置，只引用 `lib/tool-catalog.js` 的工具或模块 ID。标题、地址、关键词与描述来自统一目录，关闭对应模块时不输出菜单入口。完整工具箱继续显示所有可用工具，导航数量在构建时生成。

文章阅读设置会显示字号、代码字号与阅读宽度的当前值。专注阅读和隐藏目录后，桌面正文会居中使用可用空间。阅读设置和主题菜单支持键盘操作，按 Esc 可关闭并返回触发按钮。网址导航搜索使用卡片已有文字与补充关键词，避免在 HTML 中重复输出整段描述。

顶部工具菜单展示精选工具，输入关键词后可通过“搜索全部工具”跳到完整工具箱并保留查询。网址导航对未指定图标的站点使用本地字母标识，减少第三方图标请求；失效图标也会回退到字母。收藏的网址在各分类中优先显示。网址导航的分类使用浏览器 `content-visibility` 延后绘制，旧浏览器仍正常显示全部内容。

文章页右侧的阅读设置可调整字号、行距、阅读宽度、代码字号及目录显示，也可开启专注阅读。长文在当前浏览器记录阅读位置。右侧主题菜单提供浅色、深色和跟随系统三种选项。设置保存在浏览器 localStorage，默认阅读值为 16px、1.8 倍行距和 800px 宽度，无需额外服务。

默认启用。图标、控件与表格尺寸在 `source/css/experience.css` 统一设置。桌面菜单悬停约 160ms 打开，移出约 230ms 关闭。文章标题旁的 # 复制章节链接，18 行起的代码可折叠，图片可点击放大。手册目录支持关键词筛选、展开和收起。访问过的章节用勾标记，手册首页可继续上次阅读。阅读时间按每分钟约 450 字估算。目录记录只保存在当前浏览器的 localStorage。表格超过 10 行时可在框内滚动，手机横滑提示按宽度显示。

[页脚模板](layout/_partial/footer.ejs)将版权放在品牌下方，链接分为内容导航和站点服务两组，手机端分两列显示。可用 `article_feedback` 指定反馈地址，关闭 feed 时隐藏 RSS。离线提示、复制、图片占位和交互依赖浏览器 JavaScript，复制需要安全上下文，无额外插件。详见[品牌与页脚定制](docs/customization.md)。


## 主题开发与示例站


在主题仓库根目录执行：

```bash
npm install
npm run demo:build
npm test
npm run demo:serve
```

`npm test` 包含内容规则、缓存与重试、写作工具、真实 Hexo 构建及路由检查。构建矩阵覆盖 0、1、10、300 篇文章，配置覆盖、旧专题路径、文档父子关系、无脚本输出与 `/kb/` 子目录部署。示例站生成到被 Git 忽略的 `.demo/`，包含文章、文档、专题、关于页和长代码/宽表格样例，启动后访问 `http://localhost:4000/`。

[验收记录](docs/verification.md) 区分自动检查、实际浏览器检查和未覆盖范围。通过这些检查不代表已完成所有浏览器兼容性或完整无障碍认证。

```text
layout/          页面布局和 _partial 局部模板
source/css/      主题样式
source/js/       交互和搜索缓存模块
scripts/         Hexo helper、图标和生成器
handbooks/       导入的 Linux 与技术速查资料
site/            Actions 构建时临时检出的私有作者站点（不纳入本仓库）
lib/             内容排序、关联、树与配置规则
scaffolds/       排障、手册和复盘模板
tools/           示例站、测试、写作和迁移工具
docs/            配置、迁移和验收说明
preview/         历史原型，仅供对照
```

修改正式主题请编辑布局、样式和脚本；历史原型与 `docs/design/` 不作为当前主题入口。

## 归档与交互

[文章归档](/archives/)默认支持年份导航和按月折叠。启用 JavaScript 后可按标题、分类或日期筛选，清空搜索恢复折叠状态。普通页面设置 `heading_icon: info` 可显示[关于本站](/about/)概览，数字来自文章、手册、工具目录及 bookmarks 数据。复制与收藏提示、取消收藏后的撤销、计算结果高亮默认启用，沿用浏览器本地存储和主题脚本，无需额外插件。深浅配色跟随主题开关，减少动态效果设置会停用结果动画。

## 页面工具栏

默认启用，沿用主题脚本，无额外依赖。桌面端悬停或用 Tab 聚焦可查看操作提示。宽屏提示在左侧，横向工具栏提示在上方。手机端保留触控按钮。

## 手机浏览与工具操作

默认启用，沿用主题 JavaScript、Pagefind 和浏览器存储，无额外插件。手机端文章首次打开使用紧凑列表，手动切换优先。首页随机示例在同一标签页内优先显示上次没有出现的项目。工具箱的推荐与最近使用可独立折叠。工具详情星标跟随当前子工具，示例、重置、校验和复制按工具支持的输入和结果类型显示。全站搜索支持方向键和回车，分组数字为当前展示数量，无结果时可点建议词重新搜索。

## 浏览与个人收藏

默认启用，依赖浏览器 JavaScript、原生 dialog 和 localStorage，无需账号或第三方插件。关闭 JavaScript 时仍可直接浏览文章和站点链接。

- [技术文章](/articles/)每页展示 16 篇，可按发布或更新时间排序，查找标题、摘要和标签。分类链接保留查找词与排序。卡片和紧凑视图偏好按栏目分别保存。
- [网址导航](/favorites/)可定位分类、复制网址、星标网站，手机默认紧凑显示。顶部展示最多六个常用收藏和最近访问的六个站点。配置 `article_feedback` 为 GitHub 新建议页面地址可启用失效网址反馈。
- 顶栏星标打开「我的收藏」，可收藏当前文章或手册，按类型和关键词查找，取消收藏。沿用文章和工具箱的收藏记录。本站仅在当前浏览器保存，导出的 JSON 包含所有类型的名称与链接。导入相同格式的文件时按路径或工具 ID 合并去重，工具由本站生成的 `saved-tools.json` 解析。清除浏览器数据前请先导出备份。

## 栏目页标题

栏目页默认使用 30px 主标题、14px 摘要和 28px 顶部留白，手机端主标题缩至 26px，顶部留白为 22px。可在 `source/css/dosbat.css` 中调整 `--page-title-size` 和 `--page-top`。手册首页的标题和摘要使用底部分隔线，取消背景水印。阅读按钮在深浅主题下均使用白字蓝底。技术手册条目数在生成时从各手册索引汇总，无需额外插件。

## 页面背景

默认启用 40px 网格，无需插件。浅色使用 3% 前景色，深色使用 2.5%。在 `source/css/dosbat.css` 调整 `--grid-line`。网格仅绘制在页面底层，打印时隐藏。

## 手机端阅读

启用 JavaScript 后，悬浮工具栏在 1440px 及以上竖排展示，1200～1439px 可点击展开，更窄时仅悬浮返回顶部按钮，文章目录和阅读设置移至标题下方。无需额外依赖。

屏幕宽度不超过 760px 时自动启用，无需额外插件或配置。首页终端默认收起，展开偏好由浏览器 localStorage 保存，禁用存储时仅本页生效。启用 JavaScript 后，支持原生 dialog 的浏览器可从底部打开目录，长文目录按钮显示正文阅读进度。宽表格支持横滑，工具数字输入框通过 inputmode 提示系统选择键盘。

## 许可

主题代码遵循 [MIT License](LICENSE)。手册资料分别来自 [linux-command](https://github.com/jaywcjlove/linux-command) 和 [Quick Reference](https://github.com/jaywcjlove/reference)，保留各自 MIT 许可于 `source/manual-assets/`。作者文章及图片不因主题代码的 MIT 许可而自动改变其原有许可。

全局视觉变量集中在 `source/css/dosbat.css` 开头，提供 `--space-*`、`--font-*`、行高及语义色。深色模式由 `:root.dark` 覆盖，页面、卡片、浮层和代码背景分别设置。`experience.css` 的控件圆角与阅读设置间距复用这些变量。无需调整页面 HTML。

首页默认展示四个主要领域，其他内容可从全部分类访问。启用首页终端后，按 ↑ 或 ↓ 可切换当前页面最近 30 条命令，无需额外依赖。首页手册分类卡片展示分类标题、数量与简介，点击分类标题进入手册目录。章节手册首页展示全部章节与预计阅读时间，方便直接定位。文章正文标题统一读取 front matter 的 title，以保持列表和分享一致。

本站原创内容许可与主题 MIT 源码许可分别声明。页脚提供版权、框架与主题链接，以及订阅、站点地图和更新日志入口。

更新日志位于 `/changelog/`，`npm run site:build` 自动读取主题与 site 仓库 Git 提交历史，按站点时区汇总，每页 15 个日期，同一天不跨页，展示日期、更新标题与来源。CI 使用完整 checkout；本地浅克隆只能展示已获取历史。页脚居中展示版权、框架、主题、RSS、站点地图和更新日志，各项用竖线分隔。框架版本读取实际安装的 Hexo，手机端自动换行。

顶栏入口使用“文章、手册、工具、收藏”的短名称，保持现有页面路径。首页最近更新侧栏提供 Linux、Docker 与华三手册直达，以及全部手册入口。

### 工具与网址浏览

默认启用 JavaScript 时，工具箱可切换推荐、最近使用和收藏，显示方式保存在当前浏览器。网址导航可按收藏优先或名称排序。章节手册沿用本地浏览记录，在速览列表标记打开过的章节，提供继续阅读与从头开始入口。以上功能无需额外插件。

### 手机导航与触控

屏幕宽度不超过 760px 时，顶栏只显示搜索和菜单，收藏、最近浏览与主题切换放在展开菜单中。菜单和常用操作提供至少 44px 点击高度，网址收藏与复制按钮为 44×44px。手册分类可横向滑动。自动启用，无需额外依赖。

主题按钮显示下一次切换的目标：点击太阳进入白天模式，点击月亮进入深色模式，选择保存在本地浏览器。

### 分类入口与发布核对

分类可通过站点主题配置的 `domains[].related_sections` 添加分组直达入口。每组包含 `name` 与 `links`，链接格式为 `[显示名称, 路径]`。该配置可选，DOS/BAT 的网络技术分类启用了实践文章、配置手册和常用工具三组入口。

`npm run site:build` 生成 `release.json`，记录主题与内容提交及构建时间。GitHub Pages 在准备发布数据后写入 `dataPreparedAt`，该字段表示准备完成时间。部署检查会校验正文站内链接、旧文章跳转以及工具 `view` 与页面面板的匹配。更新工具菜单时，检查 `lib/tool-navigation.json` 中的 ID 是否由目录定义。
