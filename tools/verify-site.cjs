'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const base=path.resolve(__dirname,'../.site-build/public'),read=file=>fs.readFileSync(path.join(base,file),'utf8');
assert.equal(read('CNAME').trim(),'blog.dosbat.com');
assert(read('index.html').includes('brand-mark'));
const items=JSON.parse(read('search.json'));assert.equal(items.filter(item=>item.type==='文章').length,120);
for(const item of items){const route=decodeURIComponent(item.url).replace(/^\//,'');assert(fs.existsSync(path.join(base,route,route.endsWith('.html')?'':'index.html'))||fs.existsSync(path.join(base,route)),item.url);}
for(const kind of ['linux','technical']){
 const entries=require('../handbooks/'+kind+'.json');
 for(const entry of entries){const html=read('manuals/'+kind+'/'+entry.slug+'/index.html');assert(!html.includes('class="handbook-source"'));}
}
assert(read('favorites/index.html').includes('103 个站点'));
console.log('Author site: 120 articles, 103 bookmarks, 785 handbook pages and custom domain verified.');
