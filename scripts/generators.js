'use strict';
const data=require('../lib/content');
const catalog=require('../lib/tool-catalog');
hexo.extend.generator.register('dosbat-indexes',function(locals){
 const routes=[];const firstDoc=data.documents(locals.pages)[0];const occupied=new Set(locals.pages.toArray().map(p=>p.path));
 if(!locals.posts.length){if(!occupied.has('index.html'))routes.push({path:'index.html',layout:'index',data:{}});if(!occupied.has('archives/index.html'))routes.push({path:'archives/index.html',layout:'archive',data:{title:'时间归档'}});}
 for(const [kind,title] of [['articles','技术文章'],['docs','文档索引'],['categories','分类索引'],['tags','标签索引'],['series','专题索引']]){const path=kind+'/index.html';if(!occupied.has(path))routes.push({path,layout:kind==='docs'?'docs-redirect':kind==='series'?'series':kind==='tags'?'tags':'collection',data:{title,dosbat_kind:kind,...(kind==='docs'?{redirect_to:firstDoc?.path||'manuals/',redirect_label:firstDoc?'工程文档':'手册'}:{})}});}
 for(const group of data.seriesPages(locals.posts,locals.pages)){if(!occupied.has(group.path))routes.push({path:group.path,layout:'series',data:{title:group.name,series:group.name}});}
 const categoryPaths=new Set(locals.categories.toArray().map(category=>category.path+'index.html'));
 for (const domain of hexo.theme.config.domains || []) {
   const category=locals.categories.findOne({name:domain.name});
   if (!category) continue;
   for (const alias of domain.category_aliases || []) {
     const path='categories/'+alias+'/index.html';
     if (occupied.has(path) || categoryPaths.has(path) || routes.some(route=>route.path===path)) continue;
     routes.push({path,layout:'category-redirect',data:{title:domain.name,redirect_to:category.path}});
   }
 }
 data.docTree(locals.pages);
 const items=data.searchItems(locals.posts.sort('date',-1),locals.pages,p=>hexo.extend.helper.get('url_for').call(hexo,p));
 catalog.validateNavigation();
 const tools=catalog.available(locals.pages.toArray()).map(({title,path,keywords,desc})=>({
   title,url:hexo.extend.helper.get('url_for').call(hexo,path),keywords,desc,type:'工具'
 }));
 hexo.dosbatSearch={items,version:data.version(items.concat(tools))};
 if(hexo.theme.config.search.enable!==false)routes.push({path:'search-tools.json',data:JSON.stringify(tools)});
 if(hexo.theme.config.search.enable!==false)routes.push({path:'search.json',data:JSON.stringify(items)});
 return routes;
});
