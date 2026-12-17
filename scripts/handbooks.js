'use strict';
const fs=require('node:fs'),path=require('node:path');

let cachedManualSvgs;
function manualSvgSet() {
  if (cachedManualSvgs) return cachedManualSvgs;
  const dir = path.join(hexo.theme_dir, 'source', 'manual-assets');
  try {
    cachedManualSvgs = new Set(fs.readdirSync(dir).filter(f => f.endsWith('.svg')).map(f => f.slice(0, -4)));
  } catch {
    cachedManualSvgs = new Set();
  }
  return cachedManualSvgs;
}

const entryLogoAliases = {
  'gemma4': 'data/radar/brands/googlegemini.svg',
  'pip': 'data/radar/brands/pypi.svg',
  'package.json': 'manual-assets/npm.svg',
  'dotnet-cli': 'manual-assets/csharp.svg',
  'htmx': 'manual-assets/html.svg',
  'html-char': 'manual-assets/html.svg',
  'feds': 'manual-assets/javascript.svg',
  'vimium': 'manual-assets/vim.svg'
};

const entryFallbackIcons = {
  'ai-tools': ['sparkles', 'purple'],
  'cisco-devices': ['network', 'cyan'],
  'huawei-devices': ['network', 'cyan'],
  'ports': ['plug', 'rose'],
  'http-status-code': ['globe', 'blue'],
  'apt': ['box', 'amber'],
  'yum': ['box', 'amber'],
  'pacman': ['box', 'amber'],
  'sdkman': ['box', 'amber'],
  '7zip': ['archive', 'amber'],
  'zip': ['archive', 'amber'],
  'iso-3166-1': ['globe', 'teal'],
  'iso-639-1': ['globe', 'teal'],
  'mime': ['file-code', 'indigo'],
  'ascii-code': ['code', 'blue'],
  'symbol-code': ['code', 'blue'],
  'aspect-ratio': ['layers', 'indigo'],
  'resolutions': ['layers', 'indigo']
};

hexo.extend.helper.register('ds_handbook_entry_logo', function(handbook, item) {
  if (handbook === 'linux') return { type: 'icon', icon: 'terminal', tone: 'emerald' };
  const slug = String(item?.slug || '');
  if (manualSvgSet().has(slug)) return { type: 'img', src: 'manual-assets/' + slug + '.svg' };
  if (Object.hasOwn(entryLogoAliases, slug)) return { type: 'img', src: entryLogoAliases[slug] };
  if (Object.hasOwn(entryFallbackIcons, slug)) {
    const [icon, tone] = entryFallbackIcons[slug];
    return { type: 'icon', icon, tone };
  }
  const group = String(item?.group || '');
  if (/AI/i.test(group)) return { type: 'icon', icon: 'sparkles', tone: 'purple' };
  if (/网络/.test(group)) return { type: 'icon', icon: 'network', tone: 'cyan' };
  if (/命令行|Linux|Shell/i.test(group)) return { type: 'icon', icon: 'terminal', tone: 'emerald' };
  if (/包管理/.test(group)) return { type: 'icon', icon: 'box', tone: 'amber' };
  if (/键盘|快捷键/.test(group)) return { type: 'icon', icon: 'layers', tone: 'indigo' };
  return { type: 'icon', icon: 'file-code', tone: 'blue' };
});

const linuxTopics = [
  ['文件与目录', 'folder', ['ls', 'cp', 'mv', 'mkdir', 'stat']],
  ['文本处理', 'file', ['cat', 'grep', 'sed', 'awk', 'less']],
  ['进程与系统', 'server', ['ps', 'top', 'systemctl', 'uname', 'uptime']],
  ['磁盘与文件系统', 'server', ['df', 'du', 'lsblk', 'fdisk', 'blkid']],
  ['文件传输', 'share', ['curl', 'wget', 'scp', 'rsync', 'sftp']],
  ['网络诊断', 'network', ['ip', 'ss', 'ping', 'dig', 'traceroute']],
  ['设备与挂载', 'layers', ['mount', 'umount', 'lspci', 'lsusb', 'lsmod']],
  ['归档与压缩', 'archive', ['tar', 'gzip', 'xz', 'zip', 'unzip']],
  ['权限与账户', 'terminal', ['chmod', 'chown', 'sudo', 'id', 'passwd']]
];
const linuxQuickCommands = ['ls','grep','find','tar','ssh','curl','systemctl','df','ss','chmod'];

function linuxOverview(items) {
  const bySlug = new Map(items.map(item => [item.slug, item]));
  const resolve = slugs => slugs.map(slug => bySlug.get(slug)).filter(Boolean);
  return {
    topics: linuxTopics.map(([title, icon, slugs]) => ({ title, icon, commands: resolve(slugs) })),
    quick: resolve(linuxQuickCommands)
  };
}

hexo.extend.generator.register('dosbat-handbooks',function(){
 const result=[];
 for(const kind of ['linux','technical']){
   const items=require(path.join(hexo.theme_dir,'handbooks',kind+'.json'));
   const root=hexo.config.root||'/';
   const scoped=items.map(item=>({...item,content:item.content.replace(/(href|src)="\/(manuals|manual-assets)\//g,(_,attr,section)=>attr+'="'+root+section+'/')}));
   const title=kind==='linux'?'Linux 手册':'技术手册';
   const minutes=Math.ceil(items.reduce((sum,item)=>sum+item.content.replace(/<[^>]+>|\s/g,"").length,0)/450);
   const meta=items.map(({content,...item})=>item);
   const groups=new Map();
   for(const {group,slug,title} of meta){
     if(!groups.has(group))groups.set(group,[]);
     groups.get(group).push({slug,title});
   }
   result.push({path:'manuals/'+kind+'/index.html',layout:'handbook-index',data:{title,handbook:kind,handbook_items:meta,minutes,linux_overview:kind==='linux'?linuxOverview(meta):null}});
   scoped.forEach(item=>result.push({path:'manuals/'+kind+'/'+item.slug+'/index.html',layout:'handbook-reading',data:{...item,title:item.title,handbook:kind,handbook_title:title,handbook_groups:[...groups]}}));
 }
 return result;
});
