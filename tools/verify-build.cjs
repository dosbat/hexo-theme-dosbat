'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const base = path.resolve(__dirname, '../.demo/public');
const read = p => fs.readFileSync(path.join(base, p), 'utf8');
for (const file of ['index.html', 'posts/tcp/index.html', 'categories/index.html', 'tags/index.html', 'docs/index.html', 'archives/index.html', 'articles/index.html', 'css/dosbat.css', 'js/dosbat.js', 'search.json']) assert.ok(fs.existsSync(path.join(base, file)), file + ' must exist');
const home = read('index.html');
assert.ok(home.includes('定位 TCP 重传：从现象到验证'), 'Home renders real post data');
assert.equal((home.match(/class="article-row"/g) || []).length, 9, 'Recent list respects config');
assert.equal((home.match(/class="domain"/g) || []).length, 4, 'Four configured domain links');
const post = read('posts/tcp/index.html');
assert.ok(post.includes('这篇文章由真实 Markdown 生成'), 'Body is server rendered');
assert.ok(post.includes('href="#'), 'Table of contents has real anchors');
assert.ok(!post.includes('main.innerHTML='), 'No SPA render dependence');
assert.ok(home.includes('常用手册') && home.includes('aria-label="更多手册"'), 'Homepage shows the handbook cards');
assert.ok(read('archives/index.html').includes('2025'), 'Archives include real years');
assert.ok(read('page/2/index.html').includes('历史记录：服务器日志轮转'), 'Second page uses its own posts');
const search = JSON.parse(read('search.json'));
assert.equal(search.length, 13, 'Search contains ten posts and three docs');
assert.ok(search.some(p => p.content.includes('真实 Markdown')), 'Full text indexed');
for (const item of search) { assert.ok(item.url.startsWith('/'), 'Local search URL'); assert.ok(!item.content.includes('<script'), 'Text-only content'); }
if (process.argv.includes('--subdir')) {
  assert.ok(home.includes('href="/kb/css/dosbat.css"'), 'Stylesheet respects root');
  assert.ok(home.includes('data-search-url="/kb/search.json"'), 'Search URL respects root');
  assert.ok(search.every(p=>p.url.startsWith('/kb/')), 'Search results respect root');
}
console.log('Generated routes, real data, static content, docs, archives and full-text search verified.');
