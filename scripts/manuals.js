'use strict';
hexo.extend.generator.register('dosbat-manuals',function(locals){
  if(locals.pages.toArray().some(p=>p.path==='manuals/index.html'))return [];
  const manuals=locals.posts.sort('date',-1).toArray().filter(p=>p.manual!==false&&(p.manual===true||/手册|指南|清单|速查/.test(p.title||'')));
  return [{path:'manuals/index.html',layout:'manuals',data:{title:'手册',manual_items:manuals}}];
});
