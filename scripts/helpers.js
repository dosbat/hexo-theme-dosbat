'use strict';
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const data=require('../lib/content');
const description=require('../lib/description');
const assetVersionCache=new Map();
const themeSourceDir=path.resolve(__dirname,'../source');
const catalog=require('../lib/tool-catalog');
const articleTools=require('../lib/article-tools');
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
hexo.extend.filter.register('before_generate',function(){assetVersionCache.clear();hexo.dosbatSearch=null;data.docTree(hexo.locals.get('pages'));});
hexo.extend.helper.register('ds_tool_count',function(){
  const total=catalog.available(this.site.pages.toArray()).length;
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
  ['正常', 'success'],
  ['新星', 'info'], ['热门', 'info'],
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

hexo.extend.helper.register('ds_tool_catalog',function(){return {groups:catalog.groups,tools:catalog.available(this.site.pages.toArray())};});
hexo.extend.helper.register('ds_tool_navigation',function(){return catalog.navigation(this.site.pages.toArray());});

hexo.extend.helper.register('ds_article_tools',function(post){
  const preset = post.quick_summary || this.site.data.article_guides?.[post.title] || {};
  const tools = this.ds_tool_catalog().tools;
  let configured = post.related_tools ?? preset.related_tools;
  if (configured == null && Array.isArray(preset.resources)) {
    configured = preset.resources.map(([,path])=>tools.find(tool=>tool.path===path)?.id).filter(Boolean);
    if (!configured.length) configured = undefined;
  }
  return articleTools({
    title:post.title || '', tags:post.tags?.toArray().map(tag=>tag.name) || [],
    description:data.plain(post.description || ''), configured
  },tools);
});

hexo.extend.helper.register('ds_reading_guide',function(post){
  const preset = post.quick_summary || this.site.data.article_guides?.[post.title] || {};
  const headings = [...post.content.matchAll(/<h[1-6]\b[^>]*\bid="([^"]+)"[^>]*>([\s\S]*?)<\/h[1-6]>/gi)]
    .map(([,id,text])=>({id:data.plain(id),title:data.plain(text).replace(/^(?:[一二三四五六七八九十]+、|\d+[、.． ]+)\s*/, '')}));
  const jumps = [];
  function add(heading,label){
    if(heading && jumps.length<2 && !jumps.some(j=>j.id===heading.id || j.label===label))
      jumps.push({id:heading.id,label});
  }
  add(headings.find(h=>h.id===preset.solution || /^(解决方法|解决步骤|解决方案|推荐方案一)/.test(h.title)), '查看解决方法');
  const verify = headings.find(h=>h.id===preset.verify || /验证|^测试$|^测试连接|^排查验证/.test(h.title));
  if(!jumps.length){
    const start = headings.find(h=>/实现步骤|标准实现|配置示例|^配置$|^安装|^部署|^示例|^实例$|^案例$|^实验环境|^参数$|^对比表|^基本操作|^参考配置/.test(h.title));
    add(start, start?.title.length<=12 ? start.title : '查看步骤');
  }
  add(verify,verify?.title.length<=12 ? verify.title : '查看验证');
  for(const h of headings){
    if(/参考答案|注意事项|清单|速查|总结|常见问题|常见误区|替代方案|排错命令/.test(h.title))
      add(h,h.title.length<=12 ? h.title : h.title.match(/参考答案|注意事项|清单|速查|总结|常见问题|常见误区|替代方案|排错命令/)[0]);
  }
  if (jumps.length<2 && !verify) {
    for (const h of headings) {
      if (/示例|实例$|案例$|备份数据库|备份特定表|速算表|拓扑图|恢复|还原|^测试|^查找|配置指|^环境准备|学习计划|^终端快捷键|^查看控制组|^常用命令|^Docker.*迁移|^设备与网络|^配置与系统|^可用镜像地址|^创建资源|^打印容器日志|^填空题|^简答题|^参考答案|^相关参数|^结论|^启动和停止容器|^检测项|检测项总览/.test(h.title) && h.title.length<=13)
        add(h,h.title);
      if(jumps.length===2) break;
    }
  }
  if(!jumps.length) add({id:'guide-body'},/题库/.test(post.title)?'开始练习':'阅读正文');
  const label = /题库|认证考试|面试题|真题/.test(post.title) ? '练习要点' :
    /速查|备忘|清单|常用命令|词汇/.test(post.title) ? '速查要点' :
    jumps.some(j=>j.label==='查看解决方法') || preset.solution ? '快速结论' : '阅读要点';
  return {...preset,label,jumps,feedback:preset.feedback || this.theme.article_feedback,
    cause:preset.cause || this.ds_summary(post)};
});
