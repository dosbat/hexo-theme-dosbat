'use strict';
const fs = require('node:fs');
const path = require('node:path');
const Hexo = require('hexo');
const root = path.resolve(__dirname, '..');
const args=process.argv.slice(2), option=name=>{const at=args.indexOf('--'+name);return at<0?undefined:args[at+1]};
const profile=option('profile')||'';
if(profile&&!/^[a-z0-9-]+$/.test(profile))throw Error('Invalid profile');
const base = path.join(root, '.demo'+(profile?'-'+profile:''));
const count=option('count')===undefined?10:Number(option('count'));
if(!Number.isInteger(count)||count<0||count>1000)throw Error('Count must be 0..1000');
// This tool owns only the generated .demo directories directly beneath the repository.
if(path.dirname(base)!==root||!/^\.demo(?:-[a-z0-9-]+)?$/.test(path.basename(base)))throw Error('Unsafe demo target');
fs.rmSync(base,{recursive:true,force:true});
const config = `title: dosbat 工程笔记\nauthor: dosbat\nlanguage: zh-CN\nurl: https://example.com\nroot: /\npermalink: posts/:title/\ntheme: dosbat\nper_page: 9\nindex_generator:\n  per_page: 9\narchive_generator:\n  per_page: 0\ncategory_generator:\n  per_page: 0\ntag_generator:\n  per_page: 0\nhighlight:\n  enable: true\n  line_number: true\n`;
function write(name, text) { const file = path.join(base, name); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); }
fs.mkdirSync(base, { recursive: true });
write('_config.yml', process.argv.includes('--subdir') ? config.replace('root: /\n', 'root: /kb/\n').replace('url: https://example.com\n', 'url: https://example.com/kb/\n') : config);
write('package.json', JSON.stringify({ name: 'dosbat-demo', private: true, hexo: {}, dependencies: Object.fromEntries(Object.entries(require('../package.json').devDependencies).filter(([name]) => name !== 'hexo')) }, null, 2));
const theme = path.join(base, 'themes/dosbat');
fs.mkdirSync(theme, { recursive: true });
for (const name of ['_config.yml', 'layout', 'scripts', 'source','lib','handbooks']) fs.cpSync(path.join(root, name), path.join(theme, name), { recursive: true });
const samples = [
  ['tcp', '定位 TCP 重传：从现象到验证', '网络', ['TCP', '抓包', '排障']],
  ['docker', 'Docker 磁盘占用排查与清理', '运维', ['Docker', '磁盘', '排障']],
  ['config', '为配置变更建立可回退的流程', '开发', ['配置', '变更']],
  ['dns', 'DNS 解析异常检查笔记', '网络', ['DNS', '排障']],
  ['nginx', 'Nginx 反向代理日志检查', '运维', ['Nginx', '日志']],
  ['vlan', 'VLAN 与 Trunk 连通性核对', '网络', ['VLAN', '配置']],
  ['motor', '变频器告警后的现场检查', '电气', ['电气', '设备']],
  ['git', 'Git 提交整理与变更追溯', '开发', ['Git', '变更']],
  ['notes', '让排障记录可以再次使用', '运维', ['排障', '复盘']],
  ['older', '历史记录：服务器日志轮转', '运维', ['日志', 'Linux']]
];
while(samples.length<count){const i=samples.length;samples.push(['scale-'+i,'规模验证文章 '+i,'开发',['规模','开发']]);}
samples.slice(0,count).forEach(([slug, title, category, tags], i) => {
 const series={dns:0,vlan:1,tcp:2};
 const fields=Object.prototype.hasOwnProperty.call(series,slug)?'series: 网络排障\nseries_order: '+series[slug]+'\n':'';
 write('source/_posts/' + slug + '.md', `---\ntitle: ${title}\ndate: ${i === 9 ? '2025-10-01' : '2026-11-' + String(28 - i%28).padStart(2, '0')} 09:00:00\nupdated: 2026-12-02 09:00:00\ncategories: ${category}\ntags: ${JSON.stringify(tags)}\n${fields}${slug==='tcp'?'related: [git, dns]\n':''}description: 从环境、现象到验证，保留可以复用的工程经验。\n---\n## 现象与环境\n这篇文章由真实 Markdown 生成。检查环境与影响范围，记录问题出现的时间。\n\n## 排查过程\n1. 观察现象。\n2. 收集证据。\n3. 验证假设。\n\n### 只读检查\n\n\x60\x60\x60bash\ndate -Is\nuname -a\n\x60\x60\x60\n\n## 结果与复盘\n| 检查项 | 结果 |\n| --- | --- |\n| 环境 | 已确认 |\n| 证据 | 已记录 |\n\n> 示例内容用于主题验证。\n`);
 if(slug==='tcp'){const columns=Array.from({length:12},(_,i)=>'字段'+(i+1));const long='\n## 长代码与宽表格\n\n\x60\x60\x60text\n'+Array.from({length:120},(_,i)=>'line-'+i+' '+(i===0?'x'.repeat(600):'日志内容')).join('\n')+'\n\x60\x60\x60\n\n| '+columns.join(' | ')+' |\n| '+columns.map(()=>'---').join(' | ')+' |\n| '+columns.map(()=> '较长的表格内容').join(' | ')+' |\n';fs.appendFileSync(path.join(base,'source/_posts/tcp.md'),long);}
});
if(count>0)[['linux', 'Linux 服务器基线配置清单', '运维'], ['electric', '二次回路编号规范', '电气'], ['handover', '值班交接手册', '规范']].forEach(([slug, title, group], i) => write('source/docs/' + slug + '.md', `---\ntitle: ${title}\ndate: 2026-11-20 09:00:00\ndoc: true\ndoc_id: ${slug}\n${slug==='handover'?'doc_parent: linux\n':''}doc_group: ${group}\ndoc_order: ${i}\ndescription: 长期维护与反复查阅的工程文档。\n---\n## 适用范围\n说明适用环境与前置条件。\n\n## 操作清单\n- 保留现场记录。\n- 完成检查与验证。\n`));
if(count>3)write('source/series/network/index.md','---\ntitle: 网络排障\nlayout: series\nseries: 网络排障\ndate: 2026-01-01\n---\n');
if(profile==='config')write('_config.dosbat.yml','brand: custom-brand\nrecent_posts: 2\nfeatured_docs: 0\ntag_cloud_limit: 0\nhero:\n  hot_tags: 0\nmotd:\n  host: custom.example\n  command: CAT CUSTOM.STATUS\n  author: false\n  category: false\n  fields: [posts, latest]\n  login: false\n  tail: false\nsearch:\n  timeout_ms: 500\n  max_results: 7\n  cache: false\n');
if(profile==='subdir')write('_config.dosbat.yml','toolbox:\n  enable: true\n');
if(profile==='disabled')write('_config.dosbat.yml','hero:\n  enable: false\nsearch:\n  enable: false\ntoc:\n  enable: false\n');
write('source/about/index.md', '---\ntitle: 关于 dosbat\ndate: 2026-12-02 09:00:00\n---\n## 工程师的个人知识库\n把经验留下，让知识可查。\n');
async function build() {
  const hexo = new Hexo(base, { silent: false });
  let errors=0;const logError=hexo.log.error.bind(hexo.log);hexo.log.error=(...args)=>{errors++;return logError(...args)};
  try {
    await hexo.init();
    await hexo.call('generate', { force: true });
    if(errors)throw Error('Hexo reported '+errors+' build errors');
    for(const filename of ['posts/tcp/index.html','index.html']){const file=path.join(base,'public',filename);if(fs.existsSync(file)){const html=fs.readFileSync(file,'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'');write('public/qa/nojs-'+(filename.startsWith('posts')?'post':'home')+'.html',html);}}
    const homePath=path.join(base,'public/index.html');if(fs.existsSync(homePath)){const home=fs.readFileSync(homePath,'utf8');write('public/qa/search-failure.html',home.replace(/data-search-url="[^"]*"/,'data-search-url="/qa/retry-search.json"').replace(/data-search-version="[^"]*"/,'data-search-version="qa-retry"'));}
    console.log('Demo generated at ' + path.join(base, 'public'));
    if (process.argv.includes('--serve')) await hexo.call('server', { port: 4000 });
  } finally { if (!process.argv.includes('--serve')) await hexo.exit(); }
}
build().catch(error => { console.error(error); process.exitCode = 1; });
