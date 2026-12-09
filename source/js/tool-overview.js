(() => {
  'use strict';
  const STORAGE_KEY = 'dosbat-tools-favorites-v1';
  const DEFAULT_FAVS = ['mod:brief', 'mod:calc', 'mod:ports', 'probe:ssl', 'probe:ping', 'dev:password'];
  const input = document.querySelector('#tool-overview-query');
  const result = document.querySelector('#tool-overview-result');
  const favSection = document.querySelector('#tool-fav-section');
  const favGrid = document.querySelector('#tool-fav-grid');
  const favCount = document.querySelector('#tool-fav-count');
  const groups = [...document.querySelectorAll('.tool-overview .tool-menu-group')];
  const cardWraps = [...document.querySelectorAll('.tool-overview [data-tool-card]')];

  function loadFavs() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      if (Array.isArray(saved)) return new Set(saved.filter(id => typeof id === 'string'));
    } catch {}
    return new Set(DEFAULT_FAVS);
  }
  const favs = loadFavs();
  function saveFavs() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify([...favs])); } catch {}
  }

  function syncStars() {
    for (const btn of document.querySelectorAll('[data-tool-star]')) {
      const active = favs.has(btn.dataset.toolStar);
      btn.setAttribute('aria-pressed', String(active));
      btn.classList.toggle('is-active', active);
    }
  }

  function renderFavorites() {
    if (!favGrid || !favSection) return;
    const byId = new Map(cardWraps.map(node => [node.dataset.toolId, node]));
    const items = [...favs].map(id => byId.get(id)).filter(Boolean);
    if (favCount) favCount.textContent = '(' + items.length + ')';
    favGrid.replaceChildren();
    for (const source of items) {
      const clone = source.cloneNode(true);
      clone.removeAttribute('data-tool-card');
      clone.hidden = false;
      favGrid.append(clone);
    }
    favSection.hidden = items.length === 0 || Boolean(input?.value.trim());
    syncStars();
  }

  document.addEventListener('click', event => {
    const btn = event.target.closest('[data-tool-star]');
    if (!btn) return;
    event.preventDefault();
    event.stopPropagation();
    const id = btn.dataset.toolStar;
    if (favs.has(id)) favs.delete(id);
    else favs.add(id);
    saveFavs();
    renderFavorites();
  });

  if (input) {
    input.addEventListener('input', () => {
      const query = input.value.trim().toLowerCase();
      const words = query ? query.split(/\s+/) : [];
      let count = 0;
      for (const group of groups) {
        const cards = [...group.querySelectorAll('[data-tool-card]')];
        for (const card of cards) {
          const terms = (card.textContent + ' ' + (card.dataset.toolTerms || '')).toLowerCase();
          const match = !words.length || words.every(word => terms.includes(word));
          card.hidden = !match;
          if (match) count++;
        }
        group.hidden = cards.every(card => card.hidden);
      }
      if (favSection) favSection.hidden = Boolean(query) || favs.size === 0;
      if (result) result.textContent = query ? (count ? '找到 ' + count + ' 项工具' : '暂无匹配工具') : '';
    });
  }

  renderFavorites();
})();
