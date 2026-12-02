'use strict';
const fs=require('node:fs'),path=require('node:path'),yaml=require('js-yaml');
const labels={home:'首页',archives:'归档',categories:'分类',tags:'标签',docs:'文档',about:'关于',series:'专题'};
function migrate(old){
 const value={};const warnings=[];
 if(old.hero){value.hero={enable:old.hero.enable!==false,search:old.hero.search!==false,hot_tags:old.hero.hot_tags??3};if(old.hero.title)value.hero_title=old.hero.title;if(old.hero.intro||old.hero.eyebrow)value.intro=old.hero.intro||old.hero.eyebrow;if(old.hero.motd){value.motd={tail:old.hero.motd.tail!==false};if('notice' in old.hero.motd)value.motd_notice=old.hero.motd.notice||'';if(old.hero.motd.ip)warnings.push('旧公网 IP 查询不迁移；新主题不向外部接口发送访客请求。');}if(old.hero.split)warnings.push('hero.split 不直接迁移；新首屏采用随视口调整的固定双栏。');}
 if(old.since)value.since=typeof old.since==='number'?old.since+'-01-01':old.since;
 if(Array.isArray(old.nav))value.nav=old.nav.map(item=>({name:item.name||labels[item.key]||item.key||'链接',path:item.url||item.path||'/'}));
 const names=[...new Set([...(Array.isArray(old.category_order)?old.category_order:[]),...Object.keys(old.category_desc||{})])];
 if(names.length)value.domains=names.map(name=>({name,icon:'folder',description:(old.category_desc||{})[name]||name+'实践笔记'}));
 if(old.toc)value.toc={enable:old.toc.enable!==false,max_depth:old.toc.max_depth||3};
 for(const key of ['cover_image','cover_pool','stats','category_sub','category_matrix_max','social','sites','icp','police','creative_commons','reward','follow_me','comments','chatra','mermaid'])if(key in old)warnings.push(key+' 未自动迁移，请按 docs/migration.md 的功能对照处理。');
 return {value,warnings};
}
function inventory(site){
 const root=path.resolve(site),files=[];const walk=dir=>{if(!fs.existsSync(dir))return;for(const entry of fs.readdirSync(dir,{withFileTypes:true})){const p=path.join(dir,entry.name);if(entry.isDirectory())walk(p);else if(/\.md$/i.test(p))files.push(p);}};walk(path.join(root,'source'));
 return files.map(file=>{const raw=fs.readFileSync(file,'utf8'),match=raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);let fm={};try{fm=match?yaml.load(match[1])||{}:{}}catch(error){return {file:path.relative(root,file),error:error.message}}return {file:path.relative(root,file),title:fm.title,permalink:fm.permalink||null,layout:fm.layout||null,type:fm.type||null,doc:fm.doc===true,doc_parent:fm.doc_parent||null,series:fm.series||null,series_order:fm.series_order??null,related:fm.related||[],legacy_fields:['cover','photos','body_font','comments','reward'].filter(key=>key in fm)};});
}
if(require.main===module){const args=process.argv.slice(2),get=name=>{const at=args.indexOf('--'+name);return at>=0?args[at+1]:undefined};const config=get('config');if(!config){console.error('Usage: node tools/migrate-opsu.cjs --config <_config.opsu.yml> [--site <Hexo root>] [--output <new directory>]');process.exit(1)}const old=yaml.load(fs.readFileSync(path.resolve(config),'utf8'))||{};const result=migrate(old);const report={source_config:path.resolve(config),warnings:result.warnings,articles:get('site')?inventory(get('site')):[],notes:['不改原始配置或文章。','保持站点 permalink、root、url、分类、标签与源文件路径。','如需确认生成链接未变化，请按迁移文档对比新旧 public 目录。']};if(get('output')){const out=path.resolve(get('output'));fs.mkdirSync(out,{recursive:true});fs.writeFileSync(path.join(out,'_config.dosbat.yml'),yaml.dump(result.value,{lineWidth:110}),{flag:'wx'});fs.writeFileSync(path.join(out,'migration-report.json'),JSON.stringify(report,null,2),{flag:'wx'});console.log('Wrote migration suggestions to '+out);}else{console.log(yaml.dump(result.value,{lineWidth:110}));console.log(JSON.stringify(report,null,2));}}
module.exports={migrate,inventory};
