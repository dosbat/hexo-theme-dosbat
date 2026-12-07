'use strict';
hexo.extend.generator.register('dosbat-bookmarks',function(locals){if(locals.pages.toArray().some(p=>p.path==='favorites/index.html'))return [];return [{path:'favorites/index.html',layout:'favorites',data:{title:'资源收藏'}}];});
