# 品牌与页脚定制

下文的“主题目录”指本仓库根目录；若安装在现有 Hexo 博客中，则指博客的 `themes/dosbat/`。修改这些源码文件，不要直接修改 `public/`、`.site-build/`、`.demo/` 或 `.demo-review/` 中的生成文件。

## 品牌名称和副标题

本仓库修改 `site/_config.dosbat.yml`；其他博客修改站点根目录 `_config.dosbat.yml`：

```yaml
brand: dosbat
brand_tagline: 工程师知识库
```

隐藏副标题时设置 `brand_tagline: false`。顶栏布局在 `layout/_partial/header.ejs`，名称使用配置值输出，不需要替换模板里的默认名称。

## 替换 Logo 与 favicon

1. 用自己的 SVG 替换主题 `source/images/dosbat-mark.svg`，保留文件名即可。
2. 用适合小尺寸的简化图标替换 `source/images/favicon.svg`。favicon 建议使用方形 `viewBox`，不要放完整品牌文字。
3. 保留 SVG 的 `viewBox`，图形边缘留少量空间，避免缩放时裁切。直接使用矢量路径，不依赖外部字体、脚本或远程资源。

当前 Logo 是蓝青流线图形，顶栏采用图形与双行字标组合。宽高、间距在 `source/css/dosbat.css` 的 `/* Flow identity */` 段，手机端覆盖在同段的媒体查询中。例如：

```css
.brand .brand-mark { width: 58px; height: 42px; }
.brand { gap: 11px; }
.brand-name { letter-spacing: -.8px; }
```

使用 PNG 时，将文件放入主题 `source/images/`，并修改 `layout/_partial/header.ejs` 中的图片路径；favicon 的路径及 MIME 类型在 `layout/_partial/head.ejs` 修改。路径通过 `url_for()` 输出，保留这个 helper 以支持子目录部署。

改图后检查桌面、手机与深色模式。浏览器可能缓存 favicon，可强制刷新或在新标签页检查；必要时更换文件名并更新模板引用。

## 修改页脚版权和主题链接

编辑 `layout/_partial/footer.ejs` 调整页脚栏目、GitHub 与反馈链接。品牌和版权来自主题 brand 与站点 title，年份在构建时生成。页脚网格与移动端样式在 `source/css/experience.css` 的 .footer-directory 规则中。启用 RSS 与站点地图时请确认对应文件已生成。

## 构建、预览和发布

在本仓库根目录验证作者的真实博客：

```bash
npm run site:build
node tools/verify-site.cjs
npm run site:serve
```

浏览 `http://localhost:4001/`，按 Ctrl+C 停止。只检查主题示例可以使用 `npm run demo:build`，完整检查使用 `npm test`。

在其他 Hexo 博客的根目录：

```bash
hexo clean
hexo generate
hexo server
```

本仓库确认预览后提交主题文件并推送：

```bash
git add layout/_partial/footer.ejs layout/_partial/header.ejs source/images/ source/css/dosbat.css README.md docs/customization.md
git commit -m "feat: customize site identity and footer"
git push origin master
```

只需添加实际修改的文件。若修改了本站品牌配置，再添加 `site/_config.dosbat.yml`。推送后到 Actions 检查 `Deploy blog to GitHub Pages` 的 build 和 deploy；两者成功后强制刷新网站。Git 安装的主题是独立仓库，其他博客用户需按自己的仓库结构提交主题修改，并执行自己的站点发布流程。
