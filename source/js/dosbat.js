/* Progressive enhancement. Page content and navigation are rendered by Hexo. */
(() => {
  'use strict';
  const $ = selector => document.querySelector(selector);
  const all = selector => [...document.querySelectorAll(selector)];
  const examples = $('.hero-examples[data-examples]');
  if (examples) {
    const pool = JSON.parse(examples.dataset.examples);
    const previous = new Set();
    try { JSON.parse(sessionStorage.getItem('dosbat:hero')||'[]').forEach(x=>previous.add(x)); } catch {}
    const chosen=[];
    examples.querySelectorAll('a').forEach(link => {
      if(!pool.length) return;
      const fresh=pool.filter(([label])=>!previous.has(label));
      const options=fresh.length?fresh:pool;
      const index=pool.indexOf(options[Math.floor(Math.random()*options.length)]);
      const [[label, href]] = pool.splice(index, 1);
      chosen.push(label);
      link.textContent = label;
      link.href = href;
    });
    try { sessionStorage.setItem('dosbat:hero',JSON.stringify(chosen)); } catch {}
  }
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const behavior = reduceMotion ? 'instant' : 'smooth';
  const search = $('#search-dialog');
  const query = $('#query');
  const results = $('#results');
  const status = $('#search-status');
  const suggestions = $('#search-suggestions');
  const clearQuery = $('#search-clear');
  const toastBox = $('#toast');
  let toastTimer;
  function toast(message,undo) {
    clearTimeout(toastTimer);
    const dialog=document.querySelector('#saved-panel[open]');
    const host=dialog || document.body;
    if(toastBox.parentElement!==host) host.append(toastBox);
    toastBox.replaceChildren(document.createTextNode(message));
    function dismiss() {
      toastBox.classList.remove('show');
      toastBox.replaceChildren();
    }
    if(undo) {
      const button=document.createElement('button');
      button.type='button';
      button.textContent='撤销';
      button.onclick=()=>{ dismiss(); undo(); };
      toastBox.append(button);
    }
    toastBox.classList.add('show');
    toastTimer=setTimeout(dismiss,undo?6000:2200);
  }
  $('#saved-panel')?.addEventListener('close',()=>{
    if(toastBox.closest('dialog')) document.body.append(toastBox);
  });
  window.addEventListener('dosbat:notice',e=>toast(e.detail.message,e.detail.undo));
  async function copy(text) {
    try { await navigator.clipboard.writeText(text); toast('已复制'); return true; }
    catch { toast('浏览器未允许复制，请手动选择内容'); return false; }
  }

  let pagefind;
  let searchRequest = 0;
  let searchTimer;
  const pagefindUrl = document.body.dataset.pagefindUrl;
  let searchOpener;
  let storage;
  try { storage = sessionStorage; } catch { /* Memory cache is sufficient. */ }
  const searchEnabled = document.body.dataset.searchEnabled !== 'false';
  const resultLimit = Number(document.body.dataset.searchLimit) || 50;
  const loader = DosbatSearch.create({
    url: document.body.dataset.searchUrl,
    version: document.body.dataset.searchVersion,
    fetch: window.fetch.bind(window), storage,
    cache: document.body.dataset.searchCache !== 'false',
    cacheHours: Number(document.body.dataset.searchCacheHours),
    maxBytes: Number(document.body.dataset.searchCacheMax),
    timeoutMs: Number(document.body.dataset.searchTimeout) || 10000
  });

  function resultNode(item, terms) {
    const link = document.createElement('a');
    const url = new URL(item.url, location.href);
    if (url.origin !== location.origin || !['http:', 'https:'].includes(url.protocol)) return null;
    link.className = 'result';
    link.href = url.href;
    const summary = item.excerpt ?? (terms.length ? DosbatSearch.excerpt(item, terms) : item.desc);
    const type = item.type === '工具' ? '打开工具 →' : '';
    for (const [tag, text] of [['b', item.title], ['small', item.category || type], ['p', summary]]) {
      if (!text) continue;
      const child = document.createElement(tag);
      for (const part of DosbatSearch.highlightParts(text, terms)) {
        if (part.match) {
          const mark = document.createElement('mark');
          mark.textContent = part.text;
          child.append(mark);
        } else child.append(document.createTextNode(part.text));
      }
      link.append(child);
    }
    return link;
  }
  async function findDocuments(raw, terms, scope) {
    if (pagefindUrl) {
      try {
        const engine = await (pagefind ??= import(pagefindUrl));
        const options = { filters: scope ? { section: scope } : {} };
        let response = await engine.search(raw, options);
        // Ignore punctuation and variable numeric IDs in pasted error messages.
        if (!response.results.length && terms.length >= 3) {
          const words = raw.match(/[\p{L}][\p{L}\p{N}_-]*/gu) || [];
          if (words.length) response = await engine.search(words.join(' '), options);
        }
        const seen = new Set();
        const items = [];
        const hits = await Promise.all(response.results.slice(0, resultLimit).map(hit => hit.data()));
        for (const item of hits) {
          if (seen.has(item.url)) continue;
          seen.add(item.url);
          items.push({
            url: item.url,
            title: item.meta.title || item.url,
            type: item.filters.section?.[0] || scope || '知识库',
            category: item.meta.category || item.meta.book || '',
            excerpt: new DOMParser().parseFromString(item.excerpt || '', 'text/html').body.textContent
          });
        }
        return { items, total: response.results.length };
      } catch (error) {
        pagefind = undefined;
        if (scope === 'Linux 手册') throw error;
      }
    }
    const index = await loader.load();
    const matches = DosbatSearch.deduplicate(index.filter(item => {
      const section = item.type === '文章' ? '博客' : '技术文档';
      const words = [item.title, item.desc, item.category, item.type, ...(item.tags || []), item.content].join(' ').toLowerCase();
      return (!scope || section === scope) && terms.every(term => words.includes(term));
    }));
    return { items: DosbatSearch.rank(matches, terms).slice(0, resultLimit), total: matches.length, fallback: Boolean(pagefindUrl) };
  }
  let toolIndex;
  async function findMatches(raw, terms, scope) {
    if (scope && scope !== '工具') return findDocuments(raw, terms, scope);
    const url = new URL(document.body.dataset.searchUrl, location.href);
    const toolsUrl = new URL('search-tools.json', url);
    toolsUrl.searchParams.set('v', document.body.dataset.searchVersion);
    toolIndex ??= fetch(toolsUrl).then(response => {
      if (!response.ok) throw new Error('Tool index unavailable');
      return response.json();
    }).catch(error => { toolIndex = undefined; throw error; });
    const [catalog, docs] = await Promise.allSettled([
      toolIndex, scope ? {items:[],total:0} : findDocuments(raw, terms, scope)
    ]);
    if (scope && catalog.status === 'rejected') throw catalog.reason;
    const tools = DosbatSearch.matchTools(catalog.value || [], terms);
    if (!tools.length && docs.status === 'rejected') throw docs.reason;
    const documents = docs.value || {items:[],total:0};
    return {
      items: [...tools, ...documents.items],
      total: tools.length + documents.total,
      fallback: documents.fallback || docs.status === 'rejected'
    };
  }

  const historyBox = $('#search-history');
  const historyKey = 'dosbat-recent-search';
  function recentQueries() {
    try {
      const saved = JSON.parse(storage?.getItem(historyKey) || '[]');
      return saved.filter(word => typeof word === 'string').slice(0, 5);
    } catch { return []; }
  }
  function renderHistory() {
    const words = recentQueries();
    historyBox.hidden = !words.length;
    historyBox.replaceChildren();
    if (!words.length) return;
    const label = document.createElement('span');
    label.textContent = '最近搜索';
    const clear = document.createElement('button');
    clear.textContent = '清除记录';
    clear.className = 'history-clear';
    clear.onclick = () => {
      try { storage?.removeItem(historyKey); } catch { /* Storage is optional. */ }
      historyBox.hidden = true;
      query.focus();
    };
    historyBox.append(label, clear);
    for (const word of words) {
      const button = document.createElement('button');
      button.className = 'chip';
      button.textContent = word;
      button.onclick = () => {
        const allScope = $('input[name="search-scope"][value=""]');
        if (allScope) allScope.checked = true;
        openSearch(word);
      };
      historyBox.append(button);
    }
  }
  results.addEventListener('click', event => {
    const word = query.value.trim();
    if (!event.target.closest('a') || !word || word.length > 64) return;
    try {
      const words = recentQueries().filter(w => w.toLowerCase() !== word.toLowerCase());
      storage?.setItem(historyKey, JSON.stringify([word, ...words].slice(0,5)));
    } catch { /* Storage is optional. */ }
  });
  async function paint() {
    const request = ++searchRequest;
    const raw = query.value.trim();
    results.replaceChildren();
    results.setAttribute('aria-busy',String(!!raw));
    results.hidden = !raw;
    suggestions.hidden = Boolean(raw);
    clearQuery.hidden = !query.value;
    historyBox.hidden = true;
    if (!raw) {
      renderHistory();
      status.textContent = '';
      return;
    }

    const terms = raw.toLowerCase().split(/\s+/).slice(0,64);
    const scope = $('input[name="search-scope"]:checked')?.value || '';
    status.textContent = '正在搜索…';
    try {
      const { items, total, fallback } = await findMatches(raw, terms, scope);
      if (request !== searchRequest || !search.open) return;
      results.setAttribute('aria-busy','false');
      status.textContent = (total ? total + ' 条结果' : '没有匹配结果') + (fallback ? ' · 基础索引' : '');
      const groups = new Map();
      const labels = { '工具':'在线工具', 'Linux 手册':'Linux 命令', '技术文档':'技术手册', '博客':'相关文章', '文章':'相关文章' };
      for (const item of DosbatSearch.rank(items, terms).slice(0, resultLimit)) {
        const node = resultNode(item, terms);
        if (!node) continue;
        const label = labels[item.type] || item.type;
        if (!groups.has(label)) {
          const heading = document.createElement('h3');
          heading.textContent = label;
          const group = document.createElement('section');
          group.className = 'result-group';
          group.append(heading);
          results.append(group);
          groups.set(label, group);
        }
        const section=groups.get(label);
        section.append(node);
        section.firstElementChild.textContent=label+' · '+(section.childElementCount-1);
      }
      results.scrollTop = 0;
      const approximate=total && !results.querySelector('mark') && terms.length===1;
      if(approximate) status.textContent+=' · 相近匹配';
      if (!total || approximate || total > resultLimit) {
        const hint = document.createElement('p');
        hint.className = !total ? 'empty grep-empty' : 'muted small';
        hint.textContent = !total ? '试试更短的关键词，或切回「全部」。' : '仅展示前 ' + resultLimit + ' 条，可按范围缩小结果。';
        results.append(hint);
        if(approximate) hint.textContent='未找到完全一致的词，试试相关关键词。';
        if (!total || approximate) {
          const box=document.createElement('div');
          box.className='search-alternatives';
          const topics=[
            ['Docker','容器','镜像','compose','docker','dock','iptables'],
            ['Linux','命令','shell','linux','linu','grep','ssh'],
            ['CIDR','子网','掩码','网络','ip','cidr','网段'],
            ['JSON','格式化','编码','json','jsn','base64'],
            ['端口','防火墙','port','tcp','udp'],
            ['Cron','定时','计划任务','cron','crontab'],
            ['Nginx','代理','nginx','ngin','502','证书']
          ];
          const related=topics.filter(group=>group.some(key=>terms.some(t=>t.includes(key.toLowerCase()) || key.toLowerCase().includes(t))));
          const choices=new Set([...(scope?[raw]:[]),...related.map(g=>g[0]),...terms.filter(t=>t.length>1 && terms.length>1),'Docker','CIDR','Linux','JSON']);
          for(const word of choices) {
            if(!scope && word.toLowerCase()===raw.toLowerCase()) continue;
            const button=document.createElement('button');
            button.type='button';
            button.className='chip';
            button.textContent=scope && word===raw?'搜索全部范围':word;
            button.onclick=()=>{ $('input[name="search-scope"][value=""]').checked=true; openSearch(word); };
            box.append(button);
            if(box.childElementCount===4) break;
          }
          results.append(box);
        }
      }
    } catch {
      if (request !== searchRequest || !search.open) return;
      results.setAttribute('aria-busy','false');
      status.textContent = '搜索暂时不可用';
      const retry = document.createElement('button');
      retry.className = 'chip';
      retry.textContent = '重新加载';
      retry.addEventListener('click', paint);
      results.append(retry);
    }
  }
  function openSearch(word = '') {
    if (!searchEnabled) return;
    clearTimeout(searchTimer);
    query.value = word;
    if (!search.open) { searchOpener = document.activeElement; search.showModal(); }
    query.focus();
    paint();
  }
  function scheduleSearch(event) {
    if (event.isComposing) return;
    searchRequest++;
    results.replaceChildren();
    clearTimeout(searchTimer);
    searchTimer = setTimeout(paint, 140);
  }
  const initialQuery = new URLSearchParams(location.search).get('q');
  if (initialQuery && searchEnabled) openSearch(initialQuery.trim());
  all('[data-search]').forEach(button => button.addEventListener('click', () => openSearch()));
  clearQuery.addEventListener('click', () => openSearch());
  suggestions.querySelectorAll('button').forEach(button => {
    button.addEventListener('click', () => {
      const scope = $('input[name="search-scope"][value=""]');
      if (scope) scope.checked = true;
      openSearch(button.textContent.trim());
    });
  });
  query.addEventListener('input', scheduleSearch);
  query.addEventListener('compositionend', scheduleSearch);
  all('input[name="search-scope"]').forEach(input => input.addEventListener('change', () => {
    clearTimeout(searchTimer);
    paint();
  }));
  $('#search-close').addEventListener('click', () => search.close());
  search.addEventListener('close', () => { if (searchOpener?.isConnected) searchOpener.focus(); });
  search.addEventListener('click', event => { if (event.target === search) search.close(); });
  search.addEventListener('keydown', event => {
    if (event.isComposing || event.target.matches('input[type=radio]')) return;
    const links = [...results.querySelectorAll('a')];
    const at = links.indexOf(document.activeElement);
    if (['ArrowDown', 'ArrowUp'].includes(event.key) && links.length) {
      event.preventDefault();
      const next = at < 0 ? (event.key === 'ArrowDown' ? 0 : links.length - 1) : (at + (event.key === 'ArrowDown' ? 1 : -1) + links.length) % links.length;
      links[next].focus();
    }
    if (event.key === 'Enter' && document.activeElement === query && links[0]) { event.preventDefault(); links[0].click(); }
  });
  document.addEventListener('keydown', event => {
    if (event.isComposing) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault(); search.open ? search.close() : openSearch();
    }
    if (event.key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName) && !document.activeElement.isContentEditable) {
      event.preventDefault(); openSearch();
    }
    if (event.key === 'Escape') {
      if (search.open) search.close();
      const desktopMenu = document.activeElement.closest('.nav > details[open]');
      if (desktopMenu) desktopMenu.querySelector('summary').focus();
      if (document.activeElement.closest('#mobile-menu')) $('#menu-toggle').focus();
      all('header details[open], .floating details[open]').forEach(details => { details.open = false; });
      $('#mobile-menu').hidden = true;
      $('#menu-toggle').setAttribute('aria-expanded', 'false');
    }
  });

  const themeButtons = [$('#theme-toggle'), $('#rail-theme')].filter(Boolean);
  const root = document.documentElement;
  let darkTheme = root.classList.contains('dark');
  let themeTransition;
  let themeTimer;
  let themeBoundary;
  let themeOverride;
  let themeStorage = storage;

  function applyTheme() {
    root.classList.toggle('dark', darkTheme);
    for (const button of themeButtons) {
      button.setAttribute('aria-label', darkTheme ? '切换浅色模式' : '切换深色模式');
    }
  }
  function syncScheduledTheme() {
    const now = new Date();
    const hour = now.getHours();
    const next = new Date(now);
    if (hour >= 20) next.setDate(next.getDate() + 1);
    next.setHours(hour >= 6 && hour < 20 ? 20 : 6, 0, 0, 0);
    try {
      if (themeStorage) themeOverride = JSON.parse(themeStorage.getItem('dosbat-theme-override'));
    } catch { themeStorage = undefined; }
    const scheduledDark = hour < 6 || hour >= 20;
    const mode = themeStorage?.getItem('dosbat-theme-mode');
    const activeOverride = themeOverride?.until > now.getTime() && typeof themeOverride.dark === 'boolean';
    const nextDark = mode === 'dark' ? true : mode === 'light' ? false : mode === 'system' ? matchMedia('(prefers-color-scheme: dark)').matches : activeOverride ? themeOverride.dark : scheduledDark;
    if (themeBoundary === undefined || darkTheme !== nextDark) {
      themeTransition?.skipTransition();
      darkTheme = nextDark;
      applyTheme();
    }
    themeBoundary = next.getTime();
    clearTimeout(themeTimer);
    const wakeAt = activeOverride ? Math.min(themeBoundary, themeOverride.until) : themeBoundary;
    themeTimer = setTimeout(syncScheduledTheme, wakeAt - now.getTime());
  }
  syncScheduledTheme();
  window.addEventListener('pageshow', syncScheduledTheme);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) syncScheduledTheme();
  });

  let themeSwitchTimer;
  function toggleTheme() {
    syncScheduledTheme();
    darkTheme = !darkTheme;
    try { themeStorage?.setItem('dosbat-theme-mode', darkTheme ? 'dark' : 'light'); } catch {}
    themeOverride = { dark: darkTheme, until: themeBoundary };
    try { themeStorage?.setItem('dosbat-theme-override', JSON.stringify(themeOverride)); }
    catch { themeStorage = undefined; }
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      applyTheme();
      return;
    }
    if (!document.startViewTransition) {
      root.classList.add('theme-switching');
      clearTimeout(themeSwitchTimer);
      requestAnimationFrame(() => {
        applyTheme();
        themeSwitchTimer = setTimeout(() => root.classList.remove('theme-switching'), 260);
      });
      return;
    }

    themeTransition?.skipTransition();
    root.classList.add('theme-transition');
    const transition = themeTransition = document.startViewTransition(applyTheme);
    transition.ready.catch(() => {});
    transition.finished.catch(() => {}).finally(() => {
      if (themeTransition === transition) {
        themeTransition = undefined;
        root.classList.remove('theme-transition');
      }
    });
  }
  themeButtons.forEach(button => button.addEventListener('click', toggleTheme));
  const modeButtons=[...document.querySelectorAll('[data-theme-mode]')];
  function syncModeButtons(){let mode='system';try{mode=themeStorage?.getItem('dosbat-theme-mode')||'system'}catch{}modeButtons.forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.themeMode===mode)));}
  modeButtons.forEach(button => button.addEventListener('click', () => {
    try { themeStorage?.setItem('dosbat-theme-mode',button.dataset.themeMode); } catch {}
    syncScheduledTheme();
    syncModeButtons();
  }));
  syncModeButtons();
  document.querySelectorAll('.floating details').forEach(details=>details.addEventListener('keydown',event=>{if(event.key==='Escape'){details.open=false;details.querySelector('summary')?.focus();event.stopPropagation()}}));
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change',syncScheduledTheme);
  const desktopMenus = all('.nav > details');
  for (const details of desktopMenus) {
    let closeTimer, openTimer;
    const closeWhenOutside = () => {
      clearTimeout(closeTimer);
      closeTimer = setTimeout(() => {
        if (!details.matches(':hover, :focus-within')) details.open = false;
      }, 230);
    };
    details.addEventListener('pointerenter', event => {
      if (event.pointerType !== 'mouse') return;
      clearTimeout(closeTimer);
      clearTimeout(openTimer);
      openTimer=setTimeout(()=>{
        if(!details.matches(':hover') || desktopMenus.some(other=>other!==details && other.matches(':focus-within'))) return;
        for (const other of desktopMenus) if (other !== details) other.open=false;
        details.open=true;
      },160);
    });
    details.addEventListener('pointerleave', event => {
      clearTimeout(openTimer);
      if (event.pointerType === 'mouse') closeWhenOutside();
    });
    details.addEventListener('pointerdown',()=>clearTimeout(openTimer));
    details.addEventListener('focusout', closeWhenOutside);
  }
  const toolsDetails = $('#tools-menu');
  const megaFilter = $('#tool-mega-filter');
  if (toolsDetails && megaFilter) {
    const megaCols = [...toolsDetails.querySelectorAll('.tool-mega-col')];
    const megaItems = [...toolsDetails.querySelectorAll('.tool-mega-col .tool-mega-item')];
    const megaCount = $('#tool-mega-count');
    const megaEmpty = $('#tool-mega-empty');
    let activeMegaIndex = -1;
    const visibleItems = () => megaItems.filter(el => !el.hidden);
    const setActiveMega = idx => {
      const list = visibleItems();
      megaItems.forEach(el => el.classList.remove('is-kbd-focus'));
      if (!list.length || idx < 0) { activeMegaIndex = -1; return; }
      activeMegaIndex = (idx + list.length) % list.length;
      list[activeMegaIndex].classList.add('is-kbd-focus');
      list[activeMegaIndex].scrollIntoView({ block: 'nearest' });
    };
    const filterMega = () => {
      const raw = megaFilter.value.trim().toLowerCase();
      const terms = raw ? raw.split(/\s+/) : [];
      let shown = 0;
      for (const col of megaCols) {
        let colShown = 0;
        for (const item of col.querySelectorAll('.tool-mega-item')) {
          const hay = (item.dataset.toolTerms || item.textContent || '').toLowerCase();
          const match = !terms.length || terms.every(t => hay.includes(t));
          item.hidden = !match;
          if (match) { colShown++; shown++; }
        }
        col.hidden = colShown === 0;
      }
      if (megaCount) megaCount.textContent = raw ? `精选工具中匹配 ${shown} / ${megaItems.length}` : `精选 ${megaItems.length} 项工具`;
      const allToolsLink=toolsDetails.querySelector('.tool-mega-bar .tool-mega-all');
      if(allToolsLink){const target=new URL(allToolsLink.dataset.baseHref||allToolsLink.href);allToolsLink.dataset.baseHref=target.origin+target.pathname;if(raw) target.searchParams.set('q',megaFilter.value.trim());allToolsLink.href=target.pathname+target.search;}
      if (megaEmpty) megaEmpty.hidden = shown > 0;
      setActiveMega(raw && shown > 0 ? 0 : -1);
    };
    megaFilter.addEventListener('input', filterMega);
    megaFilter.addEventListener('keydown', event => {
      if (event.key === 'ArrowDown') { event.preventDefault(); setActiveMega(activeMegaIndex + 1); }
      else if (event.key === 'ArrowUp') { event.preventDefault(); setActiveMega(activeMegaIndex <= 0 ? visibleItems().length - 1 : activeMegaIndex - 1); }
      else if (event.key === 'Enter') {
        const list = visibleItems();
        const chosen = list[activeMegaIndex >= 0 ? activeMegaIndex : 0];
        if (chosen) { event.preventDefault(); location.href = chosen.href; }
      } else if (event.key === 'Escape') {
        event.preventDefault();
        toolsDetails.open = false;
        toolsDetails.querySelector('summary')?.focus();
      }
    });
    toolsDetails.addEventListener('toggle', () => {
      if (!toolsDetails.open) {
        if (megaFilter.value) { megaFilter.value = ''; filterMega(); }
        setActiveMega(-1);
      }
    });
    document.addEventListener('keydown', event => {
      if (event.altKey && !event.ctrlKey && !event.metaKey && event.key.toLowerCase() === 't') {
        event.preventDefault();
        for (const other of desktopMenus) { if (other !== toolsDetails) other.open = false; }
        toolsDetails.open = !toolsDetails.open;
        if (toolsDetails.open) requestAnimationFrame(() => megaFilter.focus());
      } else if (event.key === 'Escape' && toolsDetails.open) {
        toolsDetails.open = false;
      }
    });
  }
  const menu = $('#mobile-menu');
  $('#menu-toggle').addEventListener('click', () => {
    menu.hidden = !menu.hidden;
    $('#menu-toggle').setAttribute('aria-expanded', String(!menu.hidden));
  });
  menu.addEventListener('click', event => {
    if (!event.target.closest('a[href]')) return;
    menu.hidden = true;
    $('#menu-toggle').setAttribute('aria-expanded', 'false');
  });
  document.addEventListener('click', event => {
    all('header details[open], .floating details[open]').forEach(details => {
      if (!details.contains(event.target)) details.open = false;
    });
    if (!event.target.closest('#menu-toggle, #mobile-menu')) { menu.hidden = true; $('#menu-toggle').setAttribute('aria-expanded', 'false'); }
  });
  const phone = matchMedia('(max-width: 760px)');
  const articleBody = $('#guide-body');
  const mobileProgress = $('#mobile-progress');
  all('[data-mobile-panel]').forEach(button => {
    const panel = document.getElementById(button.dataset.mobilePanel + '-panel');
    button.addEventListener('click', () => {
      $('#menu-toggle').focus();
      menu.hidden = true;
      $('#menu-toggle').setAttribute('aria-expanded','false');
      document.getElementById(button.dataset.mobilePanel + '-open').click();
    });
    panel.addEventListener('close', () => {
      if (matchMedia('(max-width:760px)').matches) $('#menu-toggle').focus();
    });
  });
  const topButton = $('#top-button');
  const floatingDock = $('.floating');
  const railExpand = $('#rail-expand');
  const footer = $('.site-footer');
  function expandRail(open) {
    railExpand.setAttribute('aria-expanded', String(open));
    railExpand.setAttribute('aria-label', open ? '收起页面工具' : '展开页面工具');
    floatingDock.classList.toggle('expanded', open);
    if (!open) floatingDock.querySelectorAll('details[open]').forEach(item => { item.open = false; });
  }
  railExpand.addEventListener('click', () => expandRail(!floatingDock.classList.contains('expanded')));
  document.addEventListener('click', event => {
    if (!floatingDock.contains(event.target) && floatingDock.classList.contains('expanded')) expandRail(false);
  });
  floatingDock.addEventListener('keydown', event => {
    if (event.key === 'Escape' && floatingDock.classList.contains('expanded')) {
      expandRail(false);
      railExpand.focus();
    }
  });
  const compactRail = matchMedia('(max-width:1199px)');
  const homeRail = Boolean($('.home-first-screen'));
  function progress() {
    const reading = phone.matches && articleBody;
    const max = (reading ? articleBody.getBoundingClientRect().bottom + scrollY : document.documentElement.scrollHeight) - innerHeight;
    const percent = max > 0 ? Math.max(0, Math.min(100, Math.round(scrollY / max * 100))) : 0;
    mobileProgress.hidden = !reading || max <= innerHeight;
    if (!mobileProgress.hidden && mobileProgress.textContent !== percent + '%') mobileProgress.textContent = percent + '%';
    topButton.style.setProperty('--reading-progress', 100 - percent);
    topButton.setAttribute('aria-label', '返回顶部 · 已读 ' + percent + '%');
    const visible = scrollY > 300 || (!homeRail && !compactRail.matches);
    floatingDock.classList.toggle('is-visible', visible);
    if (!visible && floatingDock.classList.contains('expanded')) expandRail(false);
    const overlap = footer ? Math.max(0, innerHeight - footer.getBoundingClientRect().top) : 0;
    floatingDock.style.setProperty('--footer-offset', Math.min(overlap, innerHeight * .45) + 'px');
  }
  addEventListener('scroll', progress, { passive: true });
  addEventListener('resize', progress);
  addEventListener('load', progress);
  progress();
  $('#top-button').addEventListener('click', () => scrollTo({ top: 0, behavior }));
  $('#bottom-button').addEventListener('click', () => {
    scrollTo({ top: document.documentElement.scrollHeight, behavior });
  });

  const manualNav = $('.manual-nav');
  if (manualNav) {
    const desktop = matchMedia(manualNav.classList.contains('chapter-nav') ? '(min-width: 961px)' : '(min-width: 1021px)');
    const fitManualNav = () => { manualNav.open = desktop.matches; };
    fitManualNav();
    desktop.addEventListener('change', fitManualNav);
  }

  const toc = $('.toc:not([hidden])');
  const sourceList = toc?.querySelector('ol');
  const tocButton = $('#toc-button');
  const tocPopover = $('#toc-popover');
  const tocLinksBox = $('#toc-links');
  const isHome = Boolean($('.home-first-screen'));
  const pageSections = !sourceList && !isHome ? all('[data-page-toc][id]') : [];
  const hasToc = Boolean(sourceList || pageSections.length);
  tocButton.hidden = !hasToc;
  const readingSettings = floatingDock.querySelector('.reading-settings');
  const inlineTools = document.createElement('div');
  inlineTools.className = 'inline-reading-tools';
  const heading = $('.paper .article-heading') || $('.paper h1') || $('#main h1');
  if (heading && (readingSettings || hasToc)) heading.after(inlineTools);
  function placeReadingTools() {
    expandRail(false);
    if (!inlineTools.isConnected) return;
    if (compactRail.matches) {
      if (readingSettings) inlineTools.append(readingSettings);
      if (hasToc) inlineTools.append(tocButton);
    } else {
      if (readingSettings) floatingDock.insertBefore(readingSettings, $('#rail-search'));
      floatingDock.insertBefore(tocButton, $('#rail-search'));
    }
  }
  placeReadingTools();
  compactRail.addEventListener('change', placeReadingTools);
  matchMedia('(min-width:1440px)').addEventListener('change', () => expandRail(false));
  const sheet = document.createElement('dialog');
  sheet.className = 'mobile-toc-sheet';
  sheet.setAttribute('aria-label', '本文目录');
  tocPopover.after(sheet);
  sheet.addEventListener('cancel', event => {
    event.preventDefault();
    setTocOpen(false);
  });
  phone.addEventListener('change', () => setTocOpen(false));
  const setTocOpen = open => {
    if (!tocPopover) return;
    tocPopover.hidden = !open;
    if (open && phone.matches && sheet.showModal) {
      sheet.append(tocPopover);
      sheet.showModal();
      tocLinksBox.querySelector('a.active')?.scrollIntoView({ block: 'center', behavior: 'instant' });
    } else if (sheet.open) {
      sheet.close();
      sheet.before(tocPopover);
    }
    tocButton.setAttribute('aria-expanded', String(open));
  };
  if (hasToc && tocLinksBox) {
    let mobileList;
    let desktopLinks = [];
    if (sourceList) {
      mobileList = sourceList.cloneNode(true);
      mobileList.classList.remove('toc');
      desktopLinks = [...sourceList.querySelectorAll('a[href^="#"]')];
    } else {
      mobileList = document.createElement('ol');
      for (const sec of pageSections) {
        const li = document.createElement('li');
        const a = document.createElement('a');
        a.href = '#' + sec.id;
        a.textContent = sec.dataset.pageToc;
        li.append(a);
        mobileList.append(li);
      }
    }
    tocLinksBox.classList.add('toc-links-mobile');
    tocLinksBox.replaceChildren(mobileList);
    const linkId = link => {
      try { return decodeURIComponent(link.hash.slice(1)); }
      catch { return link.hash.slice(1); }
    };
    const popLinks = [...mobileList.querySelectorAll('a[href^="#"]')];
    const links = [...desktopLinks, ...popLinks];
    const headings = (desktopLinks.length ? desktopLinks : popLinks).map(link => document.getElementById(linkId(link))).filter(Boolean);

    // Curved stepped SVG rail for desktop sidebar TOC (Fumadocs / MinIO style)
    let railWrap = null;
    let railSvg = null;
    let railTrack = null;
    let railProgress = null;
    let railDot = null;
    let railNodes = [];
    const svgNS = 'http://www.w3.org/2000/svg';
    const isSidebarAside = toc && toc.tagName === 'ASIDE' && sourceList && desktopLinks.length;
    if (isSidebarAside) {
      railWrap = document.createElement('div');
      railWrap.className = 'toc-rail-wrap';
      sourceList.before(railWrap);
      railWrap.append(sourceList);
      railSvg = document.createElementNS(svgNS, 'svg');
      railSvg.setAttribute('class', 'toc-rail-svg');
      railSvg.setAttribute('aria-hidden', 'true');
      railTrack = document.createElementNS(svgNS, 'path');
      railTrack.setAttribute('class', 'toc-rail-track');
      railProgress = document.createElementNS(svgNS, 'path');
      railProgress.setAttribute('class', 'toc-rail-progress');
      railDot = document.createElementNS(svgNS, 'circle');
      railDot.setAttribute('class', 'toc-rail-dot');
      railDot.setAttribute('r', '3.2');
      railSvg.append(railTrack, railProgress, railDot);
      railWrap.prepend(railSvg);
      desktopLinks.forEach(link => {
        let depth = -1;
        let p = link.parentElement;
        while (p && p !== railWrap) {
          if (p.tagName === 'OL' || p.tagName === 'UL') depth++;
          p = p.parentElement;
        }
        link.dataset.tocDepth = String(Math.max(0, Math.min(2, depth)));
      });
    }

    function buildSteppedPath(nodes, endIdx, endToMid) {
      if (!nodes.length || endIdx < 0) return '';
      const last = Math.min(endIdx, nodes.length - 1);
      const parts = [];
      for (let i = 0; i <= last; i++) {
        const cur = nodes[i];
        const yEnd = (i === last && endToMid) ? cur.mid : cur.bottom;
        if (i === 0) {
          parts.push(`M ${cur.x} ${cur.top}`);
        } else {
          const prev = nodes[i - 1];
          if (prev.x !== cur.x) {
            const cTop = Math.max(prev.top + 2, prev.bottom - 5);
            const cBot = Math.min(cur.bottom - 2, cur.top + 5);
            const midY = (cTop + cBot) / 2;
            parts.push(`L ${prev.x} ${cTop}`);
            parts.push(`C ${prev.x} ${midY} ${cur.x} ${midY} ${cur.x} ${cBot}`);
          } else {
            parts.push(`L ${cur.x} ${cur.top}`);
          }
        }
        parts.push(`L ${cur.x} ${yEnd}`);
      }
      return parts.join(' ');
    }

    function measureRail() {
      if (!railWrap || !railSvg) return;
      const wRect = railWrap.getBoundingClientRect();
      if (!wRect.height) return;
      railNodes = desktopLinks.map(link => {
        const r = link.getBoundingClientRect();
        const depth = Number(link.dataset.tocDepth || 0);
        const top = Math.round((r.top - wRect.top) * 10) / 10;
        const bottom = Math.round((r.bottom - wRect.top) * 10) / 10;
        return {
          link,
          id: linkId(link),
          x: 4 + depth * 12,
          top: top + 3,
          bottom: bottom - 3,
          mid: Math.round(((top + bottom) / 2) * 10) / 10
        };
      });
      const maxX = Math.max(...railNodes.map(n => n.x), 4) + 8;
      railSvg.setAttribute('width', String(maxX));
      railSvg.setAttribute('height', String(Math.ceil(wRect.height)));
      railSvg.setAttribute('viewBox', `0 0 ${maxX} ${Math.ceil(wRect.height)}`);
      railTrack.setAttribute('d', buildSteppedPath(railNodes, railNodes.length - 1, false));
    }

    function updateRailProgress(activeId) {
      if (!railNodes.length) measureRail();
      if (!railNodes.length) return;
      let activeIdx = railNodes.findIndex(n => n.id === activeId);
      if (activeIdx < 0) activeIdx = 0;
      const cur = railNodes[activeIdx];
      railProgress.setAttribute('d', buildSteppedPath(railNodes, activeIdx, true));
      railDot.setAttribute('cx', String(cur.x));
      railDot.setAttribute('cy', String(cur.mid));
      railNodes.forEach((n, idx) => {
        n.link.classList.toggle('is-passed', idx <= activeIdx);
      });
    }

    if (railWrap && 'ResizeObserver' in window) {
      let roRaf = 0;
      const ro = new ResizeObserver(() => {
        if (roRaf) cancelAnimationFrame(roRaf);
        roRaf = requestAnimationFrame(() => {
          roRaf = 0;
          measureRail();
          const curr = desktopLinks.find(l => l.classList.contains('active'));
          updateRailProgress(curr ? linkId(curr) : '');
        });
      });
      ro.observe(railWrap);
    }
    if (railWrap) {
      railWrap.addEventListener('click', event => {
        const clicked = event.target.closest('a[href^="#"]');
        if (!clicked) return;
        const targetId = linkId(clicked);
        for (const link of links) {
          const current = targetId === linkId(link);
          link.classList.toggle('active', current);
          if (current) link.setAttribute('aria-current', 'location');
          else link.removeAttribute('aria-current');
        }
        updateRailProgress(targetId);
      });
    }

    const sectionOffset = () => ($('header.top')?.getBoundingClientRect().height || 80) + 56;
    const atBottom = () => document.documentElement.scrollHeight - scrollY - innerHeight < 4;
    const updateToc = () => {
      let active = headings[0];
      const offset = sectionOffset();
      for (const heading of headings) {
        if (heading.getBoundingClientRect().top > offset) break;
        active = heading;
      }
      if (atBottom()) {
        const visible = headings.filter(heading => {
          const top = heading.getBoundingClientRect().top;
          return top >= 0 && top < innerHeight;
        });
        active = visible.find(heading => heading.id === linkId(location)) || visible.at(-1) || active;
      }
      for (const link of links) {
        const current = active?.id === linkId(link);
        link.classList.toggle('active', current);
        if (current) link.setAttribute('aria-current', 'location');
        else link.removeAttribute('aria-current');
      }
      if (railWrap) updateRailProgress(active?.id || '');
      const currentLink=desktopLinks.find(link=>link.getAttribute('aria-current')==='location');
      if(currentLink && toc && toc.scrollHeight>toc.clientHeight) {
        const item=currentLink.getBoundingClientRect(), frame=toc.getBoundingClientRect();
        if(item.top<frame.top+12 || item.bottom>frame.bottom-12)
          toc.scrollTop += item.top-frame.top-frame.height/2;
      }
    };
    if ('IntersectionObserver' in window) {
      let observer;
      const watchToc = () => {
        observer?.disconnect();
        observer = new IntersectionObserver(updateToc, { rootMargin: '-' + sectionOffset() + 'px 0px -35% 0px' });
        headings.forEach(heading => observer.observe(heading));
        updateToc();
      };
      addEventListener('resize', watchToc);
      watchToc();
    }
    let wasAtBottom = atBottom();
    addEventListener('scroll', () => {
      const bottom = atBottom();
      if (bottom !== wasAtBottom) {
        wasAtBottom = bottom;
        updateToc();
      }
    }, { passive: true });
    addEventListener('hashchange', () => requestAnimationFrame(updateToc));
    tocButton.addEventListener('click', event => {
      event.stopPropagation();
      setTocOpen(tocPopover.hidden);
    });
    tocLinksBox.addEventListener('click', event => {
      if (event.target.closest('a')) setTocOpen(false);
    });
    document.addEventListener('click', event => {
      if (!tocPopover.hidden && !tocPopover.contains(event.target) && !tocButton.contains(event.target)) {
        setTocOpen(false);
      }
    });
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !tocPopover.hidden) {
        setTocOpen(false);
        tocButton.focus();
      }
    });
  }
  $('#toc-close')?.addEventListener('click', () => setTocOpen(false));
  const share = $('#share-link');
  if (share) share.addEventListener('click', () => copy(location.href));
  const shareCard = $('#article-share');
  if (shareCard) {
    const url = shareCard.querySelector('.article-share-url').href;
    const title = $('#article-share-title').textContent;
    shareCard.querySelector('[data-copy-article]').addEventListener('click', () => copy(url));
    shareCard.querySelector('[data-share-article]').addEventListener('click', async () => {
      if (typeof navigator.share === 'function') {
        try {
          await navigator.share({ title, url });
          return;
        } catch (error) {
          if (error.name === 'AbortError') return;
        }
      }
      await copy(url);
    });
  }
  const codeCopyMarkup = '<svg class="code-copy-ico is-copy" viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2.5"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg><svg class="code-copy-ico is-check" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg><span>复制</span>';
  all('.prose pre').filter(pre => !pre.closest('.gutter')).forEach(pre => {
    const block = pre.closest('figure.highlight') || pre;
    let wrapper = block.closest('.code-window');
    if (!wrapper) {
      wrapper = document.createElement('div');
      wrapper.className = 'code-window';
      const head = document.createElement('div');
      head.className = 'code-window-head';
      const label = document.createElement('span');
      label.className = 'code-language';
      const code = pre.querySelector('code');
      label.textContent = ((code && [...code.classList].find(name => name.startsWith('language-')) || '').replace('language-', '') || 'TEXT').toUpperCase();
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'code-copy';
      button.innerHTML = codeCopyMarkup;
      button.setAttribute('aria-label', '复制代码');
      head.append(label, button);
      block.before(wrapper);
      wrapper.append(head, block);
    }
    const button = wrapper.querySelector('.code-copy');
    if (button && !button.querySelector('.code-copy-ico')) {
      button.innerHTML = codeCopyMarkup;
    }
    const originalText = () => {
      const lines = [...pre.querySelectorAll(':scope > .line')];
      return lines.length ? lines.map(line => line.textContent).join('\n') : pre.textContent;
    };
    let resetCopy;
    button.setAttribute('aria-live','polite');
    button.addEventListener('click', async () => {
      clearTimeout(resetCopy);
      button.disabled = true;
      const copied = await copy(originalText());
      button.disabled = false;
      const label = button.querySelector('span') || button;
      label.textContent = copied ? '已复制' : '复制失败';
      button.setAttribute('aria-label', copied ? '代码已复制' : '复制失败，请手动选择代码');
      button.toggleAttribute('data-copied', copied);
      button.toggleAttribute('data-failed', !copied);
      resetCopy = setTimeout(() => {
        label.textContent = '复制';
        button.setAttribute('aria-label','复制代码');
        button.removeAttribute('data-copied');
        button.removeAttribute('data-failed');
      }, 1800);
    });

    if (originalText().split('\n').length >= 18) {
      const fold = document.createElement('button');
      fold.type = 'button';
      fold.className = 'code-control';
      fold.textContent = '折叠';
      fold.title='折叠或展开 '+originalText().split('\n').length+' 行代码';
      fold.setAttribute('aria-expanded', 'true');
      fold.addEventListener('click', () => {
        block.hidden = !block.hidden;
        fold.textContent = block.hidden ? '展开' : '折叠';
        fold.setAttribute('aria-expanded', String(!block.hidden));
      });
      const wrap = document.createElement('button');
      wrap.type = 'button';
      wrap.className = 'code-control';
      wrap.textContent = '自动换行';
      wrap.setAttribute('aria-pressed', 'false');
      wrap.addEventListener('click', () => {
        const active = wrapper.classList.toggle('code-wrap');
        wrap.setAttribute('aria-pressed', String(active));
      });
      button.before(wrap, fold);
    }
  });

  const commandContent = $('[data-linux-command] .prose');
  if (commandContent) {
    let mode;
    let heading;
    let annotated = false;
    const annotate = (element, pattern) => {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      const nodes = [];
      while (walker.nextNode()) nodes.push(walker.currentNode);
      let found = false;
      for (const node of nodes) {
        const text = node.nodeValue;
        const tokens = [...text.matchAll(pattern)];
        if (!tokens.length) continue;
        const fragment = document.createDocumentFragment();
        let offset = 0;
        for (const token of tokens) {
          const badge = document.createElement('span');
          const optional = token[0].startsWith('[');
          badge.className = 'param-token';
          badge.dataset.parameter = optional ? 'optional' : 'required';
          badge.title = optional ? '可选' : mode === 'option' ? '使用此选项时须提供参数' : '必填';
          badge.textContent = token[0];
          fragment.append(text.slice(offset, token.index), badge);
          offset = token.index + token[0].length;
        }
        fragment.append(text.slice(offset));
        node.replaceWith(fragment);
        found = true;
      }
      return found;
    };
    for (const node of commandContent.querySelectorAll('h2,h3,h4,pre,code')) {
      if (node.matches('h2,h3,h4')) {
        heading = node;
        annotated = false;
        const title = node.textContent.trim();
        mode = /^(语法|命令格式|用法)/.test(title) ? 'syntax' : /^(选项|参数)/.test(title) ? 'option' : '';
        continue;
      }
      if (!mode || node.closest('.gutter') || node.matches('pre code')) continue;
      const lines = node.querySelectorAll(':scope > .line');
      const candidates = lines.length ? lines : [node];
      for (const line of candidates) {
        if (mode === 'option' && !/^\s*--?[\w?]/.test(line.textContent)) continue;
        if (!annotate(line, /\[[^\[\]\n]{1,48}\]|<[^<>\n]{1,36}>/g) || annotated) continue;
        const legend = document.createElement('p');
        legend.className = 'parameter-key';
        legend.textContent = mode === 'syntax' ? '〈参数〉必填 · [参数] 可选' : '〈参数〉使用此选项时须提供 · [参数] 可选';
        heading.after(legend);
        annotated = true;
      }
    }
  }

  const tagFilter = $('#tag-filter');
  if (tagFilter) tagFilter.addEventListener('input', () => {
    const term = tagFilter.value.trim().toLocaleLowerCase();
    let count = 0;
    all('.tag-directory-item').forEach(item => {
      item.hidden = !item.dataset.tagName.toLocaleLowerCase().includes(term);
      if (!item.hidden) count++;
    });
    $('#tag-filter-count').textContent = count + ' 个标签';
    $('#tag-filter-empty').hidden = count !== 0;
  });


  all('.bookmark-logo img').forEach(img => {
    const box = img.closest('.bookmark-logo');
    const ok = () => box?.classList.add('has-icon');
    const fail = () => { box?.classList.remove('has-icon'); img.remove(); };
    img.addEventListener('load', ok, { once: true });
    img.addEventListener('error', fail, { once: true });
    if (img.complete) {
      if (img.naturalWidth) ok();
      else fail();
    }
  });
  const archiveIndex = $('.logs-index');
  if (archiveIndex) {
    const filter=$('#archive-filter');
    const years=all('.archive-year-group');
    const groups=years.map(year=>({
      year, link:archiveIndex.querySelector('a[href="#'+year.id+'"]'),
      months:[...year.querySelectorAll('.archive-month-block')].map(month=>({
        month, rows:[...month.querySelectorAll('li')].map(row=>({
          row,text:row.textContent.toLowerCase().replace(/\s+/g,' ')
        }))
      }))
    }));
    const sections=all('.archive-timeline details');
    let beforeSearch;
    function updateArchive() {
      const terms=filter.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
      if(terms.length && !beforeSearch) beforeSearch=sections.map(el=>el.open);
      let total=0;
      for(const {year,link,months} of groups) {
        let count=0;
        for(const {month,rows} of months) {
          let hits=0;
          for(const {row,text} of rows) {
            row.hidden=!terms.every(term=>text.includes(term));
            if(!row.hidden) hits++;
          }
          month.hidden=!hits;
          if(terms.length) month.open=!!hits;
          month.querySelector('small').textContent=hits+' 篇';
          count+=hits;
        }
        year.hidden=link.hidden=!count;
        if(terms.length) year.open=!!count;
        year.querySelector('.logs-count').textContent=link.querySelector('span').textContent=count+' 篇';
        total+=count;
      }
      if(!terms.length && beforeSearch) {
        sections.forEach((el,i)=>el.open=beforeSearch[i]);
        beforeSearch=null;
      }
      archiveIndex.hidden=!total;
      $('#archive-total').textContent=total?'共 '+total+' 篇':'没有匹配文章，请更换关键词';
    }
    filter.addEventListener('input',updateArchive);
    $('#archive-expand').onclick=()=>sections.forEach(el=>el.open=true);
    $('#archive-collapse').onclick=()=>years.forEach(el=>el.open=false);
    if(filter.value) updateArchive();
    function openArchiveYear(hash) {
      const year = /^#logs-\d{4}$/.test(hash) && document.getElementById(hash.slice(1));
      if (year) {
        year.open=true;
        for(const {link} of groups) {
          if(link.hash===hash) link.setAttribute('aria-current','location');
          else link.removeAttribute('aria-current');
        }
      }
      return year;
    }
    archiveIndex.addEventListener('click',event=>{
      if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = event.target.closest('a');
      if (link) openArchiveYear(link.hash);
    });
    addEventListener('hashchange',()=>openArchiveYear(location.hash));
    const initialYear = openArchiveYear(location.hash);
    if (initialYear) initialYear.scrollIntoView();
  }
  const bookmarkQuery = $('#bookmark-query');
  if (bookmarkQuery) {
    const normalize = value => value.normalize('NFKC').toLocaleLowerCase();
    const clearBookmarkQuery = $('#bookmark-clear');
    const accessButtons = all('[data-bookmark-access]');
    let activeAccess = '';
    const bookmarkAliases = {
      k8s: 'kubernetes',
      tc: '图床',
      hk: '海康',
      dh: '大华',
      hw: '华为',
      rj: '锐捷',
      gb: '国家标准',
      wl: '网络',
      rd: '弱电',
      ly: '软路由'
    };
    const categories = all('[data-bookmark-group]');
    const bookmarkGroups = all('.bookmark-group').map(group => ({
      group,
      category:categories.find(link=>link.dataset.bookmarkGroup===group.id),
      count:group.querySelector('[data-group-count]'),
      cards:[...group.querySelectorAll('.bookmark-card')].map(card=>[card,normalize([card.textContent,group.querySelector('h2')?.textContent,card.dataset.bookmarkAccessVal,card.dataset.bookmarkKeywords].join(' ')),card.dataset.bookmarkAccessVal||''])
    }));
    const categoryNav = $('.bookmark-categories');
    let activeCategory = null;
    let categoryFrame = 0;
    function updateCategory(preferHash = false) {
      const visible = bookmarkGroups.filter(({group})=>!group.hidden);
      const target = preferHash ? document.getElementById(location.hash.slice(1)) : null;
      const linked = target && visible.find(({group})=>group===target||group.contains(target));
      const scrollPadding = parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop)||0;
      const scrollMargin = visible.length ? parseFloat(getComputedStyle(visible[0].group).scrollMarginTop) : 0;
      const threshold = scrollPadding + scrollMargin + 12;
      const inView = visible.findLast(({group})=>group.getBoundingClientRect().top<=threshold);
      const current = (linked||inView||visible[0])?.category || null;
      if (current===activeCategory) return;
      activeCategory?.removeAttribute('aria-current');
      activeCategory = current;
      if (!current) return;
      current.setAttribute('aria-current','location');
      if (categoryNav.scrollWidth>categoryNav.clientWidth) {
        const item = current.getBoundingClientRect();
        const nav = categoryNav.getBoundingClientRect();
        if (item.left<nav.left) categoryNav.scrollLeft += item.left-nav.left;
        else if (item.right>nav.right) categoryNav.scrollLeft += item.right-nav.right;
      }
    }
    function queueCategoryUpdate() {
      if (categoryFrame) return;
      categoryFrame=requestAnimationFrame(()=>{
        categoryFrame=0;
        updateCategory();
      });
    }
    function filterBookmarks() {
      const terms = normalize(bookmarkQuery.value).trim().split(/\s+/).filter(Boolean);
      let count = 0, groups = 0;
      bookmarkGroups.forEach(({group,category,count:groupCount,cards}) => {
        let visible = 0;
        for (const [card,keywords,access] of cards) {
          const accessMatch = !activeAccess || access === activeAccess;
          const textMatch = terms.every(term => keywords.includes(term) || (bookmarkAliases[term] && keywords.includes(bookmarkAliases[term])));
          const hide = !(accessMatch && textMatch);
          card.hidden = hide;
          const wrap = card.closest('[data-bookmark-wrap]');
          if (wrap) wrap.hidden = hide;
          if (!hide) visible++;
        }
        group.hidden = visible === 0;
        groupCount.textContent = visible + ' 个站点';
        if (category) {
          category.hidden = !visible;
          category.querySelector('small').textContent = visible;
        }
        count += visible;
        if (visible) groups++;
      });
      $('#bookmark-result-count').textContent = count + ' 个站点 · ' + groups + ' 个分类';
      $('#bookmark-empty').hidden = count !== 0;
      clearBookmarkQuery.hidden = bookmarkQuery.value === '' && !activeAccess;
      updateCategory();
    }
    accessButtons.forEach(btn => {
      btn.addEventListener('click', () => {
        activeAccess = btn.dataset.bookmarkAccess || '';
        accessButtons.forEach(item => item.classList.toggle('is-active', item === btn));
        filterBookmarks();
      });
    });
    function updateBookmarkQuery() {
      const url = new URL(location.href);
      const query = bookmarkQuery.value.trim();
      if (query) url.searchParams.set('q',query);
      else url.searchParams.delete('q');
      if (url.href!==location.href) history.replaceState(history.state,'',url);
      filterBookmarks();
    }
    function restoreBookmarkQuery() {
      bookmarkQuery.value = new URLSearchParams(location.search).get('q') || '';
      filterBookmarks();
      updateCategory(true);
    }
    bookmarkQuery.addEventListener('input',updateBookmarkQuery);
    clearBookmarkQuery.addEventListener('click',()=>{
      bookmarkQuery.value = '';
      activeAccess = '';
      accessButtons.forEach(item => item.classList.toggle('is-active', !item.dataset.bookmarkAccess));
      updateBookmarkQuery();
      bookmarkQuery.focus();
    });
    addEventListener('popstate',restoreBookmarkQuery);
    restoreBookmarkQuery();
    addEventListener('hashchange',()=>updateCategory(true));
    addEventListener('scroll',queueCategoryUpdate,{passive:true});
    addEventListener('resize',queueCategoryUpdate);
    document.addEventListener('click', async event => {
      const btn = event.target.closest('[data-copy-url]');
      if (!btn) return;
      event.preventDefault();
      if (await copy(btn.dataset.copyUrl)) {
        btn.setAttribute('data-copied', 'true');
        setTimeout(() => btn.removeAttribute('data-copied'), 1400);
      }
    });
  }

  const uptime = $('#motd-uptime');
  function updateUptime() {
    if (!uptime) return;
    const since = new Date(uptime.dataset.since).getTime();
    if (!Number.isFinite(since)) return;
    const minutes = Math.floor(Math.max(0, Date.now() - since) / 60000);
    uptime.textContent = Math.floor(minutes / 1440) + ' days, ' + String(Math.floor(minutes / 60) % 24).padStart(2, '0') + ':' + String(minutes % 60).padStart(2, '0');
  }
  updateUptime();
  if (uptime) setInterval(updateUptime, 60000);
  const login = $('#motd-login');
  if (login) { login.replaceChildren(); login.append('Last login: ' + new Date().toLocaleString(), document.createElement('br'), 'from ' + location.host); }
  const command = $('#typed-command');
  if (command && !reduceMotion) {
    const text = command.textContent;
    command.textContent = '';
    let at = 0;
    const tick = () => { command.textContent = text.slice(0, ++at); if (at < text.length) setTimeout(tick, 85); };
    setTimeout(tick, 200);
  }

  /* Interactive MOTD tabs & mini CLI */
  function prepareTables() {
    for (const table of all('.prose table')) {
      if (table.closest('figure.highlight, .code-window, .mobile-table, .table-scroll')) continue;
      const frame = document.createElement('div');
      const scroller = document.createElement('div');
      frame.className = 'mobile-table';
      scroller.setAttribute('role', 'region');
      scroller.setAttribute('aria-label', table.caption?.textContent || '文章表格');
      table.before(frame);
      frame.append(scroller);
      scroller.append(table);
      const update = () => {
        const wide = scroller.scrollWidth > scroller.clientWidth + 1;
        frame.classList.toggle('wide', wide);
        scroller.tabIndex = wide ? 0 : -1;
      };
      if (window.ResizeObserver) {
        const observer = new ResizeObserver(update);
        observer.observe(scroller);
        observer.observe(table);
      }
      update();
    }
  }
  phone.addEventListener('change', prepareTables);
  prepareTables();

  const motdShell = $('[data-motd-shell]');
  if (motdShell) {
    const toggle = motdShell.querySelector('.terminal-toggle');
    const key = 'dosbat:mobile-terminal';
    let expanded = false;
    try { expanded = localStorage.getItem(key) === 'open'; } catch {}
    function renderTerminal() {
      toggle.hidden = !phone.matches;
      toggle.setAttribute('aria-expanded', String(expanded));
      toggle.querySelector('span').textContent = expanded ? '收起' : '展开';
      motdShell.toggleAttribute('data-collapsed', phone.matches && !expanded);
    }
    toggle.addEventListener('click', () => {
      expanded = !expanded;
      try { localStorage.setItem(key, expanded ? 'open' : 'closed'); } catch {}
      renderTerminal();
    });
    phone.addEventListener('change', renderTerminal);
    renderTerminal();
    const tabs = [...motdShell.querySelectorAll('[data-motd-tab]')];
    const panes = [...motdShell.querySelectorAll('[data-motd-pane]')];
    tabs.forEach(tab => tab.addEventListener('click', () => {
      const target = tab.dataset.motdTab;
      tabs.forEach(item => item.setAttribute('aria-selected', String(item === tab)));
      panes.forEach(pane => { pane.hidden = pane.dataset.motdPane !== target; });
    }));
    const cliForm = $('#motd-cli-form');
    const cliInput = $('#motd-cli-input');
    const cliOutput = $('#motd-cli-output');
    const cliWrap = motdShell.querySelector('[data-motd-meta]');
    if (cliForm && cliInput && cliOutput && cliWrap) {
      let meta = {};
      try { meta = JSON.parse(cliWrap.dataset.motdMeta || '{}'); } catch { meta = {}; }
      const printLines = lines => {
        cliOutput.replaceChildren();
        for (const entry of lines) {
          const line = document.createElement('div');
          if (typeof entry === 'string') line.textContent = entry;
          else if (entry.href) {
            const link = document.createElement('a');
            link.href = entry.href;
            link.textContent = entry.text;
            line.append(link);
          }
          cliOutput.append(line);
        }
        cliOutput.hidden = !lines.length;
      };
      const commands = [];
      let position = 0;
      let draft = '';
      cliInput.addEventListener('keydown', event => {
        if (event.isComposing || !commands.length || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
        event.preventDefault();
        if (position === commands.length) draft = cliInput.value;
        const step = event.key === 'ArrowUp' ? -1 : 1;
        position = Math.max(0, Math.min(position + step, commands.length));
        cliInput.value = commands[position] ?? draft;
        const end = cliInput.value.length;
        cliInput.setSelectionRange(end, end);
      });
      cliForm.addEventListener('submit', event => {
        event.preventDefault();
        const raw = cliInput.value.trim();
        cliInput.value = '';
        if (!raw) return;
        if (commands.at(-1) !== raw) commands.push(raw);
        if (commands.length > 30) commands.shift();
        position = commands.length;
        draft = '';
        const [cmd, ...rest] = raw.split(/\s+/);
        const arg = rest.join(' ').trim();
        const low = cmd.toLowerCase();
        if (low === 'clear') { printLines([]); return; }
        if (low === 'help') {
          printLines([
            '可用命令: help | status | ls | tags | about | search <关键词> | clear'
          ]);
          return;
        }
        if (low === 'status') {
          printLines([
            'POSTS: ' + (meta.posts ?? 0) + '  |  TAGS: ' + (meta.tags ?? 0) + '  |  UPTIME: ' + ($('#motd-uptime')?.textContent || '—'),
            meta.latest ? 'LATEST: [' + meta.latest.date + '] ' + meta.latest.title : 'LATEST: 暂无文章'
          ]);
          return;
        }
        if (low === 'ls') {
          const items = (meta.recent || []).slice(0, 5).map(item => ({ text: item.date + '  ' + item.title, href: item.url }));
          printLines(items.length ? items : ['(empty)']);
          return;
        }
        if (low === 'tags') {
          const items = (meta.topTags || []).map(item => '#' + item.name + '(' + item.count + ')').join('  ');
          printLines([items || '(none)', { text: '→ 查看全部标签', href: meta.tagsUrl || '/tags/' }]);
          return;
        }
        if (low === 'about') {
          printLines([{ text: '→ 打开「关于本站」', href: meta.aboutUrl || '/about/' }]);
          return;
        }
        if (low === 'search') {
          if (searchEnabled) openSearch(arg);
          else printLines(['当前站点未启用搜索。']);
          return;
        }
        printLines(['bash: ' + cmd + ': command not found (输入 help 查看可用命令)']);
      });
    }
  }

  /* Expandable home tag cloud */
  const cloudExpand = $('#cloud-expand');
  if (cloudExpand) {
    const extraTags = all('#home-cloud-tags [data-extra-tag]');
    cloudExpand.addEventListener('click', () => {
      const expanded = cloudExpand.getAttribute('aria-expanded') === 'true';
      extraTags.forEach(tag => { tag.hidden = expanded; });
      cloudExpand.setAttribute('aria-expanded', String(!expanded));
      cloudExpand.textContent = expanded ? '展开更多标签 (+' + extraTags.length + ')' : '收起标签';
    });
  }
})();

