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

编辑主题 `layout/_partial/footer.ejs`。当前所有页面共用该页脚，包括首页。

```ejs
<p class="footer-copyright">©2019-<%= new Date().getFullYear() %> <a href="<%- url_for('about/') %>">Dosbat</a></p>
```

年份会在构建时自动更新。替换其中的 `Dosbat` 即可修改版权署名；若需固定年份或起止年份，可以直接填写。当前版权文字不是从 `brand`、`config.author` 或旧版 `footer` 配置字段读取的。

版权与 `Powered by Hexo & Theme dosbat` 同行显示，技术栈徽章仍在下一行。主题链接指向：

```text
https://github.com/dosbat/hexo-theme-dosbat
```

修改链接文字或 `href` 即可调整展示。外部链接保留 `target="_blank" rel="noopener noreferrer"`。页面版权声明与第三方内容许可是两回事，调整页脚不会替换随项目附带的 MIT 许可文件。

## 增删技术栈徽章

在同一个页脚模板的 `<nav class="footer-stack">` 内编辑。当前包含 Hexo、Node.js、EJS、JavaScript、CSS、GitHub Pages 和 GitHub 源码链接，使用本地 HTML/CSS 绘制，不依赖远程徽章图片。

有链接的徽章：

```html
<a class="stack-badge" href="https://hexo.io/" target="_blank" rel="noopener noreferrer">
  <span>框架</span><b>Hexo</b>
</a>
```

仅展示文字的徽章：

```html
<span class="stack-badge"><span>样式</span><b>CSS</b></span>
```

复制一项即可增加徽章，删除对应完整元素即可移除。按实际使用情况填写，例如更换托管平台后同步修改“托管”徽章及链接。

## 页脚排版与配色

编辑 `source/css/dosbat.css` 的 `/* Footer credits */` 段：

- `.footer-credits`：整体排列、对齐和行距。
- `.footer-copyright`、`.footer-theme`：版权和主题引用文字。
- `.footer-stack`：徽章间距、自动换行。
- `.stack-badge > span`、`.stack-badge > b`：徽章左右两部分。

目前复用 `--surface`、`--line`、`--soft`、`--accent` 和 `--muted` 主题变量，浅色与深色模式会自动适配。尽量沿用变量，避免单独写死亮色背景或文字颜色。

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
