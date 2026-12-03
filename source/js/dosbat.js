/* Progressive enhancement. Page content and navigation are rendered by Hexo. */
(() => {
  'use strict';
  const $ = selector => document.querySelector(selector);
  const all = selector => [...document.querySelectorAll(selector)];
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const behavior = reduceMotion ? 'instant' : 'smooth';
  const search = $('#search-dialog');
  const query = $('#query');
  const results = $('#results');
  const status = $('#search-status');
  const toastBox = $('#toast');
  let toastTimer;
  function toast(message) {
    toastBox.textContent = message;
    toastBox.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastBox.classList.remove('show'), 2200);
  }
  async function copy(text) {
    try { await navigator.clipboard.writeText(text); toast('已复制到剪贴板'); return true; }
    catch { toast('浏览器未允许复制，请手动选择内容'); return false; }
  }

  let index;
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
  async function loadIndex() { index = await loader.load(); return index; }
  function resultNode(item, terms) {
    const link = document.createElement('a');
    const url = new URL(item.url, location.href);
    if (url.origin !== location.origin || !['http:', 'https:'].includes(url.protocol)) return null;
    link.className = 'result';
    link.href = url.href;
    for (const [tag, text] of [['small', item.type + ' / ' + item.category], ['b', item.title], ['p', terms.length ? DosbatSearch.excerpt(item, terms) : item.desc]]) {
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
  function paint() {
    if (!index) return;
    const raw = query.value.trim();
    results.hidden = !raw;
    if (!raw) {
      status.textContent = 'grep: ready · 输入关键词开始检索';
      results.replaceChildren();
      return;
    }
    const terms = raw.toLowerCase().split(/\s+/).filter(Boolean);
    const matches = DosbatSearch.deduplicate(index.filter(p => terms.every(term =>
      [p.title, p.desc, p.category, p.type, ...(p.tags || []), p.content].join(' ').toLowerCase().includes(term))));
    const shown = matches.slice(0, resultLimit);
    status.textContent = raw
      ? matches.length ? 'grep: ' + matches.length + ' matches for ' + JSON.stringify(raw) : 'grep: no match for ' + JSON.stringify(raw)
      : 'grep: ready · 输入关键词开始检索';
    results.replaceChildren();
    for (const item of shown) { const node = resultNode(item, terms); if (node) results.append(node); }
    if (!matches.length) {
      const hint = document.createElement('p');
      hint.className = 'empty grep-empty';
      hint.textContent = '没有找到相关内容。试试更短的关键词。';
      results.append(hint);
    }
    if (matches.length > shown.length) {
      const hint = document.createElement('p');
      hint.className = 'muted small';
      hint.textContent = '仅展示前 ' + resultLimit + ' 条，请增加关键词缩小范围。';
      results.append(hint);
    }
  }
  async function openSearch(word = '') {
    if (!searchEnabled) return;
    query.value = word;
    if (!search.open) { searchOpener = document.activeElement; search.showModal(); }
    query.focus();
    if (!index) {
      status.textContent = 'grep: loading · 正在加载搜索索引…';
      results.replaceChildren();
      try { await loadIndex(); }
      catch {
        status.textContent = 'grep: 搜索索引暂时不可用';
        const retry = document.createElement('button');
        retry.className = 'chip';
        retry.textContent = '重新加载';
        retry.addEventListener('click', () => openSearch(query.value));
        results.replaceChildren(retry);
        return;
      }
    }
    paint();
  }
  all('[data-search]').forEach(button => button.addEventListener('click', () => openSearch()));
  query.addEventListener('input', paint);
  $('#search-close').addEventListener('click', () => search.close());
  search.addEventListener('close', () => { if (searchOpener?.isConnected) searchOpener.focus(); });
  search.addEventListener('click', event => { if (event.target === search) search.close(); });
  search.addEventListener('keydown', event => {
    if (event.isComposing) return;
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
      all('header details[open], .floating details[open]').forEach(details => { details.open = false; });
      $('#mobile-menu').hidden = true;
      $('#menu-toggle').setAttribute('aria-expanded', 'false');
    }
  });

  const themeButton = $('#theme-toggle');
  function setTheme(dark) {
    document.body.classList.toggle('dark', dark);
    themeButton.setAttribute('aria-label', dark ? '切换浅色模式' : '切换深色模式');
    $('#rail-theme span').textContent = dark ? '切换浅色模式' : '切换深色模式';
    // The same SVG style is used in both theme states.
    themeButton.querySelector('svg').style.transform = dark ? 'rotate(-25deg)' : '';
  }
  try { setTheme(localStorage.getItem('dosbat-theme') === 'dark'); } catch { /* Storage is optional. */ }
  themeButton.addEventListener('click', () => {
    const dark = !document.body.classList.contains('dark');
    setTheme(dark);
    try { localStorage.setItem('dosbat-theme', dark ? 'dark' : 'light'); } catch { /* Storage is optional. */ }
  });
  $('#rail-theme').addEventListener('click', () => themeButton.click());
  $('#rail-search').addEventListener('click', () => { $('.floating-settings').open = false; });
  const menu = $('#mobile-menu');
  $('#menu-toggle').addEventListener('click', () => {
    menu.hidden = !menu.hidden;
    $('#menu-toggle').setAttribute('aria-expanded', String(!menu.hidden));
  });
  document.addEventListener('click', event => {
    if (!event.target.closest('details')) all('header details, .floating details').forEach(details => { details.open = false; });
    if (!event.target.closest('#menu-toggle, #mobile-menu')) { menu.hidden = true; $('#menu-toggle').setAttribute('aria-expanded', 'false'); }
  });
  function progress() {
    const max = document.documentElement.scrollHeight - innerHeight;
    $('#progress').textContent = (max > 0 ? Math.round(scrollY / max * 100) : 0) + '%';
    $('.floating').classList.toggle('is-visible', scrollY > 120);
  }
  addEventListener('scroll', progress, { passive: true });
  addEventListener('resize', progress);
  addEventListener('load', progress);
  progress();
  $('#top-button').addEventListener('click', () => scrollTo({ top: 0, behavior }));
  $('#bottom-button').addEventListener('click', () => scrollTo({ top: document.documentElement.scrollHeight, behavior }));

  const toc = $('.toc:not([hidden])');
  const headings = all('.prose h1[id], .prose h2[id], .prose h3[id]');
  $('#toc-button').hidden = !toc || !headings.length;
  if (toc && headings.length) {
    const links = [...toc.querySelectorAll('a')];
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) if (entry.isIntersecting) {
        for (const link of links) {
          let id;
          try { id = decodeURIComponent(link.hash.slice(1)); } catch { id = link.hash.slice(1); }
          link.classList.toggle('active', id === entry.target.id);
        }
      }
    }, { rootMargin: '-100px 0px -65% 0px' });
    headings.forEach(heading => observer.observe(heading));
    $('#toc-links').classList.add('toc-links-mobile');
    const sourceList = toc.querySelector('ol');
    if (sourceList) {
      const mobileList = sourceList.cloneNode(true);
      mobileList.classList.remove('toc');
      $('#toc-links').append(mobileList);
    }
    $('#toc-button').addEventListener('click', () => $('#toc-dialog').showModal());
    $('#toc-links').addEventListener('click', event => { if (event.target.closest('a')) $('#toc-dialog').close(); });
  }
  $('#toc-close').addEventListener('click', () => $('#toc-dialog').close());
  $('#toc-dialog').addEventListener('click', event => { if (event.target === event.currentTarget) event.currentTarget.close(); });
  const share = $('#share-link');
  if (share) share.addEventListener('click', () => copy(location.href));
  all('.prose pre').filter(pre => !pre.closest('.gutter')).forEach(pre => {
    const block = pre.closest('figure.highlight') || pre;
    let wrapper = block.closest('.code-window');
    if (!wrapper) {
      wrapper = document.createElement('div');
      wrapper.className = 'code-window';
      const head = document.createElement('div');
      head.className = 'code-window-head';
      const dots = document.createElement('span');
      dots.className = 'code-window-dots';
      dots.setAttribute('aria-hidden', 'true');
      for (let i = 0; i < 3; i++) dots.append(document.createElement('i'));
      const label = document.createElement('span');
      label.className = 'code-language';
      const code = pre.querySelector('code');
      label.textContent = ((code && [...code.classList].find(name => name.startsWith('language-')) || '').replace('language-', '') || 'TEXT').toUpperCase();
      const button = document.createElement('button');
      button.className = 'code-copy';
      button.textContent = '复制';
      button.setAttribute('aria-label', '复制代码');
      head.append(dots, label, button);
      block.before(wrapper);
      wrapper.append(head, block);
    }
    const button = wrapper.querySelector('.code-copy');
    button.addEventListener('click', async () => {
      if (await copy(pre.textContent)) {
        button.textContent = '已复制';
        setTimeout(() => { button.textContent = '复制'; }, 1800);
      }
    });
  });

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
    const fail = () => img.remove();
    img.addEventListener('error', fail, { once: true });
    if (img.complete && !img.naturalWidth) fail();
  });
  const bookmarkQuery = $('#bookmark-query');
  if (bookmarkQuery) {
    const bookmarkGroups = all('.bookmark-group');
    bookmarkQuery.addEventListener('input', () => {
      const term = bookmarkQuery.value.trim().toLocaleLowerCase();
      let count = 0, groups = 0;
      bookmarkGroups.forEach(group => {
        let visible = 0;
        [...group.querySelectorAll('.bookmark-card')].forEach(card => {
          card.hidden = !card.dataset.bookmarkText.toLocaleLowerCase().includes(term);
          if (!card.hidden) visible++;
        });
        group.hidden = visible === 0;
        group.querySelector('[data-group-count]').textContent = visible + ' 个站点';
        const category = document.querySelector('[data-bookmark-group="' + group.id + '"]');
        category.hidden = !visible;
        category.querySelector('small').textContent = visible;
        count += visible;
        if (visible) groups++;
      });
      $('#bookmark-result-count').textContent = count + ' 个站点 · ' + groups + ' 个分类';
      $('#bookmark-empty').hidden = count !== 0;
    });
    const updateCategory = () => all('[data-bookmark-group]').forEach(link => {
      if (link.hash === location.hash) link.setAttribute('aria-current', 'location');
      else link.removeAttribute('aria-current');
    });
    addEventListener('hashchange', updateCategory);
    updateCategory();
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
})();