/* Handbook demo */
(()=>{
 const input=document.querySelector('#handbook-query');if(!input)return;
 const groups=[...document.querySelectorAll('.handbook-group')],count=document.querySelector('#handbook-count'),empty=document.querySelector('#handbook-empty');
 const overview=document.querySelector('#linux-command-overview');
 let composing=false;
 const filter=()=>{if(composing)return;const words=input.value.trim().toLowerCase().split(/\s+/).filter(Boolean);let total=0;
 groups.forEach(group=>{let visible=0;group.querySelectorAll('[data-handbook-search]').forEach(item=>{item.hidden=!words.every(word=>item.dataset.handbookSearch.includes(word));if(!item.hidden)visible++;});group.hidden=!visible||Boolean(overview&&!words.length);const disclosure=group.querySelector('details');if(disclosure)disclosure.open=words.length>0&&visible>0;group.querySelector('h2 small').textContent=visible;total+=visible;
 const link=document.querySelector('.handbook-categories a[href="#'+group.id+'"]');if(link)link.hidden=!visible;
 });count.textContent=total+(overview?' 条命令':' 个条目');empty.hidden=total!==0;if(overview)overview.hidden=words.length>0;};
 input.addEventListener('compositionstart',()=>{composing=true;});input.addEventListener('compositionend',()=>{composing=false;filter();});input.addEventListener('input',filter);
 input.form.addEventListener('submit',event=>{
   event.preventDefault();
   if(!overview||composing||!input.value.trim())return;
   filter();
   const matches=[...document.querySelectorAll('.handbook-group:not([hidden]) .handbook-entry:not([hidden])')];
   const key=input.value.trim().toLowerCase();
   const first=matches.find(item=>item.querySelector('b').textContent.toLowerCase()===key)||matches[0];
   first?.focus();
 });
})();

