# dosbat

**工程师的个人知识库。把经验留下，让知识可查。**

面向开发、网络、运维与电气等领域的 Hexo 主题。浅灰绿阅读界面、深绿终端、等宽字体和窗格构成主要识别特征，围绕搜索、分类、文章阅读、归档、文档和内容关联组织知识。

当前版本 **0.3.0**。正式主题已从单文件原型拆分为 EJS 布局、局部模板、样式、脚本和内容模块。通过 Git 安装，修改配置即可使用；尚未发布到 npm。

## 安装

需要 Node.js 18+、Hexo 7+ 和 EJS 渲染器。在已有 Hexo 站点根目录执行：

```bash
git clone https://github.com/dosbat/hexo-theme-dosbat.git themes/dosbat
npm install hexo-renderer-ejs
```

保留站点原有的 `url`、`root`、`permalink`，将站点 `_config.yml` 的主题改为：

```yaml
theme: dosbat
language: zh-CN
```

新站点通常已有 Markdown 渲染器和标准生成器；缺少时安装：

```bash
npm install hexo-renderer-marked hexo-generator-index hexo-generator-archive hexo-generator-category hexo-generator-tag
```

复制主题 `_config.yml` 为站点根目录的 `_config.dosbat.yml`，在后者维护个性化设置，然后执行：

```bash
hexo clean
hexo generate
hexo server
```

修改主题 `scripts/` 后需要重启 Hexo。关于页自行使用 `hexo new page about` 创建。

## 首页与终端

```yaml
brand: dosbat
hero_title: 工程经验，随时可查。
intro: 把排障过程、配置与现场经验整理下来。给下一次遇到问题的自己，也给正在寻找答案的人。
recent_posts: 9
featured_docs: 3
tag_cloud_limit: 30
since: '2022-01-01'
motd_notice: '*** System restart required ***'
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

领域按数组顺序显示，名称匹配文章分类。数量配置允许 0；`featured_docs: 0` 关闭首页文档区，`tag_cloud_limit: 0` 关闭标签云。桌面首屏容纳介绍、CMD 和四个领域入口，后续显示常用文档、最近更新与右侧标签云；小屏纵向排列。

最近更新按 `updated` 倒序，同时间按 `date` 倒序；文章与归档按发布时间排列。`brand` 是个人品牌名称，不强行赋予英文缩写。站点标题、作者、描述和 URL 在站点主配置中维护。

终端文章、分类、文章数、标签数与月份柱形来自真实内容；`since` 留空从最早文章起算。`host` 留空使用站点 URL。重启提示是可编辑文案，留空关闭。Last login 是浏览器时间，from 是当前主机，不查询访客公网 IP。关闭 `login`、`tail` 或删减 `fields` 可以精简终端。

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
related: [dns-check, linux-baseline]
---
```

专题按 `series_order` 升序排列，0 有效，未设置排后；文章展示专题清单和专题上下篇。已有 `layout: series`、`series: 网络排障` 的普通页面会保留其路径。没有显式页面时自动生成稳定哈希路径；需要固定友好地址时创建 `source/series/network/index.md` 并设置这两个字段。

`related` 可引用文章 slug、生成路径或文档 ID，按作者填写顺序优先展示，再补充共同标签内容。文章和文档可以互相关联。

常驻文档放在站点 `source/docs/`：

```yaml
---
title: Linux 服务器基线配置清单
doc: true
doc_id: linux-baseline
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

## grep 搜索

标题、摘要、分类、标签和正文在构建时生成 `/search.json`。搜索按需加载，支持超时、HTTP/JSON 失败提示、重试、内存缓存及当前标签页的会话缓存。缓存按内容版本和有效期失效，存储不可用时回落网络/内存。配置见 [搜索与缓存](docs/configuration.md#搜索与缓存)。

搜索忽略大小写，空格分隔的词需要同时命中；grep 是视觉表达，不执行系统命令或正则。默认最多显示 50 条，可配置。`search: false` 可从索引排除单篇内容，`search.enable: false` 全站关闭搜索。

`Ctrl/⌘ + K` 或 `/` 打开搜索，`↑ ↓` 选择结果，`Enter` 打开，`Esc` 关闭并返回打开前的焦点。中文输入法组合输入时不拦截快捷键。

## 阅读与组件

正文、元信息、分类、标签、专题、文档树和导航由 Hexo 输出，禁用 JavaScript 仍可阅读和跳转。脚本增强目录高亮、代码复制、深浅色切换、移动导航和浮层。长代码与宽表格在内容区域内横向滚动。

界面包含分类下拉、SVG 图标与 favicon、玻璃遮罩搜索框、右侧标签云和滚动后显示的紧凑工具条。无注册、认证和账号系统。

## 从 OPSU 迁移

先备份站点，保持 `url`、`root`、`permalink`、源文件路径、分类和标签不变。参照 [迁移说明](docs/migration.md) 转换配置并核对旧链接。

```bash
node tools/migrate-opsu.cjs --config /path/to/_config.opsu.yml --site /path/to/hexo-site --output /path/to/migration-review
node tools/compare-routes.cjs /path/to/old-public /path/to/new-public
```

迁移工具只生成建议配置和字段清单，不修改原文章或原配置。路由对比有缺失时以非零状态退出。旧封面、评论、第三方统计等差异在迁移说明中逐项列出。

本仓库迁移范围基于旧版 `hexo-theme-opsu` 的公开配置和示例；真实个人站点的字段与链接，需要使用其源文件和新旧生成目录核对。

## 开发与验证

在主题仓库根目录执行：

```bash
npm install
npm test
npm run demo:serve
```

`npm test` 包含内容规则、缓存与重试、迁移与写作工具、真实 Hexo 构建及路由检查。构建矩阵覆盖 0、1、10、300 篇文章，配置覆盖、旧专题路径、文档父子关系、无脚本输出与 `/kb/` 子目录部署。示例站生成到被 Git 忽略的 `.demo/`，包含文章、文档、专题、关于页和长代码/宽表格样例，启动后访问 `http://localhost:4000/`。

[验收记录](docs/verification.md) 区分自动检查、实际浏览器检查和未覆盖范围。通过这些检查不代表已完成所有浏览器兼容性或完整无障碍认证。

```text
layout/          页面布局和 _partial 局部模板
source/css/      主题样式
source/js/       交互和搜索缓存模块
scripts/         Hexo helper、图标和生成器
lib/             内容排序、关联、树与配置规则
scaffolds/       排障、手册和复盘模板
tools/           示例站、测试、写作和迁移工具
docs/            配置、迁移和验收说明
preview/         历史原型，仅供对照
```

修改正式主题请编辑布局、样式和脚本；历史原型与 `docs/design/` 不作为当前主题入口。

## 许可

代码遵循 [MIT License](LICENSE)。
