'use strict';
const {escapeHTML}=require('hexo-util');
hexo.extend.filter.register('after_post_render',function(data){
  if(!data.content||data.content.includes('class="code-window"'))return data;
  data.content=data.content.replace(/<figure class="highlight\s*([^\"]*)">[\s\S]*?<\/figure>/g,(figure,classes)=>{
    const lang=escapeHTML((classes.trim().split(/\s+/)[0]||'text').toUpperCase());
    return '<div class="code-window"><div class="code-window-head"><span class="code-window-dots" aria-hidden="true"><i></i><i></i><i></i></span><span class="code-language">'+lang+'</span><button class="code-copy js-only" type="button" aria-label="复制代码">复制</button></div>'+figure+'</div>';
  });
  return data;
});