(() => {
  const nav = document.querySelector('.handbook-categories');
  if (!nav) return;
  const disclosures = [...document.querySelectorAll('.handbook-disclosure')];
  const toggleAll = document.querySelector('#handbook-toggle-all');
  function syncToggleAll() {
    if (!toggleAll || !disclosures.length) return;
    const allOpen = disclosures.every(d => d.open);
    toggleAll.dataset.expanded = String(allOpen);
    toggleAll.textContent = allOpen ? '收起全部' : '展开全部';
  }
  toggleAll?.addEventListener('click', () => {
    const next = toggleAll.dataset.expanded !== 'true';
    disclosures.forEach(d => { d.open = next; });
    syncToggleAll();
  });
  disclosures.forEach(d => d.addEventListener('toggle', syncToggleAll));
  syncToggleAll();
  function reveal(hash) {
    const group = hash ? document.getElementById(hash.slice(1)) : null;
    const details = group?.querySelector('.handbook-disclosure');
    if (!details) return;
    details.open = true;
    syncToggleAll();
    nav.querySelectorAll('a').forEach(link => {
      if (link.hash === hash) link.setAttribute('aria-current', 'location');
      else link.removeAttribute('aria-current');
    });
  }
  nav.addEventListener('click', event => {
    const link = event.target.closest('a');
    if (link) reveal(link.hash);
  });
  addEventListener('hashchange', () => reveal(location.hash));
  reveal(location.hash);
})();

