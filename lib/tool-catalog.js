'use strict';
const megaTools = [
  ['今日简报','tools/brief/','brief','btc eth sol 行情 公告 新闻 状态 简报','服务状态、热榜与工程动态速递','file','blue',''],
  ['运维计算器','tools/calc/','calc','cron raid cidr chmod 传输 耗时 子网 掩码 网络排障','Cron / RAID / CIDR 子网 / Chmod / 传输耗时','calc','emerald',''],
  ['站长网络探测','tools/probe/','probe','whois ip dns ping traceroute 路由 http 测速 网页源码 cdn ssl 证书 子域名 bgp asn 邮件 spf dmarc ptr mac 网工','Whois / IP / DNS / Ping / CDN / SSL / BGP / MAC','radar','violet','NEW'],
  ['编码与开发','tools/dev/','dev','base64 url unicode html hex json 格式化 压缩 时间戳 aes 加密 随机密码 违禁词 jwt 汇率 翻译 节假日 短链 二维码 diff robots.txt','编解码 / 密码 / 汇率 / 翻译 / 节假日 / 短链 / Diff','code','orange','NEW'],
  ['电气与电工','tools/electric/','electric','电工 电气 功率 电流 空开 电缆 线径 压降 ups 蓄电池 监控 存储 poe 4-20ma 电阻 欧姆 电机 电容 光伏 辐照','空开 / 电缆压降 / UPS / 监控 PoE / 4-20mA / 电阻 / 光伏 API','bolt','amber','NEW'],
  ['财税与财务','tools/finance/','finance','税金 税率 增值税 发票 价税分离 劳务报酬 个税 所得税 人民币大写 工资 五险一金 年终奖 房贷 月供 复利 定投','税金税率 / 劳务报酬个税 / 人民币大写 / 工资年终奖 / 房贷复利','calc','emerald','NEW'],
  ['AI 与模型','tools/ai/','ai','llm api ollama 模型 github skill clawhub 榜单','大模型能力榜、本地规格与 API 价格','sparkles','purple',''],
  ['全球比价','tools/deals/','deals','域名 云额度 chatgpt claude 价格 比价','多币种换算、云主机与域名比价','globe','amber',''],
  ['端口速查','tools/ports/','ports','port tcp udp redis ss 端口 3306 6379','常见 TCP/UDP 与敏感端口检索','plug','rose',''],
  ['镜像连通性','tools/net/','net','http https mirror ubuntu debian alpine docker npm pypi maven 镜像源 响应耗时 测速','镜像源 HTTP 探测与换源配置','gauge','indigo',''],
  ['版本与生命周期','tools/lifecycle/','lifecycle','eol windows ubuntu linux 补丁 生命周期','OS / K8s / DB 主流版本 EOL 速查','calendar-clock','teal',''],
  ['效率与实用 API','tools/util/','util','cve osv 漏洞 npm pypi github 天气 aqi 空气 日出日落 dnsbl 黑名单 国家区号 词典 维基 行情 一言','CVE / 包版本 / 天气 AQI / 日出 / GitHub / DNSBL / 行情','sparkles','cyan','NEW']
];
const probeSubTools = [
  ['probe:whois','Whois 域名查询','tools/probe/?view=whois','whois rdap 域名 注册商 到期','免费 RDAP 域名注册商与到期时间查询','globe','violet',''],
  ['probe:whois-batch','Whois 实时批量查询','tools/probe/?view=whois-batch','whois batch 批量 域名 csv','多域名并发批量查询与 CSV 导出','list','violet','NEW'],
  ['probe:ip','IP 查询','tools/probe/?view=ip','ip 归属地 asn isp geoip','本机/指定 IP 归属地、ASN 与 ISP 详情','radar','cyan',''],
  ['probe:ip-batch','IP 实时批量查询','tools/probe/?view=ip-batch','ip batch 批量 归属地 csv','批量查询多个 IP 信息并导出 CSV','layers','cyan','NEW'],
  ['probe:http','HTTP 状态查询','tools/probe/?view=http','http status header 响应头 状态码 globalping','探测状态码、耗时与响应头信息','activity','blue',''],
  ['probe:http-batch','HTTP 状态批量查询','tools/probe/?view=http-batch','http batch 批量 url 状态码 csv','批量检测多个 URL 响应状态与导出','bolt','blue','NEW'],
  ['probe:dns','DNS 查询','tools/probe/?view=dns','dns doh a aaaa mx txt ns cname cloudflare','Cloudflare DoH 实时解析 A/AAAA/MX/TXT/NS','search','indigo',''],
  ['probe:ping','Ping 多地检测','tools/probe/?view=ping','ping 延迟 丢包 全球 多线 节点 globalping','全球多线节点延迟与丢包率实时检测','gauge','emerald','HOT'],
  ['probe:traceroute','路由追踪','tools/probe/?view=traceroute','traceroute mtr 路由 跃点 路径','逐跳追踪域名或 IP 的网络通行路径','network','teal',''],
  ['probe:speedtest','网站速度测试','tools/probe/?view=speedtest','speedtest 测速 dns tcp tls ttfb','多地 DNS/TCP/TLS/TTFB 耗时可视化分解','clock','amber',''],
  ['probe:cdn','CDN 厂商检测','tools/probe/?view=cdn','cdn cloudflare fastly akamai 阿里云 腾讯云 厂商 节点','多地解析与响应头指纹识别主流 CDN 厂商','server','purple','NEW'],
  ['probe:ssl','SSL 证书查询','tools/probe/?view=ssl','ssl tls https 证书 有效期 签发机构 san 加密套件','实时检测 HTTPS 证书链、协议、到期倒计时与 CT 记录','check','emerald','NEW'],
  ['probe:subdomain','子域名查询','tools/probe/?view=subdomain','subdomain 子域名 资产 发现 certspotter hackertarget','聚合 CT 日志与公开 DNS 枚举目标子域名并导出 CSV','layers','blue','NEW'],
  ['probe:bgp','BGP / ASN 路由查询','tools/probe/?view=bgp','bgp asn 前缀 prefix ripestat 网工 自治系统 whois','RIPEstat 公共 API 查询 ASN、BGP 宣告前缀与网段归属','network','indigo','NEW'],
  ['probe:mailsec','邮件安全 DNS 体检','tools/probe/?view=mailsec','spf dmarc mx caa 邮件 安全 dns 体检 评分','Cloudflare DoH 一次检测 MX/SPF/DMARC/CAA 并打分','check','emerald','NEW'],
  ['probe:rdns','PTR 反向解析','tools/probe/?view=rdns','ptr rdns 反向解析 in-addr.arpa ip6.arpa 归属','自动生成反向域并交叉验证 PTR 主机名与 BGP ASN','radar','cyan','NEW'],
  ['probe:mac','MAC 厂商与格式转换','tools/probe/?view=mac','mac oui 厂商 cisco 思科 华为 h3c eui-64 网工','主流交换机 OUI 厂商识别、思科/华为格式互转与 EUI-64','server','amber','NEW'],
  ['probe:source','查看网页源代码','tools/probe/?view=source','source html 源码 markdown jina 抓取 网页源代码','支持原始 HTML 源码抓取与 Jina Reader 完整正文提取','file-code','rose','']
];
const devSubTools = [
  ['dev:encode','Base64 / 编码转换','tools/dev/?view=encode','unicode base64 url html hex 编码 解码','Unicode / Base64 / URL / HTML / Hex 互转','code','orange',''],
  ['dev:minify','JSON / 代码格式化','tools/dev/?view=minify','json js css html 压缩 格式化 美化','JSON / JS / CSS / HTML 美化与压缩','file-code','amber',''],
  ['dev:timestamp','Unix 时间戳','tools/dev/?view=timestamp','unix timestamp 时间戳 日期 时区 秒 毫秒','实时时钟 + 秒/毫秒与多时区日期互转','clock','emerald',''],
  ['dev:crypto','对称加密与哈希','tools/dev/?view=crypto','aes hmac sha256 crypto 加密 解密 哈希','AES-GCM 本地加解密与 SHA / HMAC 摘要','settings','rose',''],
  ['dev:password','随机密码生成器','tools/dev/?view=password','password 密码 随机 强密码 熵值 生成器','浏览器 CSPRNG 生成强密码、批量导出与强度评估','wrench','violet','NEW'],
  ['dev:sensitive','违禁词查询','tools/dev/?view=sensitive','违禁词 敏感词 极限词 广告法 合规 检测','本地识别广告法极限词、诱导词与高危表述并高亮提示','info','rose','NEW'],
  ['dev:jwt','JWT 令牌解析','tools/dev/?view=jwt','jwt token header payload base64 过期 校验','本地解码 JWT Header/Payload 并检查过期时间','tag','indigo','NEW'],
  ['dev:fx','实时汇率换算','tools/dev/?view=fx','汇率 换算 美元 人民币 欧元 日元 fx currency','Open ExchangeRate 实时多币种汇率换算表','globe','emerald','NEW'],
  ['dev:translate','中英多语翻译','tools/dev/?view=translate','翻译 translate 英语 中文 日语 日志 文档','MyMemory 免费公共 API，快速翻译报错日志与文档','sparkles','blue','NEW'],
  ['dev:holiday','节假日与工期计算','tools/dev/?view=holiday','节假日 调休 补班 工作日 工期 排期 日历','中国法定节假日与调休补班查询 + 实际工作日计算','calendar-clock','teal','NEW'],
  ['dev:shorturl','短链与二维码','tools/dev/?view=shorturl','短链接 shorturl is.gd 二维码 qrcode wifi','is.gd 免费永久短链 + QRServer 高清 PNG 二维码生成','bolt','amber','NEW'],
  ['dev:diff','配置与文本对比','tools/dev/?view=diff','diff 对比 配置 nginx 交换机 差异','本地逐行对比 Nginx/交换机配置变更差异','list','violet','NEW'],
  ['dev:robots','robots.txt 生成','tools/dev/?view=robots','robots.txt seo 蜘蛛 爬虫 生成器','可视化勾选常见蜘蛛与路径规则生成','scroll','blue','']
];
const utilSubTools = [
  ['util:cve','CVE / 开源漏洞查询','tools/util/?view=cve','cve ghsa osv 漏洞 安全 补丁 npm pypi go','Google OSV.dev 免费检索 CVE/GHSA 与开源包漏洞','info','rose','NEW'],
  ['util:pkg','开源包与版本速查','tools/util/?view=pkg','npm pypi github release 包 版本 依赖','直连 npm / PyPI / GitHub Releases 查最新版本与协议','box','blue','NEW'],
  ['util:dnsbl','DNSBL IP 黑名单检测','tools/util/?view=dnsbl','dnsbl rbl spamhaus 黑名单 邮件 信誉 ip','DoH 并行检测五大反垃圾黑名单，排查发信拒收','radar','violet','NEW'],
  ['util:weather','全球城市天气预报','tools/util/?view=weather','weather 天气 气温 降雨 预报 open-meteo','Open-Meteo 实时天气与未来 7 天温度/降水预报','sun','amber','NEW'],
  ['util:country','国家区号与货币速查','tools/util/?view=country','country 国家 区号 国际电话 货币 时区 首都','REST Countries 查国际区号、货币、时区与首都','globe','emerald','NEW'],
  ['util:dict','英文技术词典与发音','tools/util/?view=dict','dictionary 词典 英文 音标 发音 例句 rfc','Free Dictionary 查英文技术词汇音标、发音与例句','book','indigo','NEW'],
  ['util:wiki','维基百科概念速查','tools/util/?view=wiki','wikipedia 维基百科 概念 摘要 bgp k8s','Wikimedia REST 接口免登录速查中英文词条摘要','search','teal','NEW'],
  ['util:crypto','加密货币实时行情','tools/util/?view=crypto','crypto btc eth sol 行情 币价 coingecko','CoinGecko 实时美元/人民币报价与 24h 涨跌幅','activity','orange','NEW'],
  ['util:aqi','空气质量与 UV 监测','tools/util/?view=aqi','aqi pm2.5 pm10 空气质量 紫外线 uv open-meteo','Open-Meteo 实时 US/EU AQI、PM2.5 与 UV 指数','sun','emerald','NEW'],
  ['util:sun','日出日落与光控排程','tools/util/?view=sun','sunrise sunset 日出 日落 昼长 路灯 光控','精确 7 日日出日落与昼长，辅助路灯/监控光控校准','clock','amber','NEW'],
  ['util:ghuser','GitHub 开发者画像','tools/util/?view=ghuser','github user 仓库 star 开源 画像 api','免登录查 GitHub 开发者/组织概览与 Top Star 仓库','code','indigo','NEW'],
  ['util:hitokoto','每日一言与随机语录','tools/util/?view=hitokoto','hitokoto 一言 语录 诗词 签名 motd','Hitokoto 免费随机短句语录，支持按分类刷新','sparkles','purple','NEW']
];
const electricSubTools = [
  ['elec:power','单三相功率与空开选型','tools/electric/?view=power','电工 功率 电流 空开 断路器 接触器 380v 220v','计算单/三相工作电流并推荐 C/D 型空开与接触器','bolt','amber','NEW'],
  ['elec:cable','电缆线径与压降核算','tools/electric/?view=cable','电缆 线径 载流量 压降 铜芯 铝芯 gb50054','按 GB 50054 5% 压降红线核算国标电缆截面积','activity','orange','NEW'],
  ['elec:ups','UPS 蓄电池后备时长','tools/electric/?view=ups','ups 蓄电池 机房 后备时间 kva ah 192v','按负载与电池容量估算机房 UPS 满载/半载续航','server','blue','NEW'],
  ['elec:cctv','弱电监控存储与 PoE','tools/electric/?view=cctv','弱电 监控 录像 存储 raid5 poe 摄像头 码率','核算多路 H.265/H.264 录像 TB、盘位与 PoE 供电','network','violet','NEW'],
  ['elec:signal','4-20mA / 0-10V 模拟量','tools/electric/?view=signal','4-20ma 0-10v plc 模拟量 西门子 27648 传感器','工程量与西门子/三菱 PLC 原始 ADC 码值双向换算','gauge','emerald','NEW'],
  ['elec:resistor','电阻解码与欧姆定律','tools/electric/?view=resistor','贴片电阻 smd eia-96 色环 欧姆定律 u i r p','贴片丝印/EIA-96 阻值解码 + U/I/R/P 欧姆求解','calc','rose','NEW'],
  ['elec:motor','电机启动与电容补偿','tools/electric/?view=motor','电机 星三角 无功补偿 电容 kvar 变压器 负载率','核算星三角启动电流、电容补偿 kVar 与变压器负载率','settings','indigo','NEW'],
  ['elec:solar','全球光伏辐照发电 API','tools/electric/?view=solar','光伏 太阳能 辐照度 发电量 kwh open-meteo api','Open-Meteo 实时太阳能辐照 API 估算 7 日发电量','sun','teal','NEW']
];
const financeSubTools = [
  ['fin:vat','税金税率计算器','tools/finance/','税金 税率 增值税 价税分离 含税 不含税 发票 城建税 附加税','含税/不含税双向价税分离、附加税减半与发票大写联动','calc','emerald','HOT'],
  ['fin:labor','个人劳务报酬所得税','tools/finance/?view=labor','劳务报酬 个人所得税 预扣 税前 税后 反推 兼职 外包','支持税前算税后与税后反推税前，三级超额累进精准核算','file','amber','HOT'],
  ['fin:rmb','人民币大写转换器','tools/finance/?view=rmb','人民币 大写 金额 财务 支票 发票 合同 数字转中文','符合银行票据规范的财务中文大写、千分位与合同写法一键复制','tag','blue','HOT'],
  ['fin:salary','工资个税与五险一金','tools/finance/?view=salary','工资 个税 五险一金 社保 公积金 累计预扣 专项附加扣除','新个税 7 级累计预扣法，逐月展开 1–12 月个税与到手工资','activity','indigo','NEW'],
  ['fin:bonus','年终奖个税与避坑测算','tools/finance/?view=bonus','年终奖 一次性奖金 单独计税 合并计税 盲区 临界点','自动对比单独/合并计税优劣，预警 6 大年终奖盲区','sparkles','rose','NEW'],
  ['fin:loan','房贷 / 商贷月供对比','tools/finance/?view=loan','房贷 商贷 公积金 lpr 等额本息 等额本金 月供 利息','同屏对比等额本息与等额本金总利息、月供递减与还款拆解','layers','violet','NEW'],
  ['fin:compound','复利定投收益测算','tools/finance/?view=compound','复利 定投 理财 存款 收益率 72法则 年化 资产增长','按月复利测算初始本金 + 每月定投增长曲线与翻倍年限','gauge','teal','NEW']
];


