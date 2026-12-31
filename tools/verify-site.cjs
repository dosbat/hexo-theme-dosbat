'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const base=path.resolve(__dirname,'../.site-build/public'),read=file=>fs.readFileSync(path.join(base,file),'utf8');
const release=JSON.parse(read('release.json'));
assert.match(release.themeCommit,/^[a-f0-9]{40}$/);
assert.match(release.contentCommit,/^[a-f0-9]{40}$/);
assert(!Number.isNaN(Date.parse(release.builtAt)));

const origin='https://dosbat.com';
const {unescapeHTML}=require('hexo-util');
function localFile(href, from) {
  let url;
  try { url=new URL(href, origin+from); } catch { return; }
  if (url.hostname!=='dosbat.com') return;
  const pathname=decodeURIComponent(url.pathname);
  const file=pathname.slice(1);
  return pathname.endsWith('/') ? file+'index.html' : file;
}
assert.equal(read('CNAME').trim(),'dosbat.com');
assert(read('index.html').includes('brand-mark'));
assert(read('404.html').includes('页面可能已移动'));
assert(read('404.html').includes('noindex, follow'));
const postsDir=path.resolve(__dirname,'../site/source/_posts');
const expectedArticles=fs.readdirSync(postsDir).filter(name=>name.endsWith('.md')).length;
assert(expectedArticles>=120,'Author site has at least 120 articles');
const items=JSON.parse(read('search.json'));assert.equal(items.filter(item=>item.type==='文章').length,expectedArticles);
for (const [legacy, article] of [
  ['/2023/03/11/Linux系统基线检查/', '/fn9g2svg/'],
  ['/2023/01/05/Linux运维工程师100道面试题/', '/zyf1qr44/']
]) {
  assert(read(localFile(legacy,'/')).includes('rel="canonical" href="'+origin+article+'"'));
}
const toolIndex=JSON.parse(read('search-tools.json'));
for(const tool of toolIndex) {
  const url=new URL(tool.url,origin);
  const view=url.searchParams.get('view');
  if(!view) continue;
  const html=read(localFile(tool.url,'/'));
  assert(html.includes('data-view="'+view+'"') && html.includes('data-view-pane="'+view+'"'),
    'Tool URL has no matching selector and panel: '+tool.url);
}
const brokenLinks=new Set();
for (const item of items.filter(entry=>entry.type==='文章')) {
  const route=decodeURIComponent(item.url).slice(1);
  const html=read(route.endsWith('/') ? route+'index.html' : route);
  const prose=html.match(/<div class="prose" data-prose[^>]*>([\s\S]*?)<\/article>/)?.[1] || '';
  for(const [, , raw] of prose.matchAll(/<a\b[^>]*?\bhref\s*=\s*(["'])(.*?)\1/gi)) {
    const href=unescapeHTML(raw);
    const file=localFile(href,item.url);
    if(file && ![file,path.join(file,'index.html')].some(target=>fs.existsSync(path.join(base,target)))) {
      brokenLinks.add(item.url+' → '+href);
    }
  }
  const guide=html.match(/<section class="guide-summary"[^>]*>([\s\S]*?)<\/section>/)?.[1];
  assert(guide && /<p>[^<]+<\/p>/.test(guide),'Missing article guide: '+route);
  assert(html.includes('id="guide-actions"') && html.includes('reading-guide.js') && html.includes('<aside class="related'),'Missing reading controls: '+route);
  const tools=[...html.matchAll(/data-related-tool="([^"]+)" href="([^"]+)"/g)];
  assert(tools.length<=2 && new Set(tools.map(t=>t[1])).size===tools.length,'Invalid tool list: '+route);
  const primary=guide.match(/class="guide-tool" data-pagefind-ignore href="([^"]+)"/);
  if(primary) assert.equal(primary[1],tools[0]?.[2],route);
  for(const [,id,href] of tools){
    const url=new URL(href,'https://dosbat.com');
    const view=url.searchParams.get('view');
    const target=read(url.pathname.slice(1)+'index.html');
    assert(!view || target.includes('data-view="'+view+'"'), 'Invalid article tool '+id+' on '+route);
  }
  const targets=[...guide.matchAll(/href="#([^"]+)"/g)].map(match=>match[1]);
  assert(targets.length && targets.every(id=>html.includes('id="'+id+'"')),'Invalid guide links: '+route);
}
assert.equal(brokenLinks.size,0,'Broken article links:\n'+[...brokenLinks].join('\n'));
const categories=['编程开发','网络技术','系统运维','弱电工程','其他分类'];
const articles=items.filter(item=>item.type==='文章');
assert(articles.every(article=>categories.includes(article.category)),'Each article belongs to one of the five categories');
const home=read('index.html');
const desktopNav=home.match(/<nav class="nav"[\s\S]*?<\/nav>/)?.[0] || '';
for (const label of ['首页','文章','手册','工具','收藏','关于']) {
 assert(desktopNav.includes(label),'Primary nav contains '+label);
}
for (const menu of [desktopNav,home.split('id="mobile-menu"')[1].split('</header>')[0]]) {
 const articlesMenu=menu.split('>文章 ')[1].split('</details>')[0];
 assert(articlesMenu.includes('href="/articles/"') && articlesMenu.includes('href="/archives/"'));
 assert.equal(menu.split('href="/archives/"').length,2);
}
const categoryLinks=html=>[...html.matchAll(/class="nav-link" href="([^"]+)"[^>]*>\s*<svg[\s\S]*?<\/svg>([^<]+)<span[^>]*>(\d+)<\/span>/g)];
const desktopMenu=categoryLinks(home.split('id="category-options"')[1].split('</details>')[0]);
const mobileMenu=categoryLinks(home.split('id="mobile-menu"')[1].split('</details>')[0]);
assert.deepEqual(desktopMenu.map(link=>link[2].trim()),categories);
assert.deepEqual(mobileMenu.map(link=>link.slice(1)),desktopMenu.map(link=>link.slice(1)));
const desktopTools=home.split('id="tools-menu"')[1]?.split('</details>')[0];
const mobileTools=home.split('class="mobile-category mobile-tools"')[1]?.split('</details>')[0];
assert(desktopTools&&mobileTools,'Tools disclosure is rendered on desktop and mobile');
assert(desktopTools.includes('id="tool-mega-filter"'),'Desktop Mega Menu includes quick filter input');
for (const menu of [desktopTools,mobileTools]) {
 assert(menu.includes('aria-label="工具栏目"')&&!/实时雷达|独立项目|镜像源探测/.test(menu));
 const links=[...menu.matchAll(/<a class="nav-link tool-mega-item" href="([^"]+)"/g)].map(match=>match[1]);
 assert.equal(links.length,28,'Tools Mega Menu exposes 28 items across 4 columns');
 const baseRoutes=new Set(links.map(href=>href.split('?')[0]));
 for (const expectedRoute of ['/tools/brief/','/tools/calc/','/tools/probe/','/tools/dev/','/tools/electric/','/tools/finance/','/tools/ai/','/tools/deals/','/tools/ports/','/tools/net/','/tools/lifecycle/','/tools/util/']) {
  assert(baseRoutes.has(expectedRoute),'Tools Mega Menu covers '+expectedRoute);
 }
 assert(!menu.includes('target="_blank"'));
}
const radarPages = {
 'tools/brief/index.html':['briefing'],
 'tools/calc/index.html':['cron','raid','cidr','chmod','transfer'],
 'tools/ports/index.html':['ports'],
 'tools/net/index.html':['mirrors'],
 'tools/lifecycle/index.html':['systems','eol','patches','ops','notices'],
 'tools/ai/index.html':['rank','models','benchmarks','local-models','ai-tools','skills'],
 'tools/deals/index.html':['prices','cloud','domains','hardware'],
 'tools/probe/index.html':['whois','whois-batch','ip','ip-batch','http','http-batch','dns','ping','traceroute','speedtest','cdn','ssl','subdomain','bgp','mailsec','rdns','mac','source'],
 'tools/dev/index.html':['encode','minify','timestamp','crypto','password','sensitive','jwt','fx','translate','holiday','shorturl','diff','robots'],
 'tools/electric/index.html':['power','cable','ups','cctv','signal','resistor','motor','solar'],
 'tools/finance/index.html':['vat','labor','rmb','salary','bonus','loan','compound'],
 'tools/util/index.html':['cve','pkg','dnsbl','weather','country','dict','wiki','crypto','aqi','sun','ghuser','hitokoto'],
 'favorites/software/index.html':['cli','alternatives']
};
for (const [file,expected] of Object.entries(radarPages)) {
 const page=read(file);
 const views=[...page.matchAll(/data-view-pane="([^"]+)"/g)].map(match=>match[1]);
 assert.deepEqual(views,expected,file);
 assert(page.includes('class="article-heading library-heading"'));
 assert.equal(page.includes('id="radar-refresh"'),!['tools/calc/index.html','tools/probe/index.html','tools/dev/index.html','tools/electric/index.html','tools/finance/index.html','tools/util/index.html'].includes(file));
 assert.equal(page.includes('id="radar-status"'),file==='tools/brief/index.html');
 assert.equal(page.includes('id="radar-currency-controls"'),file==='tools/ai/index.html'||file==='tools/deals/index.html');
}
assert(home.includes('class="hero-briefing" href="/tools/brief/">') && home.includes('今日简报'));
assert(read('tools/mirrors/index.html').includes('data-tools-target="/tools/net/"'));
assert(read('tools/net/index.html').includes('<h1 id="radar-section-title">镜像连通性</h1>'));
const overview=read('tools/index.html');
assert(overview.includes('id="tool-overview-query"'));
assert.equal((overview.match(/class="tb-group"/g)||[]).length,6);
const entries=[...overview.matchAll(/data-key="([^"]+)"/g)].map(m=>m[1]);
const expectedTools=Object.entries(radarPages).filter(([file])=>file.startsWith('tools/')).flatMap(([file,views])=>views.map(view=>file.split('/')[1]+':'+view));
assert.deepEqual(entries.sort(),expectedTools.sort());
const searchTools=toolIndex;
assert.equal(searchTools.length,entries.length);
assert.equal(new Set(searchTools.map(tool=>tool.url)).size,entries.length);
for (const tool of searchTools) {
  const url=new URL(tool.url,'https://dosbat.com');
  const file=url.pathname.slice(1)+'index.html';
  const view=url.searchParams.get('view');
  assert(radarPages[file] && (!view || radarPages[file].includes(view)),tool.url);
  assert(overview.includes('href="'+tool.url+'"'),tool.url);
}
assert(read('tools/all/index.html').includes('data-tools-target="/tools/"'));
const briefingSnapshot = JSON.parse(read('data/radar/briefing.json'));
assert(briefingSnapshot.at && briefingSnapshot.feeds && briefingSnapshot.notices?.items);
assert.equal(briefingSnapshot.gitee?.items.length,10);
assert(briefingSnapshot.gitee.items.every(item=>typeof item.stars==='string' && /^\d+(?:\.\d+)?K?$/.test(item.stars)));
assert(!Object.hasOwn(briefingSnapshot.feeds.briefing?.data || {},'solidot'));
assert(read('favorites/index.html').includes('href="/favorites/software/"'));
for (const [from,to] of [
 ['radar/','tools/brief/'],['radar/ai/','tools/ai/'],['radar/ops/','tools/lifecycle/'],['radar/price/','tools/deals/'],
 ['tools/ops/','tools/lifecycle/'],['tools/price/','tools/deals/']
]) {
 const legacy=read(from+'index.html');
 assert(legacy.includes('rel="canonical" href="https://dosbat.com/'+to+'"'));
 assert(legacy.includes('name="robots" content="noindex, follow"'));
 assert(legacy.includes('data-tools-target="/'+to+'"'));
}
for(const [,url,name,count] of desktopMenu){
 const expected=articles.filter(article=>article.category===name.trim()).map(article=>decodeURI(article.url)).sort();
 const categoryPage=read(decodeURI(url).replace(/^\//,'').replace(/\/$/,'/index.html'));
 const actual=[...categoryPage.matchAll(/class="article-row" href="([^"]+)"/g)].map(link=>decodeURI(link[1])).sort();
 assert.equal(Number(count),expected.length);
 assert.deepEqual(actual,expected,name);
}
for(const item of items){const route=decodeURIComponent(item.url).replace(/^\//,'');assert(fs.existsSync(path.join(base,route,route.endsWith('.html')?'':'index.html'))||fs.existsSync(path.join(base,route)),item.url);}
for(const kind of ['linux','technical']){
 const entries=require('../handbooks/'+kind+'.json');
 for(const entry of entries){const html=read('manuals/'+kind+'/'+entry.slug+'/index.html');assert(!html.includes('class="handbook-source"'));}
}
const favorites=read('favorites/index.html');
const bookmarks=require('js-yaml').load(fs.readFileSync(path.resolve(__dirname,'../site/source/_data/bookmarks.yml'),'utf8'));
const bookmarkCount=bookmarks.groups.reduce((count,group)=>count+group.items.length,0);
assert(favorites.includes(bookmarkCount+' 个站点 · '+bookmarks.groups.length+' 个分类'));
assert.equal((favorites.match(/class="bookmark-card"/g)||[]).length,bookmarkCount);
assert.equal((favorites.match(/data-bookmark-group="/g)||[]).length,bookmarks.groups.length);
const fixedBookmarks = new Map([
 ['iconfont','https://www.iconfont.cn/'],['电鸭社区','https://eleduck.com/'],
 ['Docker','https://docs.docker.com/'],['Prometheus','https://prometheus.io/docs/introduction/overview/']
]);
for(const [name,url] of fixedBookmarks){
 const item=bookmarks.groups.flatMap(group=>group.items).find(item=>item.name===name);
 assert.equal(item?.url,url,name);
 assert.equal(item.host,new URL(url).hostname.replace(/^www\./,''));
 assert(favorites.includes('class="bookmark-card" href="'+url+'"'));
}
assert(favorites.includes('id="bookmark-clear"'));
for(const group of bookmarks.groups)for(const alias of group.aliases||[]){
 assert(favorites.includes('class="bookmark-group-alias" id="'+alias+'"'));
 assert(!favorites.includes('data-bookmark-group="'+alias+'"'));
}
const sitemap=read('sitemap.xml');
const sitemapUrls=[...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(match=>match[1].replace(/&amp;/g,'&'));
assert(sitemapUrls.length>=120,'Sitemap contains article URLs');
assert(sitemapUrls.every(url=>url.startsWith('https://dosbat.com/')),'Sitemap uses the production domain');
assert(!sitemap.includes('localhost')&&!sitemap.includes('127.0.0.1'),'No local preview URLs');
const decodedUrls=new Set(sitemapUrls.map(url=>decodeURI(url)));
assert.equal(decodedUrls.size,sitemapUrls.length,'Sitemap URLs are unique');
assert(sitemapUrls.every(url=>!url.endsWith('/index.html')),'No sitemap URL ends in index.html');
for(const url of sitemapUrls){
 const route=decodeURIComponent(new URL(url).pathname).replace(/^\//,'');
 const page=read(!route||route.endsWith('/')?route+'index.html':route);
 const canonical=page.match(/rel="canonical" href="([^"]+)"/)?.[1].replace(/&#39;/g,"'").replace(/&amp;/g,'&');
 assert.equal(decodeURI(canonical||''),decodeURI(url),'Sitemap URL matches its rendered canonical: '+url);
 assert(!page.includes('http-equiv="refresh"'),'Sitemap excludes redirects: '+url);
}
assert(home.includes('<title>DOS/BAT</title>'));
assert(read('archives/index.html').includes('<title>文章归档 · DOS/BAT</title>'));
assert(read('archives/2026/index.html').includes('<title>2026 年归档 · DOS/BAT</title>'));
assert(read('page/2/index.html').includes(' · 第 2 页 · DOS/BAT</title>'));
assert(read('categories/系统运维/index.html').includes('<title>分类：系统运维 · DOS/BAT</title>'));
assert(home.includes('property="og:url" content="https://dosbat.com/"'));
assert(home.includes('name="twitter:card" content="summary_large_image"'));
assert(home.includes('property="og:image" content="https://dosbat.com/images/hero-17489160.jpg"'));
const graph=file=>JSON.parse(read(file).match(/<script type="application\/ld\+json">([^<]+)<\/script>/)[1])['@graph'];
const postGraph=graph('m1kv2rmg/index.html');
const article=read('m1kv2rmg/index.html');
const shareCard=article.match(/<section class="article-share"[\s\S]*?<\/section>/)?.[0];
assert(shareCard?.includes('data-share-article')&&shareCard.includes('data-copy-article'),'Articles have share and copy controls');
assert(shareCard.includes('class="article-share-url" href="https://dosbat.com/m1kv2rmg/"'));
assert(shareCard.includes('作者')&&shareCard.includes('发布于')&&shareCard.includes('更新于'));
assert(!read('about/index.html').includes('id="article-share"'),'About page uses its own endnote');
assert.equal(postGraph[0]['@type'],'BlogPosting');
assert.equal(postGraph[0].mainEntityOfPage,'https://dosbat.com/m1kv2rmg/');
assert(postGraph[0].datePublished&&postGraph[0].dateModified&&postGraph[0].author.name);
assert.equal(postGraph[1]['@type'],'BreadcrumbList');
assert.equal(postGraph[1].itemListElement.at(-1).item,postGraph[0].mainEntityOfPage);
assert.equal(graph('manuals/technical/bash/index.html')[0]['@type'],'TechArticle');
assert(fs.existsSync(path.join(base,'atom.xml')),'atom.xml is generated');
assert(!fs.existsSync(path.join(base,'rss.xml')),'rss.xml is not duplicated');
assert(/type="application\/atom\+xml"/.test(home),'Home includes Atom feed discovery link');
const { domains }=require('js-yaml').load(fs.readFileSync(path.resolve(__dirname,'../site/_config.dosbat.yml'),'utf8'));
assert(read('articles/index.html').includes('class="article-heading library-heading" data-motif="file"'));
assert(read('archives/index.html').includes('class="article-heading library-heading" data-motif="calendar"'));
for(const domain of domains){
 const [,target]=desktopMenu.find(link=>link[2].trim()===domain.name);
 assert(read(decodeURI(target).slice(1)+'index.html').includes('class="article-heading library-heading" data-motif="'+domain.icon+'"'));
 for(const alias of domain.category_aliases){
  const route='categories/'+alias+'/';
  const redirect=read(route+'index.html');
  assert(redirect.includes('http-equiv="refresh" content="0; url='+target+'"'));
  assert(redirect.includes('分类已合并'));
  assert(!decodedUrls.has('https://dosbat.com/'+route)&&!decodedUrls.has('https://dosbat.com/'+route+'index.html'),'Old category is not in sitemap: '+route);
 }
}
for(const item of items.filter(item=>item.type==='文章'))assert(decodedUrls.has(decodeURI('https://dosbat.com'+item.url)),'Article missing from sitemap: '+item.url);
assert(read('robots.txt').includes('Sitemap: https://dosbat.com/sitemap.xml'));
assert(read('index.html').includes('rel="sitemap"'),'Sitemap is linked in the document head');
assert(!sitemapUrls.some(url=>/\/docs\/(?:index\.html)?$/.test(url)),'Old document index is not in sitemap');
assert.equal(new Set(items.map(item=>item.url)).size,items.length,'Search index has no duplicate URLs');
assert(read('docs/index.html').includes('0; url=/manuals/'));
for (const slug of ['linux','handover','electric']) {
 const route='docs/'+slug+'.html';
 assert(!fs.existsSync(path.join(base,route)),route+' is removed');
 assert(!items.some(item=>item.url==='/'+route),route+' is excluded from search');
 assert(!decodedUrls.has('https://dosbat.com/'+route),route+' is excluded from the sitemap');
}
const homeManuals=home.match(/<section class="section home-manuals"[\s\S]*?<\/section>/)?.[0];
assert(homeManuals?.includes('常用手册')&&homeManuals.includes('href="/manuals/" aria-label="更多手册"'));
assert.deepEqual([...homeManuals.matchAll(/href="\/manuals\/#cat-(\w+)"/g)].map(match=>match[1]),['network','ops','database','languages']);
assert(!homeManuals.includes('home-manual-links'),'Homepage handbook cards omit individual shortcut links');
assert.equal((homeManuals.match(/class="tile-icon handbook-cat-icon"/g)||[]).length,4);
assert.equal((read('manuals/index.html').match(/class="tile-icon handbook-logo"/g)||[]).length,22);
assert(!homeManuals.includes('class="doc-foot"'),'Homepage handbook cards omit the footer');
assert(!read('manuals/index.html').includes('长期维护的文档'));
assert(read('manuals/index.html').includes('来自全部文章'));
const dockerDocs=require('../handbooks/docker-official.json');
assert.equal(dockerDocs.length,14);
assert(read('manuals/index.html').includes('manuals/docker/'));
for(const doc of dockerDocs){
 const html=read('manuals/docker/'+doc.slug+'/index.html');
 assert(html.includes(doc.title)&&html.includes('Docker 官方文档'));
 assert(html.indexOf('class="manual-nav chapter-nav"')>=0);
 assert(html.indexOf('class="manual-nav chapter-nav"')<html.indexOf('<article class="paper"'));
 assert(html.includes('href="/manuals/docker/'+doc.slug+'/" aria-current="page"'));
 assert(html.includes('class="toc manual-toc chapter-inline-toc"'));
}
assert(read('manuals/docker/index.html').includes('根据 Docker 官方资料整理的中文手册'));
assert(read('manual-assets/docker-docs-LICENSE.txt').includes('Apache License'));
const indexedPages=Object.values(JSON.parse(read('pagefind/pagefind-entry.json')).languages)
 .reduce((count,language)=>count+language.page_count,0);
const kubernetesDocs=require('../handbooks/kubernetes/index.json');
assert.equal(kubernetesDocs.length,14);
const kubernetesIndex=read('manuals/kubernetes/index.html');
assert(kubernetesIndex.includes('<h1>Kubernetes手册</h1>'));
assert(read('manuals/index.html').includes('href="/manuals/kubernetes/"'));
for(const doc of kubernetesDocs){
 const route='manuals/kubernetes/'+doc.slug+'/';
 const html=read(route+'index.html');
 assert(kubernetesIndex.includes('href="/'+route+'"'));
 assert(html.includes('<h1 data-pagefind-weight="8">'+doc.title+'</h1>'));
 assert(html.includes('href="/'+route+'" aria-current="page"'));
 assert(html.includes('class="toc manual-toc chapter-inline-toc"'));
 assert(html.includes('href="'+doc.source+'"'));
 assert(html.includes('/edit/master/handbooks/kubernetes/'+doc.slug+'.md'));
 assert.equal(graph(route+'index.html')[0]['@type'],'TechArticle');
}
assert(read('manuals/kubernetes/deployment/index.html').includes('<pre>'));
let languageChapters=0;
for (const kind of ['python','shell','go','rust','mysql','postgresql','oracle','sqlserver','redis','mongodb','huawei','h3c','ruijie','cisco','nginx','ansible','jenkins','kafka']) {
 const base='manuals/'+kind+'/';
 const chapters=require('../handbooks/'+kind+'/index.json');
 languageChapters+=chapters.length;
 assert(read('manuals/index.html').includes('href="/'+base+'"'));
 const index=read(base+'index.html');
 for (const chapter of chapters) {
  const route=base+chapter.slug+'/';
  const html=read(route+'index.html');
  assert(index.includes('href="/'+route+'"'));
  assert(html.includes('href="/'+route+'" aria-current="page"'));
  assert(html.includes('<pre>'));
  assert(html.includes('href="'+chapter.source+'"'));
 }
}
for (const svg of [
 'go-gmp-scheduler.svg','go-http-graceful-shutdown.svg',
 'rust-ownership-borrow.svg','rust-tokio-runtime.svg',
 'mysql-replication.svg','mysql-ha-mgr.svg','mysql-innodb-2pc.svg','mysql-backup-pitr.svg',
 'redis-cache-protection.svg','redis-replication-sentinel.svg','redis-cluster-topology.svg','redis-persistence-cow.svg',
 'mongodb-replica-set.svg','mongodb-sharded-cluster.svg','mongodb-wiredtiger-flow.svg',
 'huawei-mlag-campus.svg','huawei-usg-security-flow.svg','huawei-troubleshooting-flow.svg',
 'h3c-irf-mad.svg','h3c-secpath-flow.svg','h3c-troubleshooting-flow.svg',
 'ruijie-vsu-campus.svg','ruijie-wall-flow.svg','ruijie-troubleshooting-flow.svg',
 'cisco-vpc-ha.svg','cisco-asa-packet-flow.svg','cisco-troubleshooting-flow.svg',
 'oracle-architecture.svg','oracle-dataguard-rac.svg','oracle-rman-recovery.svg',
 'sqlserver-architecture.svg','sqlserver-alwayson-ag.svg','sqlserver-backup-chain.svg',
 'pg-architecture-mvcc.svg','pg-ha-patroni.svg','pg-backup-pitr.svg',
 'nginx-architecture.svg','nginx-proxy-loadbalance.svg','nginx-tls-quic.svg','nginx-security-ratelimit.svg',
 'ansible-architecture.svg','ansible-roles-flow.svg','ansible-rolling-deploy.svg',
 'jenkins-architecture.svg','jenkins-cicd-pipeline.svg','jenkins-ha-backup.svg',
 'kafka-kraft-architecture.svg','kafka-storage-zerocopy.svg','kafka-consumer-rebalance.svg',
 'docker-engine-architecture.svg','docker-multistage-build.svg','docker-network-flow.svg','docker-security-stack.svg',
 'k8s-official-nodes.svg','k8s-pod-lifecycle-probes.svg','k8s-networking-traffic.svg','k8s-storage-hpa-flow.svg',
 'python-env-packaging.svg','python-generator-memory.svg','python-concurrency-model.svg',
 'shell-expansion-order.svg','shell-streams-redirection.svg','shell-subshell-cron.svg'
]) {
 assert(read('manual-assets/diagrams/'+svg).includes('<svg'),svg+' is generated');
}
for (const webp of [
 'docker-official-overlay.webp','docker-official-sharing-layers.webp','docker-official-volumes-shared.webp',
 'k8s-official-components.webp','k8s-official-ingress.webp'
]) {
 const buf=fs.readFileSync(path.join(base,'manual-assets/diagrams',webp));
 assert(buf.length>1000 && buf.subarray(0,4).toString('ascii')==='RIFF',webp+' is generated WebP');
}
assert.equal(indexedPages,items.length+575+210+dockerDocs.length+kubernetesDocs.length+languageChapters,'Pagefind includes article and handbook bodies only');
for (const [route,tokens] of [
 ['manuals/shell/start/index.html',['keyword','string','variable','meta']],
 ['manuals/python/structure/index.html',['keyword','string','number']]
]) {
 const example=read(route);
 for (const token of tokens) {
  assert(example.includes('class="'+token+'"'),route+' highlights '+token);
 }
 assert(example.includes('class="code-window"') && example.includes('class="gutter"'));
}
const shellStart=read('manuals/shell/start/index.html');
for (const syntax of ['$0','$#','$1','[[ ]]','pipefail','sh','[ ]','case']) {
 assert(shellStart.includes('<code>'+syntax+'</code>'),'Shell prose marks '+syntax+' as inline code');
}
assert(home.includes('data-pagefind-url="/pagefind/pagefind.js"'));
for(const scope of ['工具','Linux 手册','技术文档','博客'])assert(home.includes('name="search-scope" value="'+scope+'"'));
for(const route of ['manuals/linux/grep/index.html','manuals/technical/bash/index.html']){
 const html=read(route);
 assert(html.indexOf('class="manual-nav"')<html.indexOf('<article class="paper"')&&
  html.indexOf('<article class="paper"')<html.indexOf('class="toc manual-toc"'),route+' has the three reading columns');
 assert(html.includes('aria-current="page"'),route+' highlights the current page');
}
const about=read('about/index.html');
assert(about.includes('建站历程')&&about.includes('Pagefind'));
const aboutGuide=about.match(/<aside class="related related-guide"[^>]*>[\s\S]*?<\/aside>/)?.[0];
assert(aboutGuide?.includes('浏览本站')&&about.includes('class="toc"'));
assert(about.includes('工程经验，随时可查')&&about.includes('记录编程、网络、系统运维和弱电工程中的配置、排障与实践。'));
assert.deepEqual([...aboutGuide.matchAll(/href="([^"]+)"/g)].map(match=>match[1]),
 ['/archives/','/manuals/','/tools/','/favorites/']);
assert(about.includes('href="/tools/ports/">端口速查')&&about.includes('href="/tools/net/">镜像连通性'));
const archive=read('archives/index.html');
assert(archive.includes('id="archive-filter"') && archive.includes('<details class="archive-month-block"'));
assert.equal((archive.match(/class="logs-entry archive-card"/g)||[]).length, expectedArticles);
assert(about.includes('class="about-kpi-value">'+expectedArticles+'</strong>'));
assert(about.includes('class="about-kpi-value">'+bookmarkCount+'</strong>'));
assert(archive.includes('aria-label="年份索引"')&&archive.includes('href="#logs-2023"'));
assert(archive.includes('class="logs-month"')&&archive.includes('按发布日期倒序')&&/LATEST:\s*\d{4}\.\d{2}\.\d{2}/.test(archive));
const footer=home.split('<footer class="site-footer">')[1].split('</footer>')[0];
for(const route of ['atom.xml','sitemap.xml','changelog/']) assert(footer.includes('href="/'+route+'"'));
assert(footer.includes('https://hexo.io/') && footer.includes('href="https://github.com/dosbat/hexo-theme-dosbat">hexo-theme-dosbat</a>'));
for (const route of ['manuals/linux/cdrecord/index.html','manuals/linux/grep/index.html','manuals/technical/bash/index.html']) {
 assert(!read(route).includes('class="edit-page"'),route+' omits the upstream editing link');
}
assert(read('manuals/docker/overview/index.html').includes('/edit/master/handbooks/docker/overview.md'));
const linuxIndex = read('manuals/linux/index.html');
assert(!linuxIndex.includes('handbook-categories'));
assert.equal((linuxIndex.match(/data-handbook-search=/g) || []).length, 575);
assert(read('manuals/technical/index.html').includes('handbook-disclosure'));
assert(home.includes('type="application/atom+xml"'));
const atomXml=read('atom.xml');
assert(atomXml.includes('<feed xmlns="http://www.w3.org/2005/Atom">')&&atomXml.includes('<entry>'),'Atom feed generated');
const llmsTxt=read('llms.txt');
assert(llmsTxt.includes('## 技术文章')&&llmsTxt.includes('## 在线工具'),'llms.txt generated');
console.log('Sitemap verified: '+sitemapUrls.length+' production URLs, all '+expectedArticles+' articles and robots discovery.');
console.log('Author site: '+expectedArticles+' articles, '+bookmarkCount+' bookmarks, '+(indexedPages-items.length)+' indexed handbook pages and custom domain verified.');
