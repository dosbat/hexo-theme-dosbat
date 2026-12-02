# dosbat

**工程师的个人知识库。把经验留下，让知识可查。**

`hexo-theme-dosbat` 是面向开发、网络、运维与电气等工程领域的 Hexo 主题。浅灰绿阅读区与深绿 CMD 窗口组成主要视觉，配合 grep 搜索、领域导航、文档组织与右侧标签云。

> 当前为 **0.2.0 开发版**：已从单文件原型拆分为 EJS 布局、局部模板、独立 CSS/JS，并接入 Hexo 内容数据。尚未发布 npm 包，推荐通过 Git 安装并先在本地预览。

## 安装

需要 Node.js 18+、Hexo 7+ 与 EJS 渲染器。在已有 Hexo 站点根目录执行：

```bash
git clone https://github.com/dosbat/hexo-theme-dosbat.git themes/dosbat
npm install hexo-renderer-ejs
```

站点 `_config.yml` 设置：

```yaml
theme: dosbat
language: zh-CN
url: https://your-domain.example
root: /
```

站点需要正常安装 Markdown 渲染器与默认的 index、archive、category、tag 生成器。新建 Hexo 站点通常已包含这些插件；如果缺少，可安装：

```bash
npm install hexo-renderer-marked hexo-generator-index hexo-generator-archive hexo-generator-category hexo-generator-tag
```

复制主题 `_config.yml` 为站点根目录的 `_config.dosbat.yml`，在后者维护个性化配置，然后运行：

```bash
hexo clean
hexo generate
hexo server
```

修改主题 `scripts/` 后需要重启 Hexo。发布新页面前可运行 `hexo clean && hexo generate`，避免旧生成物残留。

## 主题配置

```yaml
brand: dosbat
hero_title: 工程经验，随时可查。
intro: 把排障过程、配置与现场经验整理下来。给下一次遇到问题的自己，也给正在寻找答案的人。
recent_posts: 9
featured_docs: 3
tag_cloud_limit: 30
since: '' # 留空从最早文章日期起算，也可填写 ISO 日期
motd_notice: '*** System restart required ***' # 留空关闭
domains:
  - { name: 开发, icon: code, description: 代码、工具与工程实践 }
  - { name: 网络, icon: network, description: 协议、链路与问题定位 }
  - { name: 运维, icon: server, description: 系统、交付与稳定性 }
  - { name: 电气, icon: bolt, description: 设备、回路与现场记录 }
nav:
  - { name: 文章, path: articles/ }
  - { name: 文档, path: docs/ }
  - { name: 归档, path: archives/ }
  - { name: 关于, path: about/ }
footer: 把经验留下，让知识可查。
```

领域 `name` 与文章分类名匹配；没有对应分类时链接到分类索引，数量显示 0。可使用 `code`、`network`、`server`、`bolt`、`book`、`folder` 等内置图标。品牌名称为个人标识，不设定额外的英文缩写含义。

站点 `title`、`author`、`description`、`url` 在站点主配置中维护。`root` 支持子目录部署，例如 `/blog/`。

## 写作与文档

普通文章放在 `source/_posts/`，正文使用 Markdown：

```yaml
---
title: 定位 TCP 重传：从现象到验证
date: 2026-11-28 09:00:00
updated: 2026-12-02 09:00:00
categories: 网络
tags: [TCP, 抓包, 排障]
description: 从环境、现象到验证，建立可复用的排查路径。
related: [dns-check] # 可选，其他文章的 slug 或生成路径
---
```

`related` 指定的文章优先，其次按共同标签匹配；无匹配时右侧提供文档入口。正文、标题、元信息和目录由 Hexo 构建输出，禁用 JavaScript 仍可阅读与跳转。

常驻文档放在 `source/docs/`，例如 `source/docs/linux-baseline.md`：

```yaml
---
title: Linux 服务器基线配置清单
date: 2026-11-20 09:00:00
doc: true
doc_group: 运维
doc_order: 1
description: 上线前需要确认的配置与检查清单。
---
```

`doc: true` 的普通页面进入文档索引与搜索。文档优先按 `doc_order` 排列，同序按更新时间倒序；未设置排序值时排后。首页选取前 `featured_docs` 份文档。

主题会自动生成以下索引，通常无需手工建页：

| 路径 | 内容 |
| --- | --- |
| `/articles/` | 全部文章 |
| `/docs/` | 常驻文档 |
| `/categories/` | 分类入口 |
| `/tags/` | 标签入口 |
| `/search.json` | 文章与文档的正文搜索索引 |

