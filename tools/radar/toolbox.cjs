const { getJson, previous, save, run } = require('./shared.cjs');

const catalog = [
  ['cli','grep','ripgrep','BurntSushi/ripgrep','Rust','递归搜索，默认遵循 Git 忽略规则'],
  ['cli','ls','eza','eza-community/eza','Rust','表格、树状目录和 Git 状态'],
  ['cli','cat','bat','sharkdp/bat','Rust','行号、语法高亮和分页'],
  ['cli','cd','zoxide','ajeetdsouza/zoxide','Rust','按目录访问频率快速跳转'],
  ['cli','top','btop','aristocratos/btop','C++','交互式进程、磁盘和资源图'],
  ['cli','find','fd','sharkdp/fd','Rust','简化递归文件查找'],
  ['cli','du','dust','bootandy/dust','Rust','按容量可视化目录占用'],
  ['cli','tail','Tailspin','bensadeh/tailspin','Rust','实时查看日志并高亮常见字段'],
  ['cli','dig','doggo','mr-karan/doggo','Go','可读的 DNS 查询输出和 DoH 支持'],
  ['apps','TeamViewer','RustDesk','rustdesk/rustdesk','','远程桌面，可自托管中继'],
  ['apps','Notion','AFFiNE','toeverything/AFFiNE','','文档、白板和本地优先工作区'],
  ['apps','Notion','AppFlowy','AppFlowy-IO/AppFlowy','','文档与项目管理，可自托管'],
  ['apps','Postman','Bruno','usebruno/bruno','','本地保存 API 集合，适合 Git 管理'],
  ['apps','Navicat','DBeaver Community','dbeaver/dbeaver','','通用数据库客户端，社区版支持多种数据库']
];
const headers = { Accept:'application/vnd.github+json' };
if (process.env.GITHUB_TOKEN) headers.Authorization = 'Bearer ' + process.env.GITHUB_TOKEN;
const origin = 'https://api.github.com/repos/';

async function collect([group,replaces,name,repo,language,summary],old,at) {
  const prior = old.find(item => item.repo === repo);
  const base = {group,replaces,name,repo,language,summary};
  const tasks = [getJson(origin+repo,{headers})];
  if (group==='cli') tasks.push(getJson(origin+repo+'/releases/latest',{headers}));
  const [info,release] = await Promise.allSettled(tasks);
  const [metadata,latest] = [info?.value,release?.value];
  if (!metadata) console.warn('Could not refresh ' + repo);
  return {...prior,...base,
    stars:metadata?.stargazers_count ?? prior?.stars ?? null,
    checkedAt:metadata ? at : prior?.checkedAt ?? null,
    version:latest?.tag_name ?? prior?.version ?? null,
    releaseUrl:latest?.html_url ?? prior?.releaseUrl ?? null};
}

run(async()=>{
  const old = (await previous('toolbox.json')).items || [];
  const at = new Date().toISOString();
  const items = [];
  for (let index=0;index<catalog.length;index+=5) {
    items.push(...await Promise.all(catalog.slice(index,index+5).map(row=>collect(row,old,at))));
  }
  if (!items.some(row=>row.checkedAt===at)) throw Error('GitHub repository data unavailable');
  await save('toolbox.json',{at,items});
});
