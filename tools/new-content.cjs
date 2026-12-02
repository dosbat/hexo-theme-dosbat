'use strict';
const fs=require('node:fs'),path=require('node:path');
const args=process.argv.slice(2),get=name=>{const at=args.indexOf('--'+name);return at>=0?args[at+1]:undefined};
const site=get('site'),type=get('type'),title=get('title'),slug=get('slug');
if(!site||!['troubleshooting','runbook','postmortem'].includes(type)||!title||!slug||!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)){
 console.error('Usage: node tools/new-content.cjs --site <Hexo root> --type troubleshooting|runbook|postmortem --title "标题" --slug lower-case-slug');process.exit(1);
}
const root=path.resolve(site);if(!fs.existsSync(path.join(root,'_config.yml')))throw Error('Not a Hexo site root: '+root);
const target=path.join(root,'source',type==='runbook'?'docs':'_posts',slug+'.md');
const text=fs.readFileSync(path.resolve(__dirname,'../scaffolds',type+'.md'),'utf8').replaceAll('{{ title }}',JSON.stringify(title)).replaceAll('{{ date }}',new Date().toISOString());
fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,text,{flag:'wx'});console.log('Created '+target);
