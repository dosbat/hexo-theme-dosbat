'use strict';
hexo.extend.helper.register('ds_hexo_version',()=>require('hexo/package.json').version);
hexo.extend.generator.register('dosbat-changelog',function(locals){
 const entries=locals.data.changelog||[];
 const size=60, pages=Math.max(1,Math.ceil(entries.length/size));
 return Array.from({length:pages},(_,i)=>({path:i?'changelog/page/'+(i+1)+'/index.html':'changelog/index.html',layout:'changelog',data:{title:'更新日志',description:'网站与主题的提交记录，随每次发布自动更新。',entries:entries.slice(i*size,(i+1)*size),current:i+1,total:pages,sitemap:i===0}}));
});
