'use strict';
const path=require('node:path');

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
   const meta=items.map(({content,...item})=>item);
   const groups=new Map();
   for(const {group,slug,title} of meta){
     if(!groups.has(group))groups.set(group,[]);
     groups.get(group).push({slug,title});
   }
   result.push({path:'manuals/'+kind+'/index.html',layout:'handbook-index',data:{title,handbook:kind,handbook_items:meta,linux_overview:kind==='linux'?linuxOverview(meta):null}});
   scoped.forEach(item=>result.push({path:'manuals/'+kind+'/'+item.slug+'/index.html',layout:'handbook-reading',data:{...item,title:item.title,handbook:kind,handbook_title:title,handbook_groups:[...groups]}}));
 }
 return result;
});
