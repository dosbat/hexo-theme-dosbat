# AI & 极客情报台

桌面和手机工具下拉均采用单列，分为「运维速查」和「资讯与选型」。端口与版本分别位于 `/tools/ports/` 和 `/tools/lifecycle/`。镜像连通性位于 `/tools/net/`，旧地址 `/tools/mirrors/` 会跳转至此。工具总览仍可通过 `/tools/all/` 访问。收藏可进入 `/favorites/software/` 软件资源。旧 `/radar/`、`/tools/ops/` 和 `/tools/price/` 链接根据栏目跳转。

## 本地联调

在本仓库执行 npm ci 和 npm run site:serve，在旁边的 dosbat-radar-api 执行 npm ci 和 npm run dev。访问 http://127.0.0.1:4001/tools/。API 默认监听 8787，生产固定使用 https://api.dosbat.com。

## 数据更新与部署

- Refresh Radar data 每天北京时间 04:00 调度，也可手动运行。分别执行 node tools/radar/prices.cjs、node tools/radar/models.cjs、node tools/radar/ops.cjs 即可本地刷新。单源失败保留上一份快照。
- 更新工作流以 GITHUB_TOKEN 提交后，显式触发 pages.yml。机器人提交自身不会触发 push 工作流。无需另设长期 PAT。
- 将旁边的 API 项目导入 Vercel。GITHUB_TOKEN 仅配置在服务端。Settings → Domains 添加 api.dosbat.com，再按面板显示的 CNAME 目标在现有 DNS 控制台添加主机记录 api。根域和 www 继续指向已有 GitHub Pages。自定义域名不会保证所有运营商的访问质量。

## 数据口径

