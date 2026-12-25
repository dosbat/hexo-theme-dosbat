(() => {
  'use strict';
  const root = document.querySelector('.radar');
  if (!root) return;
  const section = root.dataset.radarKey;
  const siteBase = new URL(root.dataset.siteBase, location.href);
  const requestedView = new URLSearchParams(location.search).get('view');
  if (section === 'calc' && requestedView === 'ports') {
    location.replace(new URL('tools/ports/', siteBase));
    return;
  }
  const firstView = root.dataset.firstView;
  const activeStripPill = root.querySelector('.radar-tool-strip .radar-tool-pill[aria-current="page"]');
  if (activeStripPill?.parentElement) {
    const strip = activeStripPill.parentElement;
    strip.scrollLeft = Math.max(0, activeStripPill.offsetLeft - (strip.clientWidth - activeStripPill.offsetWidth) / 2);
  }
  const viewButtons = [...root.querySelectorAll('[data-view]')];
  const panes = [...root.querySelectorAll('[data-view-pane]')];
  const updated = root.querySelector('#radar-updated');
  const refresher = root.querySelector('#radar-refresh');
  const labels = {
    calc: '浏览器本地计算',
    dev: '浏览器本地运算',
    electric: '电工核算 & 公共 API',
    util: '公共 API 实时查询',
    finance: '纯前端财税运算',
    probe: '纯前端实时探测'
  };
  if (updated) {
    updated.removeAttribute('title');
    updated.removeAttribute('datetime');
    updated.textContent = labels[section] || '浏览器本地计算';
  }
  if (refresher) refresher.hidden = true;

  function readRadarView() {
    const requested = new URLSearchParams(location.search).get('view');
    const selected = viewButtons.some(b => b.dataset.view === requested) ? requested : null;
    const active = selected || firstView;
    if (typeof CustomEvent === 'function' && typeof root.dispatchEvent === 'function') {
      root.dispatchEvent(new CustomEvent('dosbat:tool-view', { detail: active }));
    }
    try {
      const key = 'dosbat-tools-recent-v1';
      const saved = JSON.parse(localStorage.getItem(key) || '[]');
      const id = section + ':' + active;
      const rest = Array.isArray(saved) ? saved.filter(v => v !== id) : [];
      localStorage.setItem(key, JSON.stringify([id, ...rest].slice(0, 6)));
    } catch { /* Local history is optional. */ }
    viewButtons.forEach(b => b.setAttribute('aria-pressed', String(b.dataset.view === active)));
    panes.forEach(p => { p.hidden = p.dataset.viewPane !== active; });
  }

  viewButtons.forEach(button => button.addEventListener('click', () => {
    const url = new URL(location.href);
    url.searchParams.delete('tab');
    url.searchParams.set('view', button.dataset.view);
    if (url.href !== location.href) history.pushState(null, '', url);
    readRadarView();
  }));
  window.addEventListener('popstate', readRadarView);
  readRadarView();
})();
