# 配置、专题与文档

在站点根 `_config.dosbat.yml` 覆盖主题默认值。`domains` 数组的顺序就是领域显示顺序；只修改站点配置，无需编辑模板。

## 首页与品牌

| 字段 | 含义 |
| --- | --- |
| `brand` | 顶栏与页脚名称 |
| `brand_tagline` | 品牌副标题，`false` 隐藏 |
| `hero_title` / `intro` | 首页标题与介绍 |
| `recent_posts` | 最近更新数量，0–100；0 不展示文章条目 |
| `featured_docs` | 首页常用手册数量，默认 5 张，0 关闭此区 |
| `tag_cloud_limit` | 标签云数量，0 关闭标签云；侧边栏最多展示 10 个，More 进入全部标签页 |
| `hero.enable` | 是否显示首屏介绍与 CMD |
| `hero.search` / `hero.hot_tags` | 首屏搜索与热门标签数量 |
| `domains` | 领域名称、图标、介绍与顺序；名称匹配实际分类 |
| `nav` | 顶栏链接数组，字段 `name`、`path` |

数量超出范围时回落默认值。当前“最近更新”按文章 `updated` 倒序排列；全部文章和归档仍按 `date` 排列。阅读元信息显示更新时间。

## CMD

```yaml
since: '2022-01-01'
motd_notice: '*** System restart required ***'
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

`host` 留空读取站点 URL。`fields` 可删减和重排；`latest`、`author`、`category` 控制最新文章区；`login` 控制浏览器时间与当前页面主机；`tail` 控制月份柱形和日志提示。`motd_notice` 留空关闭提示。`since` 接受年份或 ISO 日期，非法日期会在构建时明确报错。主题不读取访客公网 IP，不执行命令。

## 搜索与缓存

```yaml
search:
  enable: true
  timeout_ms: 10000
  max_results: 50
  cache: true
  cache_hours: 24
  cache_max_bytes: 2000000
```

正文索引按需加载，首个页面请求后进入内存与当前标签页的 `sessionStorage`，同站点、同部署路径的后续页面可复用。索引版本由内容哈希生成，内容、标题或链接变更后失效；同时受 TTL 限制。缓存损坏、拒绝访问或空间不足时自动回落网络/内存。超出 `cache_max_bytes` 的索引仅在当前页内存缓存。关闭标签页通常清除会话缓存。

加载超时、非成功 HTTP 响应和损坏 JSON 都会显示重试按钮。失败不缓存；恢复网络后可以重新加载。不自动使用已过期或旧版本数据。`search.enable: false` 关闭搜索入口与索引生成。文章设置 `search: false` 可排除索引；这不构成访问控制，文章本身仍公开。

## 专题顺序与旧路径

```yaml
series: 网络排障
series_order: 0
```

同一专题先按 `series_order` 升序，再按发布时间升序；0 是有效顺序，未设置排后。文章展示专题完整清单、当前位置和专题上下篇。`/series/` 自动生成总索引。

可以保留旧版专题页路径，例如 `source/series/network/index.md`：

```yaml
---
title: 网络排障
layout: series
series: 网络排障
---
```

存在同名 `series` 页面时自动复用该页面路径。没有专题页时自动生成稳定的哈希路径，专题重命名会改变自动路径；需要固定友好地址时创建上述显式页面。不要为同一个专题创建多个不同路径的索引页。

## 作者指定关联

```yaml
related: [dns-check, docs/service-check.html, service-check]
```

依次匹配文章 `slug`、生成路径、文档 `doc_id` 或去掉 `.html/index.html` 后的路径。按作者数组顺序优先展示，其次补充共同标签内容，最多三条；不关联当前页面，不填充无关联文章。文档可与文章互相关联。

## 文档父子层级

文档继续使用 `doc: true`、`doc_group`、`doc_order`。可选字段：

```yaml
# 父文档
doc: true
doc_id: linux-handbook
doc_order: 0

# 子文档（写在另一份 Markdown 的 front matter）
doc: true
doc_id: linux-baseline
doc_parent: linux-handbook
doc_order: 1
```

不写 `doc_id` 时，默认以去掉 `.html/index.html` 的生成路径作为 ID。父级引用不存在、ID 重复或出现循环时中止构建并指出字段，避免悄悄丢失文档。目录树出现在文档索引和文档阅读侧栏；卡片保留平铺索引，方便查找。0 是有效排序值，同序按更新时间排列。

普通文章保持自由 Markdown，不要求额外层级字段。目录可用 `toc.enable` 和 `toc.max_depth` 全站配置，单页 `toc: false` 关闭。

## 文章时效提醒

```yaml
outdated_notice:
  enable: true
  days: 730
```

默认开启，阈值为 `730` 天（2 年）。优先按文章 front matter 显式填写的 `updated` 计算，未填写时按 `date` 计算；超过阈值后在文章正文开头展示「时效提醒」横幅（与版本生命周期提示同款视觉），支持零 JS 静态渲染与浏览器端按实时日期自动更新。单篇文章可在 front matter 中设置 `outdated_notice: false` 关闭提醒，或填写正整数天数（如 `outdated_notice: 365`）自定义阈值。

## RSS 订阅与 llms.txt

```yaml
feed:
  enable: true
  limit: 40
llms:
  enable: true
```

零外部插件依赖，默认开启：自动生成 `/atom.xml`（Atom 1.0 订阅源，并在 `<head>` 声明 `alternate` 链接）与 `/llms.txt`（面向 AI 检索的结构化全站目录）。若站点源码中已自定义 `atom.xml` 或 `llms.txt`，主题会自动跳过以免冲突。
