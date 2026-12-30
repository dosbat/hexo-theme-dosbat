(() => {
  'use strict';
  const $ = (selector,root=document) => root.querySelector(selector);
  const all = (selector,root=document) => [...root.querySelectorAll(selector)];
  const node = (tag,text) => {
    const el=document.createElement(tag);
    el.textContent=text;
    return el;
  };
  const read = key => { try { return localStorage.getItem(key); } catch { return null; } };
  function array(key) {
    try {
      const items=JSON.parse(read(key));
      return Array.isArray(items) ? items.filter(x=>typeof x==='string') : [];
    } catch { return []; }
  }
  function viewSwitch(root,key,defaultView) {
    const buttons=all('[data-layout]',root);
    function apply(view) {
      root.classList.toggle('compact-view',view==='list');
      buttons.forEach(b=>b.setAttribute('aria-pressed',b.dataset.layout===view));
    }
    apply(read(key)||defaultView);
    buttons.forEach(b=>b.onclick=()=>{
      apply(b.dataset.layout);
      try { localStorage.setItem(key,b.dataset.layout); } catch {}
    });
  }

  if ($('.toolbox')) viewSwitch($('.toolbox'),'dosbat:tool-view','cards');

  function articles() {
    const root=$('.library-content'), grid=$('.article-card-grid',root);
    const query=$('.row-query'), sort=$('.row-controls select'), pager=$('.row-pager');
    const cards=all('.article-row',grid).map(el=>({el, text:el.textContent.toLowerCase(), ...$('.row-date',el).dataset}));
    const count=$('.library-count > span');
    const categoryLinks=all('.library-filters a,.library-sidebar .category-link');
    const size=16;
    let page=1;
    viewSwitch(root,'dosbat:article-view',matchMedia('(max-width:760px)').matches?'list':'cards');
    function state(url,withPage) {
      for(const [key,value] of [['q',query.value.trim()],['sort',sort.value==='updated'?'updated':''],['page',withPage&&page>1?page:'']]) {
        if(value) url.searchParams.set(key,value);
        else url.searchParams.delete(key);
      }
      return url.href;
    }
    function render() {
      const terms=query.value.trim().toLowerCase().split(/\s+/);
      const matches=cards.filter(c=>terms.every(word=>c.text.includes(word)));
      matches.sort((a,b)=>b[sort.value]-a[sort.value] || b.published-a.published);
      const pages=Math.ceil(matches.length/size);
      page=Math.max(1,Math.min(page,pages));
      const shown=matches.slice((page-1)*size,page*size);
      grid.replaceChildren(...shown.map(c=>c.el));
      if(!matches.length) grid.append(node('p','没有匹配的文章，试试其他关键词。'));
      count.textContent='共 '+matches.length+' 篇';
      pager.hidden=pages<2;
      pager.replaceChildren();
      function link(label,n) {
        const b=node('button',label);
        b.disabled=n<1 || n>pages;
        if(n===page) b.setAttribute('aria-current','page');
        b.onclick=()=>{
          page=n;
          render();
          $('.library-count').scrollIntoView({block:'start'});
          pager.querySelector('[aria-current]').focus({preventScroll:true});
        };
        pager.append(b);
      }
      link('上一页',page-1);
      for(let n=1;n<=pages;n++) {
        if(n===1 || n===pages || Math.abs(page-n)<=1) link(n,n);
        else if(Math.abs(page-n)===2) pager.append(node('span','…'));
      }
      link('下一页',page+1);
      categoryLinks.forEach(a=>a.href=state(new URL(a.href),false));
      const url=state(new URL(location.href),true);
      if(url!==location.href) history.replaceState(history.state,'',url);
    }
    function restore() {
      const params=new URLSearchParams(location.search);
      query.value=params.get('q')||'';
      sort.value=params.get('sort')==='updated'?'updated':'published';
      page=parseInt(params.get('page'),10)||1;
      render();
    }
    query.oninput=sort.onchange=()=>{page=1;render();};
    window.addEventListener('popstate',restore);
    restore();
  }
  if($('.row-query')) articles();

  // Retain the original per-article keys and toolbox IDs.
  const panel=$('#saved-panel'), list=$('#saved-list'), query=$('#saved-query');
  const status=$('[role=status]',panel);
  const labels={article:'文章',manual:'手册',tool:'工具',site:'网站'};
  const toolsKey='dosbat-tools-favorites-v1';
  const aliases={calc:'calc:cron',probe:'probe:whois',dev:'dev:encode',electric:'elec:power',finance:'fin:vat',util:'util:cve',lifecycle:'lifecycle:systems',ai:'ai:rank',deals:'deals:prices'};
  const toolIds=()=>new Set(array(toolsKey).map(id=>id.startsWith('mod:') && aliases[id.slice(4)] || id));
  const storageKey=r=>'dosbat:'+r.kind+':'+r.path;
  const catalog=new Map();
  let filter='all', catalogReady=false;
  const current=$('#recent-panel').dataset;
  const here={kind:current.kind,path:location.pathname,title:current.title};
  const saveCurrent=$('.save-current',panel);
  function valid(r) {
    if(!r || typeof r.path!=='string' || !r.path || r.path.length>4096 ||
       typeof r.title!=='string' || !r.title.trim() || r.title.length>600) return false;
    try {
      if(r.kind==='tool') return catalog.has(r.id);
      const url=new URL(r.path,location.origin);
      if(url.username || url.password) return false;
      if(r.kind==='site') return /^https?:\/\//i.test(r.path) && ['https:','http:'].includes(url.protocol);
      // Reading progress uses the article key plus a :heading suffix.
      if(r.kind==='article' && r.path.endsWith(':heading')) return false;
      return ['article','manual'].includes(r.kind) && r.path.startsWith('/') &&
        !/^\/[\\/]/.test(r.path) && url.origin===location.origin && !url.search && !url.hash;
    } catch { return false; }
  }
  function records() {
    const rows=[];
    for(const key of Object.keys(localStorage)) {
      const match=/^dosbat:(article|manual|site):(.+)$/.exec(key);
      if(!match) continue;
      const r={kind:match[1],path:match[2],title:read(key)};
      if(valid(r)) rows.push(r);
    }
    for(const id of toolIds()) if(catalog.has(id)) rows.push(catalog.get(id));
    return rows;
  }
  function notify(message,undo) {
    window.dispatchEvent(new CustomEvent('dosbat:notice',{detail:{message,undo}}));
  }
  function change(r,active) {
    try {
      if(r.kind==='tool') {
        const ids=toolIds();
        if(active) ids.add(r.id); else ids.delete(r.id);
        localStorage.setItem(toolsKey,JSON.stringify([...ids]));
      } else if(active) localStorage.setItem(storageKey(r),r.title);
      else localStorage.removeItem(storageKey(r));
      window.dispatchEvent(new Event('dosbat:saved'));
      status.textContent='仅保存在本机浏览器';
      notify(active?'已收藏':'已取消收藏',active?null:()=>change(r,true));
      return true;
    } catch {
      status.textContent='无法保存，请检查浏览器存储权限';
      notify(status.textContent);
      return false;
    }
  }
  window.addEventListener('dosbat:toggle-save',e=>{
    const r=e.detail;
    const active=r.kind==='tool'?toolIds().has(r.id):!!read(storageKey(r));
    change(r,!active);
  });
  function refresh() {
    if(saveCurrent) {
      const active=!!read(storageKey(here));
      saveCurrent.setAttribute('aria-pressed',active);
      $('span',saveCurrent).textContent=(active?'已收藏当前':'收藏当前')+labels[here.kind];
    }
    if(!panel.open) return;
    const term=query.value.trim().toLowerCase();
    let rows;
    try { rows=records(); }
    catch { list.replaceChildren(node('p','浏览器未允许本地存储')); return; }
    list.replaceChildren();
    all('[data-kind-filter]',panel).forEach(b=>b.setAttribute('aria-pressed',filter===b.dataset.kindFilter));
    for(const r of rows) {
      if(filter!=='all' && filter!==r.kind || !(r.title+' '+r.path).toLowerCase().includes(term)) continue;
      const row=node('div',''), a=node('a',''), copy=node('span','');
      row.className='recent-row';
      a.href=r.path;
      if(r.kind==='site') { a.target='_blank'; a.rel='noopener noreferrer'; }
      copy.className='recent-copy';
      copy.append(node('b',r.title),node('small',labels[r.kind]+' · '+(r.kind==='site'?new URL(r.path).hostname:r.path)));
      a.append(copy);
      const remove=node('button','取消收藏');
      remove.setAttribute('aria-label','取消收藏 '+r.title);
      remove.onclick=()=>change(r,false);
      row.append(a,remove);
      list.append(row);
    }
    if(!list.children.length) {
      list.append(node('p',term?'没有匹配的收藏，试试其他关键词':'点击文章、手册、工具或网站上的星标，保存到这里。'));
      if(!term) {
        const links=node('nav','');
        links.className='saved-picks';
        for(const [name,path] of [['技术文章','articles/'],['技术手册','manuals/'],['在线工具','tools/'],['网址导航','favorites/']]) {
          const link=node('a',name);
          link.href=new URL(path,new URL(panel.dataset.tools,location.href)).href;
          links.append(link);
        }
        list.append(links);
      }
    }
  }
  if(saveCurrent) saveCurrent.onclick=()=>change(here,!read(storageKey(here)));
  $('#saved-open').onclick=async()=>{
    filter='all';
    query.value='';
    status.textContent='仅保存在本机浏览器';
    panel.showModal();
    refresh();
    query.focus();
    if(catalogReady) return;
    const actions=all('[data-import],[data-export]',panel);
    actions.forEach(b=>b.disabled=true);
    try {
      const res=await fetch(panel.dataset.tools);
      if(!res.ok) throw Error();
      for(const tool of await res.json()) catalog.set(tool.id,{...tool,kind:'tool'});
      catalogReady=true;
      refresh();
    } catch { status.textContent='工具目录加载失败，请重新打开'; }
    actions.forEach(b=>b.disabled=!catalogReady);
  };
  $('[data-dismiss]',panel).onclick=()=>panel.close();
  panel.onclick=e=>{ if(e.target===panel) panel.close(); };
  query.oninput=refresh;
  all('[data-kind-filter]',panel).forEach(b=>b.onclick=()=>{filter=b.dataset.kindFilter;refresh();});
  window.addEventListener('dosbat:saved',refresh);
  window.addEventListener('storage',refresh);
  $('[data-export]',panel).onclick=()=>{
    try {
      const data=JSON.stringify({version:1,items:records()},null,2);
      const a=node('a','');
      a.href=URL.createObjectURL(new Blob([data],{type:'application/json'}));
      a.download='dosbat-favorites.json';
      a.click();
      setTimeout(()=>URL.revokeObjectURL(a.href),1000);
    } catch { status.textContent='无法导出，请检查存储权限'; }
  };
  const file=$('input[type=file]',panel);
  $('[data-import]',panel).onclick=()=>file.click();
  file.onchange=async()=>{
    const input=file.files[0];
    if(!input) return;
    file.value='';
    try {
      if(input.size>5*1024*1024) throw Error();
      const data=JSON.parse(await input.text());
      if(data.version!==1 || !Array.isArray(data.items) || !data.items.every(valid)) throw Error();
      const ids=toolIds();
      let n=0;
      for(const r of data.items) {
        if(r.kind==='tool') {
          if(!ids.has(r.id)){ ids.add(r.id); n++; }
        } else if(!read(storageKey(r))) {
          localStorage.setItem(storageKey(r),r.title);
          n++;
        }
      }
      if(ids.size!==toolIds().size) localStorage.setItem(toolsKey,JSON.stringify([...ids]));
      filter='all';
      query.value='';
      status.textContent='已新增 '+n+' 项，重复项已跳过';
    } catch { status.textContent='导入失败，请检查文件或存储空间'; }
    window.dispatchEvent(new Event('dosbat:saved'));
  };

  const radar=$('[data-recent-tools]'), star=$('#save-tool');
  if(radar && star) {
    const tools=JSON.parse(radar.dataset.recentTools);
    let active;
    function showTool() {
      star.hidden=!active;
      if(!active) return;
      const saved=toolIds().has(active[3]);
      star.setAttribute('aria-pressed',saved);
      $('span',star).textContent=saved?'已收藏':'收藏工具';
      star.title=(saved?'取消收藏':'收藏')+active[1];
    }
    function selectTool(view) {
      active=tools.find(entry=>entry[0]===view);
      showTool();
    }
    radar.addEventListener('dosbat:tool-view',e=>selectTool(e.detail));
    selectTool(new URLSearchParams(location.search).get('view')||radar.dataset.firstView);
    star.onclick=()=>{
      const id=active[3];
      if(!change({kind:'tool',id},!toolIds().has(id))) $('span',star).textContent='存储不可用';
    };
    window.addEventListener('storage',showTool);
    window.addEventListener('dosbat:saved',showTool);
    window.addEventListener('pageshow',showTool);
  }

  function sites() {
    const root=$('.bookmarks-page'), shelf=$('.site-shelf'), jump=$('#site-jump');
    const recentKey='dosbat:recent-sites';
    const cards=all('.bookmark-card',root).map(a=>({
      a,star:$('.site-star',a.parentElement),
      row:{kind:'site',path:a.href,title:$('b',a).textContent}
    }));
    viewSwitch(root,'dosbat:site-view',matchMedia('(max-width:760px)').matches?'list':'cards');
    function shortcuts() {
      shelf.replaceChildren();
      const favorites=cards.filter(({star,row})=>{
        const active=!!read(storageKey(row));
        star.setAttribute('aria-pressed',active);
        star.title=active?'取消收藏':'收藏网站';
        star.setAttribute('aria-label',(active?'取消收藏':'收藏')+row.title);
        return active;
      });
      const recent=array(recentKey).map(path=>cards.find(c=>c.row.path===path)).filter(Boolean);
      function line(title,items) {
        if(!items.length) return;
        const box=node('div','');
        box.append(node('strong',title));
        for(const {a,row} of items.slice(0,6)) {
          const link=node('a',row.title);
          link.href=a.href;
          link.target='_blank';
          link.rel='noopener noreferrer';
          link.onclick=()=>visit(row.path);
          box.append(link);
        }
        shelf.append(box);
      }
      line('置顶常用',favorites);
      line('最近访问',recent);
      shelf.hidden=!shelf.children.length;
      sortSites();
    }
    const order = $('#site-order');
    const byName = new Intl.Collator('zh-CN', {numeric:true,sensitivity:'base'});
    const groups = all('.bookmark-grid',root).map(grid => ({
      grid, items:all('[data-bookmark-wrap]',grid).map(wrap => ({
        wrap, title:$('.bookmark-card-title b',wrap).textContent, star:$('.site-star',wrap)
      }))
    }));
    function sortSites() {
      for (const {grid,items} of groups) {
        const sorted = [...items].sort((a,b) => order.value === 'name'
          ? byName.compare(a.title,b.title)
          : Number(b.star.ariaPressed === 'true') - Number(a.star.ariaPressed === 'true'));
        sorted.forEach(({wrap},i) => {
          if (grid.children[i] !== wrap) grid.insertBefore(wrap,grid.children[i]);
        });
      }
    }
    order.onchange = sortSites;
    function visit(path) {
      try {
        const paths=[path,...array(recentKey).filter(p=>p!==path)].slice(0,6);
        localStorage.setItem(recentKey,JSON.stringify(paths));
        setTimeout(shortcuts,0);
      } catch {}
    }
    for(const {a,star,row} of cards) {
      a.addEventListener('click',()=>visit(row.path));
      a.addEventListener('auxclick',e=>{if(e.button===1) visit(row.path);});
      star.onclick=()=>{
        if(!change(row,!read(storageKey(row)))) star.title='浏览器未允许本地存储';
      };
    }
    const syncGroups=()=>{
      for(const opt of [...jump.options].slice(1)) opt.disabled=document.getElementById(opt.value).hidden;
    };
    const observer=new MutationObserver(syncGroups);
    all('.bookmark-group').forEach(group=>observer.observe(group,{attributes:true,attributeFilter:['hidden']}));
    syncGroups();
    jump.onchange=()=>{
      if(jump.value) location.hash=jump.value;
      jump.value='';
    };
    window.addEventListener('dosbat:saved',shortcuts);
    window.addEventListener('storage',shortcuts);
    window.addEventListener('pageshow',shortcuts);
    shortcuts();
  }
  if($('#site-jump')) sites();
})();
