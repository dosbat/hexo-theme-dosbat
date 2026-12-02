# 从 hexo-theme-opsu 迁移

本说明依据 `dosbat/hexo-theme-opsu` 的公开 `_config.yml`、README 与示例结构核对。尚未提供作者实际博客源目录，因此不把真实站点链接计为已验收；下面的只读工具可以补做逐文件清单与路由比较。

## 迁移顺序

1. 备份站点源文件、`_config.yml`、`_config.opsu.yml` 和旧 `public/`，保留原有主题。
2. 保持站点 `url`、`root`、`permalink`、`pretty_urls`、时区、源文件名和 Markdown 路径不变。换主题通常不应改变文章地址。
3. 将新主题放到 `themes/dosbat`，安装 README 列出的渲染器和生成器。
4. 在新目录生成迁移建议，检查警告后，把生成的 `_config.dosbat.yml` 放到站点根目录。
5. 站点主配置改为 `theme: dosbat`；普通文章无需改写，专题、文档字段按下表检查。
6. 用新配置构建到新的输出目录，运行链接比较，检查所有 `missing` 项，再切换部署。

## 只读迁移工具

在本主题仓库先 `npm install`，然后：

```bash
node tools/migrate-opsu.cjs --config /path/to/blog/_config.opsu.yml --site /path/to/blog
```

默认只打印建议配置和文件清单，不改旧文件。输出到一个新的空目录：

```bash
node tools/migrate-opsu.cjs --config /path/to/blog/_config.opsu.yml --site /path/to/blog --output /path/to/migration-review
```

输出 `_config.dosbat.yml` 和 `migration-report.json`。已有同名文件会拒绝覆盖。清单记录 front matter 中的 permalink、layout、type、专题、文档和旧字段；它不执行 YAML 中的代码，也不批量修改文章。

比较构建前后的 HTML 路由：

```bash
node tools/compare-routes.cjs /path/to/old-public /path/to/new-public
```

返回 `missing` 和 `added` 列表；缺失旧路径时退出码 2。它检查输出路径是否存在，不等于验证正文内容或外部链接。不要使用新构建覆盖唯一的旧 `public/` 备份。

## 配置对照

| 旧字段 | 新字段 / 处理 |
| --- | --- |
| `_config.opsu.yml` | 新建 `_config.dosbat.yml`，保留旧文件 |
| `hero.title` | `hero_title` |
| `hero.intro` / `hero.eyebrow` | `intro`，前者优先；确认新介绍文案 |
| `hero.enable/search/hot_tags` | 新 `hero` 同名字段 |
| `hero.motd.notice/tail` | `motd_notice` / `motd.tail` |
| `hero.motd.ip` | 不迁移，不调用公共 IP 回显接口 |
| `hero.split` | 新视口布局管理，不按旧比例迁移 |
| `nav[].key/url` | `nav[].name/path`，常见 key 自动转中文名称 |
| `since` | ISO 日期；年份转为该年 1 月 1 日 |
| `category_order` | `domains` 数组顺序 |
| `category_desc` | `domains[].description` |
| `toc.enable/max_depth` | 同名保留；序号由正文结构表达 |
| `category_sub/category_matrix_max` | 不直接迁移，重新安排领域入口 |

旧封面、图片池、统计 API、社交站点栏、备案栏、赞赏、许可面板、评论插件、Chatra、Mermaid 加载器未自动迁移。迁移工具逐项警告；不要复制旧配置后以为它们仍会工作。正文内原有图片和普通 HTML/Markdown 内容继续显示。需要这些扩展时，应明确选择实现方式后单独接入。

## 文章、文档与链接

| 字段 / 结构 | 处理 |
| --- | --- |
| `title/date/updated/categories/tags/description` | 保留 |
| 文章 `permalink` | 保留，不批量改写 |
| `series/series_order` | 保留；支持 0，专题内顺序优先 |
| `layout: series` + `series: 专题名` | 保留源文件与路径，新主题复用现有索引 |
| 总专题页 `layout: series` | 保留，不填 `series` 列出全部专题 |
| `type: docs/categories/tags` + `layout: page` | 兼容已有索引页 |
| `doc/doc_group/doc_order` | 保留，0 有效；可添加 doc_id/doc_parent |
| `toc: false` | 保留 |
| `cover/photos/body_font/comments/reward` | 不作为新主题渲染字段使用；不删除原始字段 |
| Markdown 内图片与代码 | 保留，不把封面配置当作正文图片开关 |

新主题搜索直接生成 `search.json`，不再依赖 `hexo-generator-searchdb`。确认没有其他插件也生成同一路径；如果旧插件输出 `search.xml`，可保留供其他用途，但 dosbat 不读取它。自定义 Mermaid、短代码或特殊标签仍依赖原有渲染插件，换主题不会自动替代它们。

## 迁移验收

- [ ] 文章和专题旧地址在新输出目录中存在。
- [ ] 分类层级、标签名和中文 URL 保持预期。
- [ ] 文档顺序、关联和新增父级引用正确。
- [ ] 搜索正文能命中，旧缓存版本已失效。
- [ ] 本地与子目录部署的资源、导航路径正确。
- [ ] 原站必需的评论、统计、图表或合规信息已逐项决定处理方式。
- [ ] 桌面、手机与无 JavaScript 阅读验证后再部署。