/* Handbook demo */
(()=>{
 const input=document.querySelector('#handbook-query');if(!input)return;
 const groups=[...document.querySelectorAll('.handbook-group')],count=document.querySelector('#handbook-count'),empty=document.querySelector('#handbook-empty');
 let composing=false;
 const filter=()=>{if(composing)return;const words=input.value.trim().toLowerCase().split(/\s+/).filter(Boolean);let total=0;
 groups.forEach(group=>{let visible=0;group.querySelectorAll('[data-handbook-search]').forEach(item=>{item.hidden=!words.every(word=>item.dataset.handbookSearch.includes(word));if(!item.hidden)visible++;});group.hidden=!visible;const disclosure=group.querySelector('details');if(disclosure)disclosure.open=words.length>0&&visible>0;group.querySelector('h2 small').textContent=visible;total+=visible;
 const link=document.querySelector('.handbook-categories a[href="#'+group.id+'"]');if(link)link.hidden=!visible;
 });count.textContent=total+' 个条目';empty.hidden=total!==0;};
 input.addEventListener('compositionstart',()=>{composing=true;});input.addEventListener('compositionend',()=>{composing=false;filter();});input.addEventListener('input',filter);
})();

/* End handbook demo */
(()=>{const reveal=()=>{const id=decodeURIComponent(location.hash.slice(1));if(!id)return;const group=document.getElementById(id);const details=group?.querySelector('details');if(details)details.open=true;};addEventListener('hashchange',reveal);reveal();})();
