'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),read=(profile,file)=>fs.readFileSync(path.join(root,'.demo'+profile,'public',file),'utf8');
const search=require('../source/js/search-index');
const excerpt=search.excerpt({content:'前文'.repeat(100)+'命中关键词'+'后文'.repeat(100)},['关键词']);
assert(excerpt.includes('关键词'));assert(excerpt.length<170);
assert.deepEqual(search.highlightParts('TCP tcp <script>', ['tcp']).filter(x=>x.match).map(x=>x.text),['TCP','tcp']);
assert(search.highlightParts('literal a+b', ['a+b']).some(x=>x.match&&x.text==='a+b'));
for(const prefix of ['', '-subdir']){
 const base=prefix?'/kb/':'/';
 const home=read(prefix,'index.html');assert(home.includes('brand-mark'));assert(home.includes('工程师知识库'));
 assert(read(prefix,'archives/index.html').includes('/logs/2026'));
 assert(read(prefix,'tags/index.html').includes('tag-filter'));
 const statistics=read(prefix,'tags/index.html');
 assert(statistics.includes('文章发布统计')&&statistics.includes('Top 10 标签')&&statistics.includes('文章分类'));
 assert.equal((statistics.match(/class="publication-column"/g)||[]).length,12);
 assert(!statistics.includes('NaN')&&!statistics.includes('Infinity'));
 for(const profile of ['-empty','-one']){
  const small=read(profile,'tags/index.html');assert(small.includes('全部标签'));assert(!small.includes('NaN')&&!small.includes('Infinity'));
 }
 const manuals=read(prefix,'manuals/index.html');assert(manuals.includes(base+'manuals/linux/'));assert(manuals.includes(base+'manuals/technical/'));
 const doc=read(prefix,'manuals/technical/bash/index.html');assert(doc.includes('code-window'));assert(!doc.includes('class="handbook-source"'));
 assert(read(prefix,'manuals/technical/index.html').includes('筛选手册条目'));
 const related=read(prefix,'posts/tcp/index.html').match(/<aside class="related"[^>]*>([\s\S]*?)<\/aside>/)?.[1];
 assert(related && !related.includes('<p>'));
 const post=read(prefix,'posts/tcp/index.html');assert(post.includes('post-tags'));assert(post.includes('code-copy'));
 assert(read(prefix,'favorites/index.html').includes('<h1>资源收藏</h1>'));
}
console.log('Brand, logs archives, tag directory, manual routes, code windows, title-only related links and literal search excerpts verified.');
