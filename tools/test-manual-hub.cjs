'use strict';
const fs=require('fs'),path=require('path'),assert=require('assert/strict');
const root=path.resolve(__dirname,'..'),read=(profile,p)=>fs.readFileSync(path.join(root,'.demo'+profile,'public',p),'utf8');
for(const profile of ['','-subdir','-empty']){
 const hub=read(profile,'manuals/index.html'),redirect=read(profile,'docs/index.html');
 assert(!hub.includes('长期维护的文档'));assert(hub.includes('id="quick-reference"'));assert.match(hub, /<label\b[^>]*\bfor="manual-search"[^>]*>/);
 assert.equal(hub.split('命令与速查').length - 1, 1, 'Manual catalog has one heading');
 assert.equal([...hub.matchAll(/class="domain manual-portal"[\s\S]*?<\/a>/g)].filter(match=>
  [...match[0].matchAll(/<small>/g)].length===1).length,22,'Manual cards display descriptions without item counts');
 const rootPath=profile==='-subdir'?'/kb/':'/';
 const hubMain=hub.split('<main')[1] || hub;
 for(const kind of ['huawei','h3c','ruijie','cisco','linux','nginx','technical','docker','kubernetes','ansible','jenkins','python','shell','go','rust','mysql','postgresql','oracle','sqlserver','redis','mongodb','kafka']){
  assert.equal(hubMain.split('href="'+rootPath+'manuals/'+kind+'/"').length-1,1,kind+' has exactly one entry on the manual hub');
 }
 const redirectTarget=rootPath+(profile==='-empty'?'manuals/':'docs/linux.html');
 assert(redirect.includes('http-equiv="refresh"'));assert(redirect.includes('0; url='+redirectTarget));assert(redirect.includes('rel="canonical"'));
 const home=read(profile,'index.html');const mobile=home.match(/id="mobile-menu"[\s\S]*?<\/header>/)[0];assert(!/href="[^\"]*\/docs\/"/.test(mobile));assert(mobile.includes('>文章 ') && mobile.includes('href="'+rootPath+'manuals/"') && mobile.includes('href="'+rootPath+'favorites/"'));
 assert(mobile.includes('href="'+rootPath+'archives/"') && mobile.includes('href="'+rootPath+'articles/"'));
 const header=home.match(/<header[\s\S]*?<\/header>/)[0];const navigation=home.match(/<nav class="nav"[\s\S]*?<\/nav>/)[0];assert(!/href="[^\"]*\/docs\/"/.test(navigation));assert(header.includes('aria-current="page"'));
 const index=JSON.parse(read(profile,'search.json'));assert.equal(new Set(index.map(p=>p.url)).size,index.length,'Search results have no duplicate URL');
 const linux=read(profile,'manuals/linux/index.html');assert(linux.includes('id="linux-command-overview"'));assert(!linux.includes('handbook-disclosure'));assert.match(linux, /id="linux-command-results"[^>]* hidden>/);
}
assert(read('','docs/linux.html').includes('href="/manuals/"'));
console.log('Manual hub, shared navigation, current state, static redirect, folded indexes and unique search URLs verified.');