- 初始订阅快照来自人工核对的 Apple 公开页面，包含 16 条报价。自动采集范围为三款应用各 175 个 App Store 地区。地区和币种来自 Apple 的[订阅价格阈值](https://developer.apple.com/help/app-store-connect/reference/in-app-purchases-and-subscriptions/auto-renewable-subscription-price-increase-thresholds/)与[地区上架时间表](https://developer.apple.com/help/app-store-connect/reference/pricing-and-availability/app-store-pricing-and-availability-start-times-by-country-or-region/)，两表交叉补齐。遇到限流会保留旧记录，后续批次轮换地区顺序。跳转到其他商店、币种缺失、同名价格无法区分周期时跳过。两个同名价格相差 9 至 12.5 倍时，用较低值判定月付。比价仅在同批次基准可用时给出百分比。汇率为参考换算，金额以 Apple 实际结算为准。
- OpenRouter 价格为每百万 Token 的基础输入和输出价，各渠道附加费用和缓存价以供应商为准。
- KEV 展示 CISA 已知被利用漏洞及修复日期。版本查询在缺少 GitHub Release 时回退到稳定 Tag，并注明日期是 Tag 对应的提交日期。
- 状态失败用 unknown 表示。榜单回退时明确标注为新建仓库的总 Star 排序。CORS 约束浏览器跨域调用，接口仍属于公开数据。

品牌与旗帜图标随站点本地构建。来源为 [Lobe Icons](https://github.com/lobehub/lobe-icons)、[Devicon](https://github.com/devicons/devicon)、[Simple Icons](https://github.com/simple-icons/simple-icons) 和 [Flag Icons](https://github.com/lipis/flag-icons)。各项目许可文件随 SVG 一同保留。

今日简报及镜像连通性使用独立 API。新增 /api/briefing 与 /api/mirrors 需重新部署 Vercel 项目。镜像探测仅向预设地址发送 HEAD 请求，按国内镜像、海外与官方源、第三方代理分组。结果代表该 Vercel 探测点到源站的连通性和响应耗时。扩充来源后需要部署 Radar API 才会在生产环境显示新条目。EOL 倒计时按北京时间计算，Ollama 显存区间用于权重和短上下文的粗略参考。

在线 TCP 检测使用 `/api/network-tcp`，部署 API 后即可从网页检测本站与 API 的 TCP 443 端口。自定义域名、IP 与 TCP 端口通过本机命令检测。Ping 与路由追踪结果在浏览器解析，终端输出留在本地。

`tools/radar/briefing.cjs` 通过 GitHub Pages 工作流每小时第 12、42 分钟聚合资讯、行情、平台状态与安全公告。简报读取同域 `data/radar/briefing.json`，来源故障时尽可能沿用上次成功快照。贵金属与汇率标注日更，市场指数可能延迟。Pages 使用平台默认缓存。出口网络仅在访客点击后由 IP.SB 查询。

行情区的币种图标取自 CoinGecko 的市场数据接口，存放于 `source/data/radar/market-icons/` 并随站点部署。美元兑人民币复用已有国旗图标，贵金属和市场指数使用简写徽标。GRAM 的币种名称按 TON 官方媒体资料显示，保留「原 TON」提示。

简报先展示服务状态和运维快讯，其后是精简行情、GitHub 今日趋势、Gitee 今日热榜、Hacker News 热帖、V2EX 热门、Hugging Face 每日论文与官方工程动态。顶部按钮刷新整份简报快照。GitHub 显示累计 Star 和来源提供的当日增量。Gitee 采用带日期的官方榜单快照，原样显示来源的 Star 数，维护在 `source/data/radar/gitee-hot.json`。查看最新排行可使用卡片的官方榜单链接。官方工程动态默认展示五源去重列表，可按来源筛选。CISA KEV 与常用软件 EOL 汇总在「版本与生命周期」的运维与版本雷达，停服与协议预警在同栏的独立页签。Cron、RAID、CIDR 共享运维计算器，端口速查与镜像连通性各有入口。

Skill 排行通过 ClawHub 的公开 `/api/v1/skills` 采集每榜前 20 条。总榜按累计下载量，热门榜按收藏数，趋势榜使用平台趋势排序。明确关联品牌的项目复用站内图标，部分素材来自 Devicon 和 Simple Icons，其余项目显示首字母。中文简介维护在 `tools/radar/skills-zh.json`，榜单新条目待补译时可点名称查看项目原文。每日 Radar 工作流更新 `source/data/radar/skills.json`，单榜失败时保留上次快照并标注时间。

推送触发的发布会先运行工具审计，并保存 `dosbat-tools-audit` 成品。也可本地运行 `node tools/audit-tools.cjs http://127.0.0.1:4001/tools/ ../dosbat-tools-audit --strict`。运行前准备 Playwright Core 和 Chromium，可通过 `DOSBAT_PLAYWRIGHT_MODULE` 与 `DOSBAT_BROWSER_PATH` 指定已有安装。报告标记小于 1.5 KB 的主入口及大于 1 MB 的整页截图。检索目录的短文本作为复核项保留，工具页签按合并后页面的文本量复核。

镜像源标识另使用清华 TUNA 和 DaoCloud 的 GitHub 组织图标，以及中科大镜像站、npmmirror 和腾讯云官网的公开图标。GHFast 使用站内文字标记。

模型能力榜和微软补丁通过同一工作流更新。分别用 `node tools/radar/benchmarks.cjs` 和 `node tools/radar/patches.cjs` 单独刷新。SWE-bench 每个公开模型保留最佳 Verified 提交并标注代理框架。LiveBench 使用官方发布的套件权重计算综合分。微软补丁按版本筛选月度 B 更新，官方 KB 的已知问题可能已解决，具体状态以该 KB 为准。

硬件、免费平台和变更时间线分别维护在 `hardware.json`、`free-api.json` 和 `notices.json`。硬件速度根据带宽估算，OpenRouter 免费模型随模型快照刷新。DNS 查询直接从浏览器发送到公共解析服务。服务未返回 CORS 许可时，页面提供该查询的直接打开链接，并仅比较浏览器读到的应答。

命令行工具与开源替代方案使用 `toolbox.json`，每天从 GitHub 刷新。开源软件页优先使用 Vercel 的 `/api/project-stars` 短缓存数据。编程工具比较在 `ai-tools.json` 维护。域名快照在 `domains.json`，Porkbun API 与可读取的 Cloudflare 官价由工作流更新，其余注册商逐条核价并保留报价日期。未核实的价格显示待核价。

Cron 与 RAID 在浏览器直接计算。Cron 支持常用模板、时区选择和未来 5 或 10 次执行预览。

GitHub AI 榜支持按榜单周期（日/周/月飙升、近期新星、总 Star、近期最活跃、最多 Fork）、关键词和编程语言筛选。实时接口暂不可达或本地离线预览时，自动回退展示同域 `data/radar/briefing.json` 中最近一次采集的 GitHub 热门趋势快照。

榜单简介的人工译文位于 `source/data/radar/rank-zh.json`，按仓库名和原文匹配。没有现成译文时，支持 Translator API 的浏览器可在本地翻译英文简介，其他浏览器展示原文。

运维工具中的 IPv4 计算支持 CIDR 前缀和连续点分十进制掩码，`/31` 按 RFC 3021 的点对点链路处理。端口速查数据位于 `source/data/radar/ports.json`，按端口或服务名筛选，可直接查看暴露建议与加固提示。

Windows Server 的版本快照将主流支持、延长支持与扩展安全更新（ESU）分列。2016 LTSC 的 ESU 采用 [Microsoft Lifecycle](https://learn.microsoft.com/lifecycle/products/windows-server-2016) 所列太平洋时间日期；界面的阶段切换仍依据北京时间的日历日。ESU 是否适用取决于厂商资格与许可。

印尼区 App Store 的紧凑金额中，`ribu` 为千、`juta` 为百万，逗号是小数点。已知缺失数量级的低金额旧记录保留原值供核价，并退出排名与差价计算。新的有效采集结果会替换这些记录。
