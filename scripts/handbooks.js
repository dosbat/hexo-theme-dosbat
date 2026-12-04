'use strict';
const path=require('node:path');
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
   result.push({path:'manuals/'+kind+'/index.html',layout:'handbook-index',data:{title,handbook:kind,handbook_items:meta}});
   scoped.forEach(item=>result.push({path:'manuals/'+kind+'/'+item.slug+'/index.html',layout:'handbook-reading',data:{...item,title:item.title,handbook:kind,handbook_title:title,handbook_groups:[...groups]}}));
 }
 return result;
});