const groups = [
  ['network','网络','network','blue'], ['ops','运维','terminal','emerald'],
  ['dev','开发','code','violet'], ['electric','电气','bolt','amber'],
  ['finance','财务','calc','rose'], ['resources','资源','book','indigo']
];
const extras = {
  calc: [['cidr','CIDR 子网计算器','cidr 子网 掩码 子网掩码 网段 子网划分 ip地址计算 ipv4','计算网络地址、广播地址、子网掩码和可用主机范围'],
   ['cron','Cron 表达式解析','cron crontab 定时任务 计划任务','预览定时任务的执行时间'],
   ['raid','RAID 容量计算器','raid 磁盘阵列 容量','估算磁盘阵列容量与容错能力'],
   ['chmod','Chmod 权限计算器','chmod 文件权限 linux 权限','转换文件权限和八进制数值'],
   ['transfer','传输耗时计算器','传输时间 带宽 网速 下载时间','按文件大小和带宽估算传输时间']
],
  lifecycle: [
    ['systems','系统版本','os linux windows','查询主流操作系统版本'],
    ['eol','EOL 倒计时','生命周期 到期','查看系统维护截止日期'],
    ['patches','微软补丁日','windows 更新','查看每月补丁发布时间'],
    ['ops','运维与版本雷达','更新 发布','跟踪软件发布与运维动态'],
    ['notices','停服与协议预警','停服 通知','查看服务变更和协议停用公告']
  ],
  ai: [
    ['rank','GitHub AI 榜','github 趋势','跟踪热门开源 AI 项目'],
    ['models','模型 API 价格与额度','llm token','对比模型调用成本与免费额度'],
    ['benchmarks','模型能力榜','评测 排名','查看不同模型的评测表现'],
    ['local-models','本地模型与 Ollama','本地部署 显存','查看模型规格与本地运行要求'],
    ['ai-tools','AI 编程工具','代码 编辑器','查找 AI 编程助手与开发工具'],
    ['skills','Skill 热门榜','技能 agent','浏览热门智能体技能']
  ],
  deals: [
    ['prices','全球订阅比价','价格 chatgpt','对比不同地区的订阅价格'],
    ['cloud','免费云额度','云服务 云主机','查询云平台免费资源'],
    ['domains','域名注册与续费','域名 比价','比较域名首年与续费成本'],
    ['hardware','本地推理硬件','显卡 gpu','查看本地推理的硬件选项']
  ]
};
const sections = {probe:'network',ports:'network',calc:'ops',net:'ops',lifecycle:'ops',dev:'dev',electric:'electric',finance:'finance',brief:'resources',util:'resources',ai:'resources',deals:'resources'};
const rows = [...probeSubTools,...devSubTools,...electricSubTools,...financeSubTools,...utilSubTools];
for (const [section,entries] of Object.entries(extras)) {
  const module = megaTools.find(row=>row[2]===section);
  for (const [view,title,keywords,desc] of entries)
    rows.push([section+':'+view,title,module[1]+'?view='+view,keywords,desc,module[5]]);
}
for (const [name,path,key,keywords,desc,icon] of megaTools) {
  if (['brief','net','ports'].includes(key)) rows.push(['mod:'+key,name,path,keywords,desc,icon]);
}
const singles = {brief:'briefing',net:'mirrors',ports:'ports'};
const categoryOverrides = {
  'calc:cidr':'network', 'util:dnsbl':'network', 'util:cve':'ops', 'util:pkg':'dev',
  'dev:fx':'finance', 'dev:holiday':'resources', 'dev:translate':'resources',
  'util:crypto':'finance', 'probe:source':'dev'
};
const directory = rows.map(([id,title,path,keywords,desc,icon])=>{
  const section = path.split('/')[1];
  const view = path.split('?view=')[1] || singles[section] || 'vat';
  const group = categoryOverrides[id] || sections[section];
  return {id,title,path,keywords,desc,icon,section,view,group};
});
function available(pages) {
  const keys=new Set(pages.filter(p=>p.layout==='radar').map(p=>p.radar_section));
  return directory.filter(item=>keys.has(item.section));
}
const moduleEntries=megaTools.map(([title,path,section,keywords,desc,icon])=>({id:'module:'+section,title,path,section,keywords,desc,icon}));
const navigationGroups = require('./tool-navigation.json');
function validateNavigation() {
  const ids = new Set([...directory, ...moduleEntries].map(item => item.id));
  for (const group of navigationGroups) {
    for (const id of group.ids) {
      if (!ids.has(id)) throw new Error('Unknown tool ID in navigation group '+group.id+': '+id);
    }
  }
}
function navigation(pages){
  const availableTools=available(pages);
  const sections=new Set(availableTools.map(t=>t.section));
  const byId=new Map([...availableTools,...moduleEntries.filter(t=>sections.has(t.section))].map(t=>[t.id,t]));
  return navigationGroups.map(group=>({...group,items:group.ids.map(id=>byId.get(id)).filter(Boolean).map(t=>[t.title,t.path,t.section,t.keywords,t.desc,t.icon])})).filter(group=>group.items.length);
}
module.exports = {groups,available,megaTools,navigation,validateNavigation};

