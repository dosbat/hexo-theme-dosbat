'use strict';
hexo.extend.generator.register('dosbat-not-found',function(locals){
 if(locals.pages.toArray().some(page=>page.path==='404.html'))return [];
 return [{path:'404.html',layout:'404',data:{title:'页面未找到',not_found:true,sitemap:false}}];
});
