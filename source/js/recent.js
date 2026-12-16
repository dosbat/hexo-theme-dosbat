(() => {
  'use strict';
  const panel = document.getElementById('recent-panel');
  const opener = document.getElementById('recent-open');
  if (!panel || !opener) return;
  const key = 'dosbat:recent:v1';
  const toolKey = 'dosbat-tools-recent-v1';
  const labels = { article:'文章', manual:'手册', tool:'工具' };
  const list = panel.querySelector('#recent-list');
  const resume = panel.querySelector('#recent-resume');
  const status = panel.querySelector('[role=status]');
  const clear = panel.querySelector('[data-clear]');
  const tabs = [...panel.querySelectorAll('[data-filter]')];
  const path = location.pathname;
  const body = document.querySelector('.paper [data-prose]');
  let filter = 'all';
  let confirming = false;
  let unavailable = false;

  function read() {
    try {
      const rows = JSON.parse(localStorage.getItem(key) || '[]');
      return Array.isArray(rows) ? rows.filter(row => {
        if (!row || !Object.hasOwn(labels,row.kind) || typeof row.title !== 'string' ||
            typeof row.path !== 'string' || !row.path.startsWith('/') || !Number.isFinite(row.at)) return false;
        try { return new URL(row.path,location.origin).origin === location.origin; }
        catch { return false; }
      }) : [];
    } catch (error) {
      unavailable = !(error instanceof SyntaxError);
      return [];
    }
  }
  function write(rows) {
    try {
      if (rows.length) localStorage.setItem(key,JSON.stringify(rows.slice(0,100)));
      else localStorage.removeItem(key);
      unavailable = false;
    } catch { unavailable = true; }
  }
  function visit(row) {
    const rows = read();
    const old = rows.find(item => item.path === row.path);
    write([{...row,at:Date.now(),position:old?.position}, ...rows.filter(item => item !== old)]);
  }

  // Only predefined catalog entries are eligible. Never read tool form values or the query string.
  const radar = document.querySelector('[data-recent-tools]');
  if (radar) {
    const catalog = JSON.parse(radar.dataset.recentTools);
    radar.addEventListener('dosbat:tool-view', event => {
      const entry = catalog.find(([view]) => view === event.detail);
      if (entry) visit({kind:'tool',title:entry[1],path:entry[2],tool:radar.dataset.radarKey+':'+entry[0]});
    });
  }
  const {kind,title,book} = panel.dataset;
  function restore() {
    const row = read().find(item => item.path === path);
    if (!body || !row?.position) return;
    const rect = body.getBoundingClientRect();
    scrollTo({top:scrollY + rect.top + rect.height * row.position - 80,behavior:'instant'});
  }
  if (kind && title) {
    visit({kind,title,book,path});
    addEventListener('pageshow',event => { if (event.persisted) visit({kind,title,book,path}); });
    if (body) {
      if (location.hash === '#recent-read') addEventListener('load',restore,{once:true});
      let timer;
      function remember() {
        clearTimeout(timer);
        const rows = read();
        const row = rows.find(item => item.path === path);
        if (!row) return;
        const rect = body.getBoundingClientRect();
        row.position = rect.bottom <= innerHeight + 10 ? 0 : Math.max(0,(80 - rect.top) / Math.max(1,rect.height));
        write(rows);
      }
      addEventListener('scroll',() => { clearTimeout(timer); timer = setTimeout(remember,350); },{passive:true});
      addEventListener('pagehide',remember);
    }
  }
  function forget(match,allTools=false) {
    const rows = read();
    const removed = rows.filter(match);
    write(rows.filter(item => !match(item)));
    if (unavailable) return;
    try {
      for (const row of removed) {
        if (row.kind === 'article') {
          localStorage.removeItem('dosbat:article:'+row.path+':heading');
          const hint = document.getElementById('guide-resume');
          if (row.path === path && hint) { hint.hidden=true; hint.dataset.forgotten='true'; }
        }
      }
      if (allTools) localStorage.removeItem(toolKey);
      else if (removed.some(row => row.tool)) {
        const ids = JSON.parse(localStorage.getItem(toolKey) || '[]');
        if (Array.isArray(ids)) localStorage.setItem(toolKey,JSON.stringify(ids.filter(id=>!removed.some(row=>row.tool===id))));
      }
    } catch {}
    window.dispatchEvent(new Event('dosbat:recent-changed'));
  }
  addEventListener('dosbat:forget-tools',()=>forget(row=>row.kind==='tool',true));
  function day(date) {
    const now = new Date();
    if (date.toDateString() === now.toDateString()) return '今天';
    now.setDate(now.getDate()-1);
    return date.toDateString() === now.toDateString() ? '昨天' : date.toLocaleDateString('zh-CN');
  }
  function resetClear() {
    confirming = false;
    clear.textContent = '清除全部';
    status.textContent = unavailable ? '浏览器未允许保存记录' : '仅保存在本机浏览器';
  }
  function render() {
    const rows = read();
    resetClear();
    clear.disabled = !rows.length;
    tabs.forEach(tab=>tab.setAttribute('aria-pressed',String(tab.dataset.filter===filter)));
    const visible = rows.filter(row=>filter==='all'||row.kind===filter);
    const last = visible.find(row=>row.kind!=='tool' && row.position>0);
    resume.hidden = !last;
    if (last) {
      resume.href = last.path+'#recent-read';
      resume.querySelector('strong').textContent = last.title;
    }
    list.replaceChildren();
    let group;
    for (const row of visible) {
      const date = new Date(row.at);
      const label = day(date);
      if (label !== group) {
        const heading = document.createElement('h3');
        heading.textContent = group = label;
        list.append(heading);
      }
      const node = panel.querySelector('template').content.firstElementChild.cloneNode(true);
      node.querySelector('a').href = row.path;
      node.querySelector('[data-icon="'+row.kind+'"]').hidden = false;
      node.querySelector('b').textContent = row.title;
      node.querySelector('small').textContent = row.book && row.title!==row.book ? row.book : labels[row.kind];
      node.querySelector('time').textContent = date.toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false});
      const remove = node.querySelector('button');
      remove.setAttribute('aria-label','删除记录 '+row.title);
      remove.onclick = () => {
        const pos = visible.indexOf(row);
        forget(item=>item.path===row.path);
        render();
        const buttons = list.querySelectorAll('button');
        (buttons[pos] || buttons[pos-1] || tabs.find(tab=>tab.dataset.filter===filter)).focus({preventScroll:true});
      };
      list.append(node);
    }
    if (!visible.length) {
      const empty = document.createElement('p');
      empty.textContent = unavailable ? '请允许浏览器使用本地存储后重试。' :
        filter==='all' ? '浏览文章、查阅手册或打开工具后，记录会出现在这里。' : '暂无'+labels[filter]+'记录';
      list.append(empty);
    }
  }
  tabs.forEach(tab=>tab.onclick=()=>{filter=tab.dataset.filter;render();list.scrollTop=0;});
  clear.onclick = () => {
    if (!confirming) {
      confirming = true;
      status.textContent = '清除所有分类的记录和阅读位置？';
      clear.textContent = '确认清除';
      return;
    }
    forget(()=>true,true);
    render();
  };
  opener.onclick = () => {
    filter='all';
    render();
    panel.showModal();
    list.scrollTop=0;
  };
  panel.querySelector('[data-close]').onclick=()=>panel.close();
  panel.addEventListener('click',event=>{
    const link = event.target.closest('a');
    if (link) {
      panel.close();
      if (link===resume && link.pathname===path) {event.preventDefault();restore();}
    } else if (event.target===panel) {
      const rect=panel.getBoundingClientRect();
      if(event.clientX<rect.left||event.clientX>rect.right||event.clientY<rect.top||event.clientY>rect.bottom) panel.close();
    } else if (event.target!==clear && confirming) resetClear();
  });
  addEventListener('storage',event=>{if(panel.open && (!event.key||event.key===key))render();});
})();