如果相同路径已有普通页面，主题不覆盖它。想让自己的索引页沿用主题布局，可指定 `layout: collection` 和 `dosbat_kind: docs` 等字段；也支持 `type: docs`、`type: categories`、`type: tags`。

`/archives/` 及分类、标签明细页由站点对应的 Hexo 生成器负责。关于页自行执行 `hexo new page about`，填写标题和 Markdown 内容即可。

## 当前能力

- 首页首屏：介绍、搜索、真实站点数据的 CMD MOTD 与四个可配置领域入口。
- 第二屏：文档卡片、最近文章、右侧标签云与分类关联入口。
- grep 搜索：标题、摘要、分类、标签及正文；按需加载索引、超时、失败重试、结果上限与键盘操作。
- 阅读：目录、章节高亮、环境说明与 Markdown 正文、代码复制、链接复制、上一篇与下一篇。
- 索引：分类、标签、真实年份归档、文档顺序、已有分页支持。
- 公共组件：深浅色、分类下拉、移动菜单、SVG 图标、favicon、毛玻璃浮层、精简滚动工具条。
- 渐进增强：正文、分类、标签与导航均为真实链接，不依赖浏览器执行页面渲染。

搜索为忽略大小写的文本检索，多个空格分隔的关键词需要同时命中；grep 是视觉表达，不执行系统命令或正则。搜索结果最多展示 50 条，可增加关键词缩小范围。

快捷键：`Ctrl/⌘ + K` 或 `/` 打开搜索，`↑/↓` 选择结果，`Enter` 打开，`Esc` 关闭浮层。输入框与中文输入组合状态下避免拦截正常输入。

## CMD 字段来源

| 字段 | 来源 |
| --- | --- |
| Welcome | 站点 `url` 的主机名 |
| 最新内容与分类 | 最新文章的标题、作者和分类 |
| POSTS / TAGS | 已生成的文章数与有内容的标签数 |
| UPTIME | 从 `since` 或最早文章日期起算 |
| LATEST | 最新文章发布时间 |
| Last login | 浏览器本机时间；无 JS 时保留静态站点信息 |
| from | 当前页面主机，不采集访客公网 IP |
| 底部柱形 | 最近有发文的五个月与文章数 |

重启提示是主题文案，不代表访客电脑实际需要重启。主题不需要登录服务或外部统计 API。

## 目录结构

```text
hexo-theme-dosbat/
├── _config.yml             # 主题配置
├── layout/
│   ├── layout.ejs          # HTML 外壳
│   ├── index.ejs           # 首页
│   ├── post.ejs            # 文章入口
│   ├── page.ejs            # 普通页与文档
│   ├── collection.ejs      # 聚合页
│   ├── archive.ejs
│   ├── category.ejs
│   ├── tag.ejs
│   └── _partial/           # 顶栏、页脚、MOTD、列表、阅读等
├── source/
│   ├── css/dosbat.css
│   ├── js/dosbat.js
│   └── images/favicon.svg
├── scripts/                # Hexo helper、图标与索引生成器
├── tools/                  # 示例站构建与生成结果检查
├── preview/index.html      # 保留的旧单文件原型
├── docs/design/            # 历史探索资源
└── README.md
```

修改正式主题时编辑 `layout/`、`source/`、`scripts/`，不要编辑旧 `preview/` 原型。README 不展示早期概念图。

## 开发与验证

在本主题仓库根目录执行：

```bash
npm install
npm run demo:build
npm test
npm run demo:serve
```

示例站自动生成在被 Git 忽略的 `.demo/`。它包含 10 篇 Markdown 文章、3 份文档和关于页，用于检查真实渲染、目录、归档年份、分类、搜索和首页数量；启动后访问 `http://localhost:4000/`。这些内容仅用于验证，不进入用户站点。

生成检查覆盖页面与资源路径、服务端正文、9 篇首页文章、文档 front matter、归档年份及全文搜索索引。浏览器兼容性、无障碍审计及不同内容规模仍需继续验证。

## 后续范围

- 进一步拆分、整理从原型迁移的 CSS 与响应式规则。
- 多语言文案、更多配置校验与空态完善。
- 系列专题与更完整的文档层级导航。
- 搜索相关性排序与大型站点性能验证。
- 原主题链接与字段的完整迁移说明。

不包含注册、认证、社区账号与点赞排行。

## 许可

代码遵循 [MIT License](LICENSE)。
