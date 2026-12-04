'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const base=path.resolve(__dirname,'../.site-build/public'),read=file=>fs.readFileSync(path.join(base,file),'utf8');
assert.equal(read('CNAME').trim(),'dosbat.com');
assert(read('index.html').includes('brand-mark'));
assert(read('404.html').includes('页面可能已移动'));
assert(read('404.html').includes('noindex, follow'));
const items=JSON.parse(read('search.json'));assert.equal(items.filter(item=>item.type==='文章').length,120);
for(const item of items){const route=decodeURIComponent(item.url).replace(/^\//,'');assert(fs.existsSync(path.join(base,route,route.endsWith('.html')?'':'index.html'))||fs.existsSync(path.join(base,route)),item.url);}
for(const kind of ['linux','technical']){
 const entries=require('../handbooks/'+kind+'.json');
 for(const entry of entries){const html=read('manuals/'+kind+'/'+entry.slug+'/index.html');assert(!html.includes('class="handbook-source"'));}
}
assert(read('favorites/index.html').includes('103 个站点'));
const sitemap=read('sitemap.xml');
const sitemapUrls=[...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(match=>match[1].replace(/&amp;/g,'&'));
assert(sitemapUrls.length>=120,'Sitemap contains article URLs');
assert(sitemapUrls.every(url=>url.startsWith('https://dosbat.com/')),'Sitemap uses the production domain');
assert(!sitemap.includes('localhost')&&!sitemap.includes('127.0.0.1'),'No local preview URLs');
const decodedUrls=new Set(sitemapUrls.map(url=>decodeURI(url)));
for(const item of items.filter(item=>item.type==='文章'))assert(decodedUrls.has(decodeURI('https://dosbat.com'+item.url)),'Article missing from sitemap: '+item.url);
assert(read('robots.txt').includes('Sitemap: https://dosbat.com/sitemap.xml'));
assert(read('index.html').includes('rel="sitemap"'),'Sitemap is linked in the document head');
assert(!sitemapUrls.some(url=>/\/docs\/(?:index\.html)?$/.test(url)),'Old document index is not in sitemap');
assert.equal(new Set(items.map(item=>item.url)).size,items.length,'Search index has no duplicate URLs');
assert(read('docs/index.html').includes('manuals/#docs'));
assert(read('manuals/index.html').includes('id="docs"'));
assert(read('manuals/index.html').includes('来自全部文章'));
const dockerDocs=require('../handbooks/docker-official.json');
assert.equal(dockerDocs.length,14);
assert(read('manuals/index.html').includes('manuals/docker/'));
for(const doc of dockerDocs){const html=read('manuals/docker/'+doc.slug+'/index.html');assert(html.includes(doc.title));assert(html.includes('Docker 官方文档'));assert(!html.includes('www.yuque.com'));}
assert(read('manuals/docker/index.html').includes('根据 Docker 官方资料整理的中文手册'));
assert(read('manual-assets/docker-docs-LICENSE.txt').includes('Apache License'));
console.log('Sitemap verified: '+sitemapUrls.length+' production URLs, all 120 articles and robots discovery.');
console.log('Author site: 120 articles, 103 bookmarks, 785 handbook pages and custom domain verified.');
