'use strict';
const {escapeHTML}=require('hexo-util');
const copySvg='<svg class="code-copy-ico is-copy" viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2.5"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg><svg class="code-copy-ico is-check" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';
hexo.extend.filter.register('after_post_render',function(data){
  if(!data.content||data.content.includes('class="code-window"'))return data;
  data.content=data.content.replace(/<figure class="highlight\s*([^\"]*)">[\s\S]*?<\/figure>/g,(figure,classes)=>{
    const lang=escapeHTML((classes.trim().split(/\s+/)[0]||'text').toUpperCase());
    return '<div class="code-window"><div class="code-window-head"><span class="code-language">'+lang+'</span><button class="code-copy js-only" type="button" aria-label="复制代码">'+copySvg+'<span>复制</span></button></div>'+figure+'</div>';
  });
  return data;
});
