'use strict';
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const data=require('../lib/content');
const description=require('../lib/description');
const assetVersionCache=new Map();
const themeSourceDir=path.resolve(__dirname,'../source');
const radarPartialDir=path.resolve(__dirname,'../layout/_partial/radar');
const radarPaneCache=new Map();
function countRadarPanes(section){
  const file=({toolbox:'calc',net:'mirrors'}[section]||section)+'.ejs';
  if(radarPaneCache.has(file))return radarPaneCache.get(file);
  let count=0;
  try{
    const html=fs.readFileSync(path.join(radarPartialDir,file),'utf8');
    count=(html.match(/data-view-pane="[^"]+"/g)||[]).length;
  }catch{}
  radarPaneCache.set(file,count);
  return count;
}
hexo.extend.helper.register('ds_asset',function(relPath){
  const clean=String(relPath||'').replace(/^\/+/,'');
  let hash=assetVersionCache.get(clean);
  if(hash===undefined){
    try{
      const buf=fs.readFileSync(path.join(themeSourceDir,clean));
      hash=crypto.createHash('sha256').update(buf).digest('hex').slice(0,8);
    }catch{hash='';}
    assetVersionCache.set(clean,hash);
  }
  return this.url_for(clean)+(hash?'?v='+hash:'');
});
hexo.extend.helper.register('ds_description',description.html);
hexo.extend.filter.register('after_init',function(){hexo.theme.config=data.config(hexo.theme.config);});
hexo.extend.filter.register('before_generate',function(){assetVersionCache.clear();radarPaneCache.clear();hexo.dosbatSearch=null;data.docTree(hexo.locals.get('pages'));});
hexo.extend.helper.register('ds_tool_count',function(){
  const seen=new Set();
  let total=0;
  for(const p of this.site.pages.toArray()){
    if(p.layout!=='radar'||!p.radar_section)continue;
    const sec=String(p.radar_section);
    if(sec==='resources'||sec==='toolbox'||seen.has(sec))continue;
    seen.add(sec);
    total+=countRadarPanes(sec);
  }
  if(total>0)return total;
  return this.theme.toolbox?.enable?6:0;
});
hexo.extend.helper.register('ds_config',function(){return data.config(this.theme);});
hexo.extend.helper.register('ds_text',value=>data.plain(description.text(value)));
hexo.extend.helper.register('ds_summary',p=>data.plain(description.text(p.description)||p.excerpt||p.content).slice(0,140));
hexo.extend.helper.register('ds_minutes',p=>Math.max(1,Math.ceil(data.plain(p.content).length/450)));
hexo.extend.helper.register('ds_updated',p=>data.effectiveDate(p));
hexo.extend.helper.register('ds_posts',function(){return this.site.posts.sort('date',-1).toArray();});
hexo.extend.helper.register('ds_recent',function(){return this.site.posts.toArray().sort((a,b)=>Number(data.effectiveDate(b))-Number(data.effectiveDate(a))||Number(b.date)-Number(a.date)||a.path.localeCompare(b.path));});
hexo.extend.helper.register('ds_docs',function(){return data.documents(this.site.pages);});
hexo.extend.helper.register('ds_doc_tree',function(){return data.docTree(this.site.pages);});
hexo.extend.helper.register('ds_series',function(){return data.seriesPages(this.site.posts,this.site.pages);});
const tagTones = new Map([
  ['linux', 'success'], ['运维', 'success'], ['系统运维', 'success'], ['正常', 'success'],
  ['ai', 'info'], ['ai 工具', 'info'], ['人工智能', 'info'], ['新星', 'info'], ['热门', 'info'],
  ['警告', 'warning'], ['延迟', 'warning'], ['重点提示', 'warning'],
  ['高危漏洞', 'danger'], ['宕机', 'danger'], ['报错', 'danger']
]);
hexo.extend.helper.register('ds_tag_tone', name => tagTones.get(String(name || '').trim().toLowerCase()) || '');

hexo.extend.helper.register('ds_tags',function(){return this.site.tags.toArray().filter(t=>t.length).sort((a,b)=>b.length-a.length||a.name.localeCompare(b.name,'zh-CN'));});
hexo.extend.helper.register('ds_domains',function(){return (this.theme.domains||[]).map(d=>{const category=this.site.categories.findOne({name:d.name});return {...d,path:category?category.path:'categories/',count:category?category.length:0};});});
hexo.extend.helper.register('ds_first_date',function(){const all=this.site.posts.sort('date',1).toArray();return this.theme.since||(all.length?all[0].date.toISOString():new Date().toISOString());});
hexo.extend.helper.register('ds_months',function(){const groups=new Map();this.site.posts.sort('date',1).toArray().forEach(p=>{const m=this.date(p.date,'YYYY-MM');groups.set(m,(groups.get(m)||0)+1);});return [...groups].slice(-5);});
hexo.extend.helper.register('ds_related',function(p){return data.related(p,[...this.site.posts.toArray(),...data.documents(this.site.pages)],3);});
hexo.extend.helper.register('ds_search_meta',function(){if(!hexo.dosbatSearch){const items=data.searchItems(this.site.posts.sort('date',-1),this.site.pages,p=>this.url_for(p));hexo.dosbatSearch={items,version:data.version(items)};}return hexo.dosbatSearch;});
