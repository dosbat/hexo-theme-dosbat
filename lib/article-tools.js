'use strict';

// Match specific tasks before general topics. Never scan arbitrary code samples.
const tasks = [
  ['calc:raid', /\braid(?:\s*\d+)?\b|磁盘(?:冗余)?阵列/i],
  ['calc:chmod', /\bchmod\b|文件权限|目录权限|权限位|八进制权限|sftp.*权限/i],
  ['calc:cron', /\bcron(?:tab|job)?\b|定时任务|计划任务|定时执行/i],
  ['probe:ssl', /\b(?:ssl|tls|https)\b|网站证书|证书(?:续期|过期|到期|链|部署)|let.s encrypt/i],
  ['dev:minify', /\bjson(?:5)?\b|数据格式化|代码格式化/i],
  ['probe:dns', /\bdns\b|nslookup|域名解析/i],
  ['probe:ip', /geoip|IP\s*归属地/i],
  ['calc:cidr', /\b(?:cidr|ipv4|vlsm|dhcp|ip)\b|子网|网段|掩码|地址规划|网络规划|IP\s*地址|固定IP|静态路由/i],
  ['calc:transfer', /带宽|传输耗时|传输时间|限速|\bqos\b|上传与下载/i],
  ['elec:cctv', /视频监控|监控存储|录像容量|\bnvr\b/i],
  ['elec:signal', /4\s*[-~～–]\s*20\s*ma|0\s*[-~～–]\s*10\s*v|模拟量/i],
  ['elec:ups', /\bups\b|后备电源/i],
  ['elec:cable', /电缆|电线线径|电压降|载流量|电气施工/i],
  ['elec:power', /功率计算|三相电|低压柜|空开选型|电气施工/i],
  ['mod:ports', /端口映射|服务端口|端口号|端口速查|端口开放/i],
  ['dev:timestamp', /时间戳|时区转换/i],
  ['dev:jwt', /\bjwt\b/i],
  ['dev:encode', /base64|url编码|url解码/i]
];
const general = [
  ['dev:diff', /配置文件|配置案例|脚本|shell|参数配置|grafana|locale|nginx|交换机|设备初始配置/i],
  ['mod:ports', /未授权|安全基线|ssh|telnet|防火墙|端口|内网穿透/i],
  ['mod:net', /镜像源|加速器|yum|软件源|\brepo\b/i],
  ['lifecycle:eol', /centos|ubuntu|debian|生命周期|\beol\b/i]
];

module.exports = function articleTools({title,tags,description,configured},catalog) {
  const byId = new Map(catalog.map(tool=>[tool.id,tool]));
  function select(ids) {
    return [...new Set(ids)].map(id=>byId.get(id)).filter(Boolean).slice(0,2);
  }
  if (Array.isArray(configured)) {
    const tools = select(configured);
    return {tools,primary:tools[0]};
  }
  const match = (rules,text) => rules.filter(([,pattern])=>pattern.test(text)).map(([id])=>id);
  let ids = [...match(tasks,title), ...tags.flatMap(tag=>match(tasks,tag))];
  if (ids.includes('probe:ip') && !/子网|掩码|网段|cidr/i.test([title,...tags].join(' '))) {
    ids = ids.filter(id=>id!=='calc:cidr');
  }
  // Prefer strong evidence. Broad terms in summaries often describe incidental details.
  if (!ids.length) {
    const precise = /定时执行|定时任务|子网掩码|证书到期|文件权限|磁盘阵列|端口映射|传输耗时|JSON 格式化/ig;
    ids.push(...match(tasks,(description.match(precise)||[]).join(' ')));
  }
  const tools = select(ids);
  if (tools.length) return {tools,primary:tools[0]};
  return {tools:select(match(general,[title,...tags].join(' '))).slice(0,1)};
};
