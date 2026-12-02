'use strict';
const text=value=>String(value||'').replace(/<[^>]*>/g,' ').replace(/\s+/g,' ').trim();
hexo.extend.generator.register('dosbat-indexes',function(locals){
 const routes=[];const occupied=new Set(locals.pages.toArray().map(p=>p.path));
 for(const [kind,title] of [['articles','全部文章'],['docs','文档索引'],['categories','分类索引'],['tags','标签索引']]){const path=kind+'/index.html';if(!occupied.has(path))routes.push({path,layout:'collection',data:{title,dosbat_kind:kind}});}
 const items=[...locals.posts.sort('date',-1).toArray(),...locals.pages.toArray().filter(p=>p.doc===true)].map(p=>({title:p.title||'未命名',url:hexo.extend.helper.get('url_for').call(hexo,p.path),type:p.doc?'文档':'文章',category:p.categories?p.categories.toArray().map(c=>c.name).join(' / '):p.doc_group||'文档',tags:p.tags?p.tags.toArray().map(t=>t.name):[],desc:text(p.description||p.excerpt||p.content).slice(0,160),content:text(p.content)}));
 routes.push({path:'search.json',data:JSON.stringify(items)});return routes;
});
