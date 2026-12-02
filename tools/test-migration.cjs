'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{spawnSync}=require('node:child_process');
const {migrate,inventory}=require('./migrate-opsu.cjs');
const converted=migrate({hero:{title:'旧标题',intro:'旧介绍',split:62,motd:{ip:true,notice:'notice',tail:false}},since:2022,nav:[{key:'docs',url:'/docs/'}],category_order:['网络','运维'],category_desc:{网络:'链路'},toc:{enable:true,max_depth:4},comments:{provider:'giscus'}});
assert.equal(converted.value.hero_title,'旧标题');assert.equal(converted.value.since,'2022-01-01');assert.equal(converted.value.motd.tail,false);assert.equal(converted.value.nav[0].path,'/docs/');assert.deepEqual(converted.value.domains.map(d=>d.name),['网络','运维']);assert.ok(converted.warnings.some(x=>x.includes('comments')));
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'dosbat-migration-'));
fs.writeFileSync(path.join(temp,'_config.yml'),'theme: dosbat\n');
const tool=path.resolve(__dirname,'new-content.cjs');
for(const type of ['troubleshooting','runbook','postmortem']){
 const result=spawnSync(process.execPath,[tool,'--site',temp,'--type',type,'--title','测试: "标题"','--slug',type],{encoding:'utf8'});assert.equal(result.status,0,result.stderr);
 const target=path.join(temp,'source',type==='runbook'?'docs':'_posts',type+'.md');const text=fs.readFileSync(target,'utf8');const fm=require('js-yaml').load(text.match(/^---\n([\s\S]*?)\n---/)[1]);assert.equal(fm.title,'测试: "标题"');
 const again=spawnSync(process.execPath,[tool,'--site',temp,'--type',type,'--title','overwrite','--slug',type],{encoding:'utf8'});assert.notEqual(again.status,0,'Existing files are protected');
}
assert.equal(inventory(temp).length,3);assert.equal(inventory(temp).filter(x=>x.doc).length,1);
const oldPublic=path.join(temp,'old-public'),newPublic=path.join(temp,'new-public');
fs.mkdirSync(oldPublic);fs.mkdirSync(newPublic);fs.writeFileSync(path.join(oldPublic,'legacy.html'),'old');fs.writeFileSync(path.join(newPublic,'new.html'),'new');
const compare=()=>spawnSync(process.execPath,[path.join(__dirname,'compare-routes.cjs'),oldPublic,newPublic],{encoding:'utf8'});
assert.equal(compare().status,2,'Missing legacy routes fail the migration check');assert.deepEqual(JSON.parse(compare().stdout).missing,['legacy.html']);
fs.writeFileSync(path.join(newPublic,'legacy.html'),'retained');assert.equal(compare().status,0,'Retained routes pass the migration check');
console.log('Legacy configuration conversion, warnings, inventories, three writing templates and overwrite protection verified.');
// Test fixtures are left in the operating system temporary directory.
