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
  function resultNode(item) {
    const link = document.createElement('a');
    const url = new URL(item.url, location.href);
    if (url.origin !== location.origin || !['http:', 'https:'].includes(url.protocol)) return null;
    link.className = 'result';
    link.href = url.href;
    for (const [tag, text] of [['small', item.type + ' / ' + item.category], ['b', item.title], ['p', item.desc]]) {
      const child = document.createElement(tag);
      child.textContent = text || '';
      link.append(child);
    }
    return link;
  }
  function paint() {
    if (!index) return;
    const raw = query.value.trim();
    const terms = raw.toLowerCase().split(/\s+/).filter(Boolean);
    const matches = index.filter(p => terms.every(term =>
      [p.title, p.desc, p.category, p.type, ...(p.tags || []), p.content].join(' ').toLowerCase().includes(term)));
    const shown = matches.slice(0, resultLimit);
    status.textContent = raw
      ? matches.length ? 'grep: ' + matches.length + ' matches for ' + JSON.stringify(raw) : 'grep: no match for ' + JSON.stringify(raw)
      : 'grep: ready · 输入关键词开始检索';
    results.replaceChildren();
    for (const item of shown) { const node = resultNode(item); if (node) results.append(node); }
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
      all('details[open]').forEach(details => { details.open = false; });
      $('#mobile-menu').hidden = true;
      $('#menu-toggle').setAttribute('aria-expanded', 'false');
    }
  });

  const themeButton = $('#theme-toggle');
  function setTheme(dark) {
    document.body.classList.toggle('dark', dark);
    themeButton.setAttribute('aria-label', dark ? '切换浅色模式' : '切换深色模式');
    // The same SVG style is used in both theme states.
    themeButton.querySelector('svg').style.transform = dark ? 'rotate(-25deg)' : '';
  }
  try { setTheme(localStorage.getItem('dosbat-theme') === 'dark'); } catch { /* Storage is optional. */ }
  themeButton.addEventListener('click', () => {
    const dark = !document.body.classList.contains('dark');
    setTheme(dark);
    try { localStorage.setItem('dosbat-theme', dark ? 'dark' : 'light'); } catch { /* Storage is optional. */ }
  });
  const menu = $('#mobile-menu');
  $('#menu-toggle').addEventListener('click', () => {
    menu.hidden = !menu.hidden;
    $('#menu-toggle').setAttribute('aria-expanded', String(!menu.hidden));
  });
  document.addEventListener('click', event => {
    if (!event.target.closest('details')) all('details').forEach(details => { details.open = false; });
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
    if (block.closest('.copy-wrap')) return;
    const wrapper = document.createElement('div');
    wrapper.className = 'copy-wrap';
    block.before(wrapper);
    wrapper.append(block);
    const button = document.createElement('button');
    button.className = 'copy';
    button.textContent = '复制代码';
    button.addEventListener('click', async () => {
      if (await copy(pre.textContent)) { button.textContent = '已复制'; setTimeout(() => { button.textContent = '复制代码'; }, 1800); }
    });
    wrapper.prepend(button);
  });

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
