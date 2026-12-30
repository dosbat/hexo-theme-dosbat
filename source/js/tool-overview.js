(() => {
  'use strict';
  const root = document.querySelector('.toolbox');
  if (!root) return;
  const $ = selector => root.querySelector(selector);
  const cards = [...root.querySelectorAll('[data-tool-card]')];
  const byId = new Map(cards.map(card => [card.dataset.toolId, card]));
  const byView = new Map(cards.map(card => [card.dataset.key, card]));
  const query = $('#tool-overview-query');
  query.value=new URLSearchParams(location.search).get('q')||'';
  const tabs = [...root.querySelectorAll('[data-group]')];
  const manage = $('#tb-manage');
  const forget = $('#tb-forget');
  const sources = [...root.querySelectorAll('.tb-sources button')];
  function selectSource(selected) {
    for (const source of sources) {
      source.setAttribute('aria-pressed', String(source === selected));
      document.getElementById(source.getAttribute('aria-controls')).hidden = source !== selected;
    }
  }
  sources.forEach(source => source.onclick = () => selectSource(source));
  const favKey = 'dosbat-tools-favorites-v1';
  const recentKey = 'dosbat-tools-recent-v1';
  const aliases = {calc:'calc:cron',probe:'probe:whois',dev:'dev:encode',electric:'elec:power',finance:'fin:vat',util:'util:cve',lifecycle:'lifecycle:systems',ai:'ai:rank',deals:'deals:prices'};
  const recommended = ['calc:cidr','mod:ports','dev:minify','dev:timestamp','calc:cron','mod:brief'];
  const favorites = new Set();
  let editing = false;
  let group = tabs.find(tab=>tab.dataset.group===new URLSearchParams(location.search).get('category'))?.dataset.group || '';
  function read(key) {
    try {
      const list = JSON.parse(localStorage.getItem(key));
      if (Array.isArray(list)) return list.filter(id => typeof id==='string');
    } catch {}
    return [];
  }
  function persist(key, list) {
    try { localStorage.setItem(key,JSON.stringify(list)); }
    catch { $('#tool-overview-result').textContent='浏览器未允许存储，变更仅在本页有效。'; }
  }
  function renderLinks(target, list, empty, removable=false) {
    target.replaceChildren();
    for (const card of list.filter(Boolean)) {
      const item = document.createElement(removable ? 'button' : 'a');
      const title = card.querySelector('strong').textContent;
      item.textContent = title;
      if (removable) {
        item.className='tb-remove';
        item.dataset.toolStar=card.dataset.toolId;
        item.setAttribute('aria-label','取消收藏'+title);
        item.append(' ×');
      } else item.href=card.querySelector('a').href;
      target.append(item);
    }
    if (!target.childElementCount) target.textContent=empty;
  }
  function drawStars() {
    manage.hidden = !favorites.size;
    if (!favorites.size) editing = false;
    manage.textContent = editing ? '完成' : '管理收藏';
    manage.setAttribute('aria-pressed',String(editing));
    renderLinks($('#tool-fav-grid'), [...favorites].map(id=>byId.get(id)), '点击工具卡片上的星标添加收藏。', editing);
    for (const card of cards) {
      const button=card.querySelector('[data-tool-star]');
      const active=favorites.has(card.dataset.toolId);
      button.setAttribute('aria-pressed',String(active));
      button.setAttribute('aria-label',(active?'取消收藏':'收藏')+card.querySelector('strong').textContent);
    }
  }
  function refresh() {
    favorites.clear();
    for (const saved of read(favKey)) {
      const id = saved.startsWith('mod:') && aliases[saved.slice(4)] || saved;
      if (byId.has(id)) favorites.add(id);
    }
    drawStars();
    const recent=read(recentKey).map(id=>byView.get(id)).filter(Boolean);
    renderLinks($('#tb-recent-grid'),recent,'打开工具后，这里会显示最近使用的 6 项。');
    forget.hidden=!recent.length;
    if (!recent.length && !$('#tb-recent').hidden) selectSource(sources[0]);
  }
  function filter() {
    const words=query.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    let count=0;
    for(const section of root.querySelectorAll('[data-section]')) {
      let hits=0;
      for(const card of section.querySelectorAll('[data-tool-card]')) {
        const text=(card.textContent+' '+card.dataset.toolTerms).toLowerCase();
        const show=(!group || group===section.dataset.section) && words.every(word=>
          /^[a-z0-9]{1,3}$/.test(word) ? text.split(/[^a-z0-9]+/).includes(word) : text.includes(word));
        card.hidden=!show;
        if(show) hits++;
      }
      section.hidden=!hits;
      section.querySelector('h2 small').textContent=hits;
      count+=hits;
    }
    for(const tab of tabs) tab.setAttribute('aria-pressed',String(tab.dataset.group===group));
    $('.tb-shelf').hidden=!!words.length;
    $('#tool-overview-result').textContent=words.length ? count ? '找到 '+count+' 款工具' : '没有匹配的工具，试试其他关键词或分类。' : '';
    $('#tb-reset').hidden=!words.length;
  }
  root.addEventListener('click',event=>{
    const star=event.target.closest('[data-tool-star]');
    if(!star) return;
    const id=star.dataset.toolStar;
    window.dispatchEvent(new CustomEvent('dosbat:toggle-save',{detail:{kind:'tool',id}}));
  });
  manage.onclick=()=>{editing=!editing;drawStars();};
  forget.onclick=()=>{
    persist(recentKey,[]);
    window.dispatchEvent(new Event('dosbat:forget-tools'));
    refresh();
  };
  window.addEventListener('dosbat:recent-changed',refresh);
  function chooseGroup(value) {
    group=value;
    const url=new URL(location.href);
    if(group) url.searchParams.set('category',group);
    else url.searchParams.delete('category');
    history.replaceState(null,'',url);
    filter();
  }
  tabs.forEach(tab=>tab.onclick=()=>chooseGroup(tab.dataset.group));
  query.oninput=filter;
  query.onkeydown=event=>{
    if(event.key==='Enter' && !event.isComposing) cards.find(card=>!card.hidden)?.querySelector('a').click();
  };
  $('#tb-reset').onclick=()=>{query.value='';chooseGroup('');query.focus();};
  document.addEventListener('keydown',event=>{
    if(event.altKey && event.key.toLowerCase()==='k'){event.preventDefault();query.focus();query.select();}
  });
  renderLinks($('#tb-picks'), recommended.map(id=>byId.get(id)), '');
  const shortNames = ['子网计算','端口速查','JSON 格式化','时间戳','Cron 解析','今日简报'];
  const labels = new Map(recommended.map((id,index)=>[byId.get(id)?.querySelector('a').href,shortNames[index]]));
  for (const link of $('#tb-picks').querySelectorAll('a')) {
    link.title = link.textContent;
    link.textContent = labels.get(link.href) || link.title;
  }
  window.addEventListener('pageshow',()=>{refresh();filter();});
  window.addEventListener('dosbat:saved',refresh);
  window.addEventListener('storage',refresh);
  refresh();
  filter();
})();
