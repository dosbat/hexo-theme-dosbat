'use strict';
const fs=require('node:fs'),path=require('node:path'),Hexo=require('hexo');
const root=path.resolve(__dirname,'..'),base=path.join(root,'.site-build');
const portIndex=process.argv.indexOf('--port');
const requestedPort=portIndex>=0?Number(process.argv[portIndex+1]):4000;
if(!Number.isInteger(requestedPort)||requestedPort<1||requestedPort>65535)throw Error('Invalid --port value');
if(path.dirname(base)!==root||path.basename(base)!=='.site-build')throw Error('Unsafe site build path');
fs.rmSync(base,{recursive:true,force:true});fs.mkdirSync(base,{recursive:true});
for(const name of ['_config.yml','_config.dosbat.yml','source'])fs.cpSync(path.join(root,'site',name),path.join(base,name),{recursive:true});
const theme=path.join(base,'themes/dosbat');fs.mkdirSync(theme,{recursive:true});
for(const name of ['_config.yml','layout','lib','scripts','source','handbooks'])fs.cpSync(path.join(root,name),path.join(theme,name),{recursive:true});
// Collect actual Git history before rendering, including the currently deployed commit.
const {execFileSync}=require('node:child_process');
const commitAt = directory => execFileSync('git', ['-C', directory, 'rev-parse', 'HEAD'], {encoding:'utf8'}).trim();
const release = {
  themeCommit: commitAt(root),
  contentCommit: commitAt(path.join(root,'site')),
  builtAt: new Date().toISOString(),
  dataPreparedAt: null
};
const changelog=[];
for(const [directory,source] of [[root,'主题'],[path.join(root,'site'),'站点内容']]){
  try {
    const raw=execFileSync('git',['-C',directory,'log','--no-merges','--format=%H%x1f%aI%x1f%s'],{encoding:'utf8',maxBuffer:32*1024*1024});
    for(const line of raw.trim().split('\n')){
      if(!line)continue;
      const [sha,date,...subject]=line.split('\x1f');
      changelog.push({sha,date,subject:subject.join('\x1f'),source});
    }
  } catch(error){throw Error('Cannot collect changelog for '+source+': '+error.message);}
}
changelog.sort((a,b)=>b.date.localeCompare(a.date));
fs.mkdirSync(path.join(base,'source/_data'),{recursive:true});
fs.writeFileSync(path.join(base,'source/_data/changelog.json'),JSON.stringify(changelog));
const deps=Object.fromEntries(Object.entries(require('../package.json').devDependencies).filter(([name])=>name.startsWith('hexo-')));
fs.writeFileSync(path.join(base,'package.json'),JSON.stringify({name:'dosbat-blog',private:true,hexo:{},dependencies:deps}));
async function minifyAssets(pubDir){
  let esbuild;
  try { esbuild=require('esbuild'); } catch { return; }
  let before=0, after=0, count=0;
  for (const [sub, loader] of [['css','css'],['js','js']]) {
    const dir=path.join(pubDir,sub);
    if (!fs.existsSync(dir)) continue;
    for (const entry of fs.readdirSync(dir,{withFileTypes:true})) {
      if (!entry.isFile() || !entry.name.endsWith('.'+loader) || entry.name.endsWith('.min.'+loader)) continue;
      const fp=path.join(dir,entry.name);
      const raw=fs.readFileSync(fp,'utf8');
      const res=esbuild.transformSync(raw,{loader,minify:true,target:loader==='js'?'es2020':undefined});
      before+=Buffer.byteLength(raw);
      after+=Buffer.byteLength(res.code);
      fs.writeFileSync(fp,res.code,'utf8');
      count++;
    }
  }
  if (count) console.log(`Minified ${count} assets: ${(before/1024).toFixed(1)}KB -> ${(after/1024).toFixed(1)}KB (-${((1-after/before)*100).toFixed(1)}%)`);
}
async function buildSearch(){
  const pagefind=await import('pagefind');
  try {
    const {index,errors}=await pagefind.createIndex({keepIndexUrl:false});
    if(!index||errors.length)throw Error(errors.join('\n')||'Pagefind could not create an index');
    const output=path.join(base,'public');
    const added=await index.addDirectory({path:output});
    if(added.errors.length||!added.page_count)throw Error(added.errors.join('\n')||'Pagefind found no pages');
    const written=await index.writeFiles({outputPath:path.join(output,'pagefind')});
    if(written.errors.length)throw Error(written.errors.join('\n'));
    console.log('Pagefind processed '+added.page_count+' pages.');
  } finally {
    await pagefind.close();
  }
}
(async()=>{const hexo=new Hexo(base);let errors=0;const log=hexo.log.error.bind(hexo.log);hexo.log.error=(...args)=>{errors++;log(...args);};try{await hexo.init();await hexo.call('generate',{force:true});if(errors)throw Error('Hexo reported '+errors+' errors');await minifyAssets(path.join(base,'public'));await buildSearch();fs.writeFileSync(path.join(base,'public','release.json'),JSON.stringify(release,null,2)+'\n');if(process.argv.includes('--serve'))await hexo.call('server',{port:requestedPort,static:true});}finally{if(!process.argv.includes('--serve'))await hexo.exit();}})().catch(error=>{console.error(error);process.exitCode=1;});