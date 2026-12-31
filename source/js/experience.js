(() => {
  'use strict';
  const readingPanel=document.querySelector('.reading-settings');
  if(readingPanel){
    const panel = readingPanel.querySelector('.reading-panel');
    const header = document.querySelector('header.top');
    let placementFrame;
    function placePanel() {
      cancelAnimationFrame(placementFrame);
      if (!readingPanel.open || !readingPanel.closest('.floating')) return;
      placementFrame = requestAnimationFrame(() => {
        if (!readingPanel.open || !readingPanel.closest('.floating')) return;
        const top = Math.max(12, (header?.getBoundingClientRect().bottom || 0) + 12);
        const bottom = innerHeight - 12;
        panel.style.setProperty('--reading-panel-height', Math.max(0, bottom - top) + 'px');
        const anchor = readingPanel.getBoundingClientRect();
        const height = panel.offsetHeight;
        const panelTop = Math.max(top, Math.min(anchor.bottom - height, bottom - height));
        panel.style.setProperty('--reading-panel-top', panelTop - anchor.top + 'px');
        panel.style.setProperty('--reading-panel-bottom', 'auto');
      });
    }
    readingPanel.addEventListener('toggle', placePanel);
    addEventListener('resize', placePanel);
    addEventListener('scroll', placePanel, {passive:true});
    const settings={font:'16',leading:'1.8',width:'800',code:'14',toc:true};
    try { Object.assign(settings,JSON.parse(localStorage.getItem('dosbat:reading-settings')||'{}')); } catch {}
    const controls={font:document.getElementById('reading-font'),leading:document.getElementById('reading-leading'),width:document.getElementById('reading-width'),code:document.getElementById('reading-code-font'),toc:document.getElementById('reading-toc')};
    const values={font:document.getElementById('reading-font-value'),width:document.getElementById('reading-width-value'),code:document.getElementById('reading-code-value')};
    const apply=()=>{
      document.documentElement.style.setProperty('--reader-font',settings.font+'px');
      document.documentElement.style.setProperty('--reader-leading',settings.leading);
      document.documentElement.style.setProperty('--reader-width',settings.width+'px');
      document.documentElement.style.setProperty('--reader-code-font',settings.code+'px');
      document.body.classList.toggle('reading-toc-hidden',!settings.toc);
      for(const [key,output] of Object.entries(values)) if(output) output.value=settings[key]+'px';
      try { localStorage.setItem('dosbat:reading-settings',JSON.stringify(settings)); } catch {}
    };
    for(const [key,control] of Object.entries(controls)) if(control){control.type==='checkbox'?control.checked=!!settings[key]:control.value=settings[key];control.addEventListener('input',()=>{settings[key]=control.type==='checkbox'?control.checked:control.value;apply()})}
    apply();
    document.getElementById('reading-focus')?.addEventListener('change',e=>document.body.classList.toggle('reading-focus',e.target.checked));
    let saved=0;try { saved=Number(localStorage.getItem('dosbat:reading-position:'+location.pathname)||0); } catch {}
    if(saved>300){const resume=document.createElement('button');resume.className='reading-resume';resume.textContent='继续上次阅读';resume.onclick=()=>{scrollTo({top:saved,behavior:'smooth'});resume.remove()};document.querySelector('.paper')?.prepend(resume)}
    let timer;addEventListener('scroll',()=>{clearTimeout(timer);timer=setTimeout(()=>{try {localStorage.setItem('dosbat:reading-position:'+location.pathname,String(scrollY))} catch {}},300)},{passive:true});
  }
  const $=(selector,root=document)=>root.querySelector(selector);
  const all=(selector,root=document)=>[...root.querySelectorAll(selector)];
  function make(tag,cls,text='') {
    const el=document.createElement(tag);
    el.className=cls;
    el.textContent=text;
    return el;
  }
  const notice=message=>window.dispatchEvent(new CustomEvent('dosbat:notice',{detail:{message}}));
  function copyButton(cls,label,value) {
    const button=make('button',cls);
    button.type='button';
    button.title=label;
    button.setAttribute('aria-label',label);
    button.onclick=async()=>{
      try { await navigator.clipboard.writeText(value()); notice('已复制'); }
      catch { notice('复制失败，请手动选择内容'); }
    };
    return button;
  }

  const header=$('header.top');
  if(header) {
    function compact() {
      if(scrollY>96) header.classList.add('scrolled');
      else if(scrollY<48) header.classList.remove('scrolled');
    }
    compact();
    addEventListener('scroll',compact,{passive:true});
  }

  for(const heading of all('.paper .prose :is(h1,h2,h3,h4,h5,h6)[id]')) {
    const button=copyButton('section-copy','复制章节链接',()=>{
      const url=new URL(location.pathname,location.origin);
      url.hash=encodeURIComponent(heading.id);
      return url.href;
    });
    heading.append(button);
  }
  for(const link of all('.paper .post-links > a')) {
    const match=link.textContent.trim().match(/^(上一篇|下一篇)[：:]\s*(.*)$/);
    if(match) link.replaceChildren(make('small','adjacent-label',match[1]),make('span','adjacent-title',match[2]));
  }

  function handbook(nav) {
    const home=$('.chapter-nav-home,.manual-nav-index',nav);
    const links=all('li a',nav);
    if(!home || !links.length) return;
    const groups=all('.manual-nav-group',nav);
    const sections=groups.length?groups:all('nav > ol',nav);
    const box=make('div','chapter-controls');
    const query=make('input','chapter-search');
    query.type='search';
    query.placeholder='查找本册章节…';
    query.setAttribute('aria-label','查找本册章节');
    const toggle=make('button','chapter-toggle');
    toggle.type='button';
    const count=make('span','chapter-count');
    count.setAttribute('role','status');
    const line=make('div','chapter-actions');
    line.append(count,toggle);
    box.append(query,line);
    $('nav',nav).prepend(box);
    const expanded=s=>s.tagName==='DETAILS'?s.open:!s.hidden;
    function expand(s,value) {
      if(s.tagName==='DETAILS') s.open=value;
      else s.hidden=!value;
    }
    const visible=()=>sections.filter(s=>!s.classList.contains('no-hit'));
    function label() {
      toggle.hidden=!visible().length;
      toggle.textContent=visible().every(expanded)?'全部收起':'全部展开';
    }
    toggle.onclick=()=>{
      const open=!visible().every(expanded);
      visible().forEach(s=>expand(s,open));
      label();
    };
    groups.forEach(s=>s.addEventListener('toggle',label));
    let initial;
    function filter() {
      const words=query.value.toLowerCase().trim().split(/\s+/).filter(Boolean);
      if(words.length && !initial) initial=sections.map(expanded);
      let hits=0;
      for(const link of links) {
        const hide=!words.every(w=>link.textContent.toLowerCase().includes(w));
        link.closest('li').hidden=hide;
        if(!hide) hits++;
      }
      sections.forEach((s,i)=>{
        const hit=!!$('li:not([hidden])',s);
        s.classList.toggle('no-hit',!hit);
        if(words.length) expand(s,hit);
        else if(initial) expand(s,initial[i]);
      });
      if(!words.length) initial=null;
      count.textContent=hits?hits+' 项':'未找到章节';
      label();
    }
    query.oninput=filter;
    filter();

    const key='dosbat:book:'+home.pathname;
    const current=links.find(a=>a.getAttribute('aria-current')==='page');
    let visited=[];
    try {
      const saved=JSON.parse(localStorage.getItem(key)||'[]');
      if(Array.isArray(saved)) visited=saved.filter(path=>typeof path==='string');
    } catch {}
    if(current) {
      visited=[current.pathname,...visited.filter(p=>p!==current.pathname)];
      try { localStorage.setItem(key,JSON.stringify(visited)); } catch {}
    }
    const seen=new Set(visited);
    const indexLinks = [...document.querySelectorAll('.manual-chapter-index a')];
    [...links, ...indexLinks].forEach(a=>{
      if(seen.has(a.pathname)) {
        const mark=make('span','read-mark','✓');
        mark.title='已读';
        mark.setAttribute('aria-label','已读');
        a.append(mark);
      }
    });
    const last=links.find(a=>a.pathname===visited[0]);
    if(last) {
      const start=$('.chapter-start');
      if(start && !current) {
        const resume=make('a','chip chapter-start','继续阅读');
        resume.title=last.querySelector('span:nth-child(2)').textContent;
        start.classList.replace('chapter-start','resume-book');
        start.textContent='从头开始';
        resume.href=last.href;
        start.before(resume);
        last.classList.add('last-read');
      }
      function reveal() {
        if(!nav.open || nav.scrollHeight<=nav.clientHeight) return;
        const bounds=nav.getBoundingClientRect(), row=last.getBoundingClientRect();
        if(row.bottom>bounds.bottom || row.top<bounds.top+box.offsetHeight)
          nav.scrollTop+=row.top-bounds.top-bounds.height/2;
      }
      requestAnimationFrame(reveal);
      nav.addEventListener('toggle',reveal);
    }
  }
  const nav=$('.handbook-reading .manual-nav');
  if(nav) handbook(nav);
  const stats=$('.handbook-index .book-stats');
  if(stats) {
    let lastPath;
    try { lastPath=JSON.parse(localStorage.getItem('dosbat:book:'+location.pathname)||'[]')[0]; } catch {}
    const entry=lastPath && all('.handbook-entry').find(a=>a.pathname===lastPath);
    if(entry) {
      const resume=make('a','chip resume-book','继续查阅 · '+$('b',entry).textContent);
      resume.href=entry.href;
      stats.append(' ',resume);
    }
  }

  for(const line of all('.handbook-reading .prose .code pre > .line')) {
    const text=line.textContent;
    if(!text.trim() || /^\s*(#|\/\/|;|!)/.test(text)) continue;
    const cmd=text.match(/^(\s*(?:[\w.-]+@[\w.-]+:.*?[$#] |[$>] )?)([\w./-]+)(?=\s|$)/);
    if(cmd && !line.children.length) {
      line.replaceChildren(cmd[1],make('span','cmd-token',cmd[2]),make('span','arg-token',text.slice(cmd[0].length)));
    }
    line.prepend(copyButton('line-copy','复制这一行',()=>text));
  }

  function styleTable(table) {
    if(table.closest('figure.highlight,.code-window,pre') || !table.rows.length) return;
    table.classList.add('data-grid');
    const frame=table.parentElement;
    if(!frame) return;
    if(!frame.classList.contains('table-scroll')) {
      if(!frame.matches('.mobile-table > div,.radar-table-wrap,.table-wrap')) {
        const box=make('div','table-scroll');
        table.before(box);
        box.append(table);
      }
      const wrap=table.parentElement;
      wrap.classList.add('table-scroll');
      const update=()=>{
        const wide=wrap.scrollWidth>wrap.clientWidth+1;
        wrap.classList.toggle('wide-table',wide);
        wrap.tabIndex=wide?0:-1;
      };
      if(window.ResizeObserver) {
        const ro=new ResizeObserver(update);
        ro.observe(wrap);
        ro.observe(table);
      }
      update();
    }
    table.parentElement.classList.toggle('long-table',table.rows.length>10);
    const columns=[...table.rows[0].cells].map(c=>c.textContent.trim());
    const numericColumns=new Set(columns.keys());
    for(const body of table.tBodies) for(const row of body.rows) {
      for(const cell of row.cells) {
        const text=cell.textContent.trim();
        const number=/^[+-]?\d[\d,]*(?:\.\d+)?(?:%|ms|GB|MB|KB|秒|次)?$/i.test(text);
        if(!number && text) numericColumns.delete(cell.cellIndex);
        cell.classList.toggle('numeric',number);
        cell.classList.toggle('technical',number || /^(IP|端口|命令|参数|网段|地址)/i.test(columns[cell.cellIndex]||'') || /^\d{1,3}(?:\.\d{1,3}){3}/.test(text));
      }
    }
    if(table.tHead && table.tBodies[0]?.rows.length) {
      for(const th of table.tHead.rows[table.tHead.rows.length-1].cells)
        th.classList.toggle('numeric',numericColumns.has(th.cellIndex));
    }
  }
  all('main table').forEach(styleTable);
  const radar=$('.radar');
  if(radar) {
    const pending=new Set();
    let raf;
    new MutationObserver(records=>{
      for(const record of records) {
        const owner=record.target.closest('table');
        if(owner) pending.add(owner);
        for(const el of record.addedNodes) if(el.nodeType===1) {
          if(el.matches('table')) pending.add(el);
          else all('table',el).forEach(t=>pending.add(t));
        }
      }
      if(pending.size && !raf) raf=requestAnimationFrame(()=>{
        for(const table of pending) if(table.isConnected) styleTable(table);
        pending.clear();
        raf=0;
      });
    }).observe(radar,{subtree:true,childList:true});
  }

  const offline=make('div','offline-banner','当前离线，部分查询暂不可用');
  offline.setAttribute('role','status');
  document.body.append(offline);
  function network() { offline.hidden=navigator.onLine; }
  network();
  addEventListener('offline',network);
  addEventListener('online',()=>{ network(); notice('网络已恢复'); });
  function fallback(img) {
    if(!img.matches('main img') || img.closest('.bookmark-logo,.handbook-entry-logo,picture') || img.hidden) return;
    const icon=make('span','missing-image',img.closest('.prose')?(img.alt || '图片暂不可用'):'');
    icon.title=img.alt||'图片暂不可用';
    icon.setAttribute('role','img');
    icon.setAttribute('aria-label',icon.title);
    img.hidden=true;
    img.after(icon);
  }
  document.addEventListener('error',e=>{if(e.target instanceof HTMLImageElement) fallback(e.target);},true);
  all('main img').filter(img=>img.complete && !img.naturalWidth).forEach(fallback);
})();