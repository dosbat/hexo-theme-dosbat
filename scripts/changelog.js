'use strict';
hexo.extend.helper.register('ds_hexo_version',()=>require('hexo/package.json').version);
hexo.extend.generator.register('dosbat-changelog',function(locals){
 const formatter=new Intl.DateTimeFormat('en-CA',{timeZone:this.config.timezone||'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'});
 const groups=new Map();
 for(const entry of locals.data.changelog||[]){
   const date=formatter.format(new Date(entry.date));
   if(!groups.has(date))groups.set(date,[]);
   groups.get(date).push(entry);
 }
 const days=[...groups].sort(([a],[b])=>b.localeCompare(a)).map(([date,entries])=>({date,entries}));
 const size=15,pages=Math.max(1,Math.ceil(days.length/size));
 return Array.from({length:pages},(_,i)=>({path:i?'changelog/page/'+(i+1)+'/index.html':'changelog/index.html',layout:'changelog',data:{title:'更新日志',description:'网站与主题的每日更新记录，随发布自动同步。',days:days.slice(i*size,(i+1)*size),current:i+1,total:pages,sitemap:i===0}}));
});
