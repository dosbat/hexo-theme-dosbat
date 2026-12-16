/* Shared by the browser and Node tests; no dependencies or DOM access. */
(function(root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.DosbatSearch = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function() {
  'use strict';
  function canonicalUrl(value) {
    try { const url=new URL(value,'https://local.invalid'); let p=decodeURI(url.pathname).replace(/index\.html$/,''); if(!/\.[^/]+$/.test(p)&&!p.endsWith('/'))p+='/'; return url.origin==='https://local.invalid'?p:url.origin+p; }catch{return value;}
  }
  function deduplicate(items) {
    const seen=new Set(),byURL=new Map(),result=[];for(const item of items){const url=canonicalUrl(item.url);if(seen.has(url)){const existing=byURL.get(url);existing.tags=[...new Set([...(existing.tags||[]),...(item.tags||[])])];if(item.category&&!String(existing.category||'').includes(item.category))existing.category=[existing.category,item.category].filter(Boolean).join(' / ');continue;}seen.add(url);const record={...item,url,tags:[...(item.tags||[])]};result.push(record);byURL.set(url,record);}return result;
  }
  function valid(items) {
    return Array.isArray(items) && items.every(item => item && typeof item.title === 'string' && typeof item.url === 'string' && typeof item.content === 'string' && typeof item.desc === 'string' && Array.isArray(item.tags));
  }
  function create(options) {
    const key = 'dosbat-search:' + options.url;
    let index, pending;
    const now = options.now || Date.now;
    function readCache() {
      if (!options.cache || !options.storage || !options.version) return;
      try {
        const raw = options.storage.getItem(key);
        if (!raw) return;
        const cached = JSON.parse(raw);
        if (cached.version !== options.version || cached.expires <= now() || !valid(cached.items)) { options.storage.removeItem(key); return; }
        return cached.items;
      } catch { try { options.storage.removeItem(key); } catch {} }
    }
    function store(items) {
      if (!options.cache || !options.storage || !options.version) return;
      try {
        const raw = JSON.stringify({ version: options.version, expires: now() + options.cacheHours * 3600000, items });
        if (raw.length * 2 <= options.maxBytes) options.storage.setItem(key, raw);
      } catch { /* Storage denied or quota full: memory cache remains available. */ }
    }
    async function load() {
      if (index) return index;
      const cached = readCache();
      if (cached) { index = cached; return index; }
      if (!pending) pending = (async () => {
        const controller = new AbortController();
        const timeout = new Promise((resolve, reject) => {
          controller.signal.addEventListener('abort', () => reject(new Error('Search index timed out')), { once: true });
        });
        const timer = setTimeout(() => controller.abort(), options.timeoutMs);
        try {
          const response = await Promise.race([options.fetch(options.url, { signal: controller.signal, cache: 'no-cache' }), timeout]);
          if (!response.ok) throw new Error('Search index unavailable: ' + response.status);
          const items = await Promise.race([response.json(), timeout]);
          if (!valid(items)) throw new Error('Invalid search index');
          store(items); index = items; return items;
        } finally { clearTimeout(timer); }
      })().catch(error => { pending = null; throw error; });
      return pending;
    }
    return { load };
  }

  function pattern(terms) {
    const words = [...new Set(terms.filter(Boolean))].sort((a, b) => b.length - a.length);
    return words.length ? new RegExp(words.map(word => word.replace(/[.*+?^\u0024{}()|[\]\\]/g, '\\$&')).join('|'), 'giu') : null;
  }
  function highlightParts(text, terms) {
    text = String(text || '');
    const regex = pattern(terms);
    if (!regex) return [{ text, match: false }];
    const parts = [];
    let end = 0;
    for (const hit of text.matchAll(regex)) {
      if (hit.index > end) parts.push({ text: text.slice(end, hit.index), match: false });
      parts.push({ text: hit[0], match: true });
      end = hit.index + hit[0].length;
    }
    if (end < text.length) parts.push({ text: text.slice(end), match: false });
    return parts;
  }
  function excerpt(item, terms, size = 160) {
    const regex = pattern(terms);
    const candidates = [item.content, item.desc, [...(item.tags || []), item.category].filter(Boolean).join(' · ')].filter(Boolean);
    const text = String((regex && candidates.find(value => regex.test(value))) || item.desc || item.content || '');
    if (regex) regex.lastIndex = 0;
    const hit = regex && regex.exec(text);
    const length = Math.max(size, hit ? hit[0].length : 0);
    let start = hit ? Math.max(0, hit.index - 48) : 0;
    let end = Math.min(text.length, start + length);

    if (start > 0 && /[\uDC00-\uDFFF]/.test(text[start])) start--;
    if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end++;
    return (start ? '…' : '') + text.slice(start, end) + (end < text.length ? '…' : '');
  }

  function rank(items, terms) {
    const phrase = terms.join(' ');
    function score(item) {
      const title = item.title.toLowerCase();
      const tool = item.type === '工具';
      const keywords = (item.keywords || '').toLowerCase().split(/\s+/);
      if (title === phrase) return tool ? 100 : 95;
      if (tool && item.url.includes('?view=') && keywords.includes(phrase)) return 90;
      if (terms.every(t => title.includes(t))) return tool ? 85 : 80;
      if (tool && keywords.includes(phrase)) return 65;
      if (title.startsWith(terms[0])) return 55;
      return tool ? 15 : 0;
    }
    return items.map(item => ({item, score:score(item)}))
      .sort((a,b) => b.score - a.score).map(row => row.item);
  }
  function matchTools(tools, terms) {
    const seen = new Set();
    return rank(tools.filter(item => {
      const text = [item.title, item.keywords, item.desc].join(' ').toLowerCase();
      return terms.every(term => /^[a-z0-9]{1,3}$/.test(term)
        ? text.split(/[^a-z0-9]+/).includes(term) : text.includes(term));
    }), terms).filter(item => {
      if (seen.has(item.url)) return false;
      seen.add(item.url);
      return true;
    });
  }

  return { rank, matchTools, create, valid, excerpt, highlightParts, deduplicate, canonicalUrl };
});
