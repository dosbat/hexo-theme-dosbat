'use strict';
hexo.extend.generator.register('dosbat-docker-manual',function(locals){
 if(locals.pages.toArray().some(page=>page.path==='manuals/docker/index.html'))return [];
 const docs=require('../handbooks/docker-official.json');
 const root=hexo.config.root||'/';
 const chapters=docs.map(({content,...item})=>({...item,url:root+'manuals/docker/'+item.slug+'/'}));
 const title='Docker 手册';
 return [{path:'manuals/docker/index.html',layout:'docker-manual',data:{title,chapters}},...docs.map((item,i)=>({path:'manuals/docker/'+item.slug+'/index.html',layout:'docker-reading',data:{...item,content:item.content.replace(/(href|src)="\/(manuals|manual-assets)\//g,(_,attr,section)=>attr+'="'+root+section+'/'),title:item.title,handbook:'docker',handbook_title:title,handbook_groups:[['章节',chapters]],previous:chapters[i-1],following:chapters[i+1]}}))];
});