(() => {
  const pills = [...document.querySelectorAll('.manual-cat-pill')];
  const groups = [...document.querySelectorAll('.manual-cat-group')];
  if (!pills.length || !groups.length) return;
  const validIds = new Set(groups.map(g => g.dataset.manualGroup));
  function selectCat(cat, updateHash) {
    const next = validIds.has(cat) ? cat : 'all';
    pills.forEach(btn => btn.setAttribute('aria-pressed', String(btn.dataset.manualCat === next)));
    groups.forEach(g => { g.hidden = next !== 'all' && g.dataset.manualGroup !== next; });
    if (updateHash) {
      const targetUrl = next === 'all' ? location.pathname + location.search : '#cat-' + next;
      try { history.replaceState(null, '', targetUrl); } catch {}
    }
  }
  function applyFromHash() {
    const m = location.hash.match(/^#cat-([a-z0-9_-]+)$/i);
    if (m && validIds.has(m[1])) {
      selectCat(m[1], false);
      const menu = document.getElementById('manuals-menu');
      if (menu) menu.open = false;
      const section = document.getElementById('quick-reference');
      if (section) section.scrollIntoView({ behavior: 'instant', block: 'start' });
    } else if (!location.hash) {
      selectCat('all', false);
    }
  }
  pills.forEach(btn => btn.addEventListener('click', () => selectCat(btn.dataset.manualCat, true)));
  addEventListener('hashchange', applyFromHash);
  applyFromHash();
})();

(() => {
  const notices = [...document.querySelectorAll('.article-outdated-notice[data-outdated-ref]')];
  if (!notices.length) return;
  const now = Date.now();
  notices.forEach(el => {
    const refMs = Date.parse(el.dataset.outdatedRef || '');
    const thresholdDays = Math.max(1, Number(el.dataset.outdatedDays) || 730);
    if (!Number.isFinite(refMs)) return;
    const diffDays = Math.max(0, Math.floor((now - refMs) / 86400000));
    if (diffDays < thresholdDays) {
      el.hidden = true;
      return;
    }
    const years = Math.floor(diffDays / 365);
    const months = Math.floor((diffDays % 365) / 30);
    const text = years >= 1
      ? (months > 0 ? '距今已 ' + years + ' 年 ' + months + ' 个月' : '距今已满 ' + years + ' 年')
      : '距今已 ' + diffDays + ' 天';
    const slot = el.querySelector('[data-outdated-elapsed]');
    if (slot) slot.textContent = text;
    el.hidden = false;
  });
})();

(() => {
  const prose = document.querySelector('.paper .prose');
  if (!prose || typeof HTMLDialogElement === 'undefined') return;
  let dialog, imgEl, captionEl, closeBtn;
  function ensureDialog() {
    if (dialog) return dialog;
    dialog = document.createElement('dialog');
    dialog.className = 'img-lightbox';
    dialog.setAttribute('aria-label', '图片放大预览');
    const frame = document.createElement('figure');
    frame.className = 'img-lightbox-stage';
    imgEl = document.createElement('img');
    imgEl.alt = '';
    captionEl = document.createElement('figcaption');
    captionEl.className = 'img-lightbox-caption';
    closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'img-lightbox-close';
    closeBtn.setAttribute('aria-label', '关闭图片预览');
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', () => dialog.close());
    frame.append(imgEl, captionEl);
    dialog.append(closeBtn, frame);
    dialog.addEventListener('click', e => {
      if (e.target === dialog) dialog.close();
    });
    document.body.append(dialog);
    return dialog;
  }
  prose.addEventListener('click', e => {
    const target = e.target.closest('img');
    if (!target || target.closest('a')) return;
    const w = target.naturalWidth || target.clientWidth || 0;
    const h = target.naturalHeight || target.clientHeight || 0;
    if (w < 80 && h < 80) return;
    const src = target.currentSrc || target.getAttribute('src');
    if (!src) return;
    const lb = ensureDialog();
    const isSvg = /\.svg(?:[?#]|$)/i.test(src);
    imgEl.src = src;
    imgEl.alt = target.alt || '';
    imgEl.classList.toggle('is-svg', isSvg);
    captionEl.textContent = target.alt || '';
    captionEl.hidden = !target.alt;
    if (!lb.open) lb.showModal();
  });
})();