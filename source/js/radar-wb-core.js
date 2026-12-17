(() => {
  'use strict';
  const root = document.querySelector('.radar');
  if (!root) return;
  const section = root.dataset.radarKey;
  if (!['probe', 'dev', 'electric', 'util', 'finance'].includes(section)) return;

  const csvStore = new Map();
  const copyStore = new Map();
  const dlStore = new Map();

  function el(tag, text, cls) {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  }

  function renderTable(headers, rows) {
    const wrap = el('div', null, 'radar-table-wrap');
    const tbl = el('table', null, 'radar-table');
    const head = tbl.createTHead().insertRow();
    for (const h of headers) head.append(el('th', h));
    const body = tbl.createTBody();
    for (const row of rows) {
      const tr = body.insertRow();
      for (const cell of row) {
        const td = tr.insertCell();
        if (cell instanceof Node) {
          td.append(cell);
        } else {
          const text = cell == null || cell === '' ? '—' : String(cell);
          const httpMatch = text.match(/^HTTP\s+(\d{3})$/i);
          if (httpMatch) {
            const code = Number(httpMatch[1]);
            const tone = code >= 200 && code < 300 ? 'is-green' : code >= 300 && code < 400 ? 'is-amber' : 'is-red';
            td.append(el('span', text, 'apple-pill ' + tone));
          } else if (/^(failed|error|timeout|异常|失败|超时)$/i.test(text)) {
            td.append(el('span', text, 'apple-pill is-red'));
          } else if (/^(正常|有效|通过|OK)$/i.test(text)) {
            td.append(el('span', text, 'apple-pill is-green'));
          } else {
            td.textContent = text;
            if (/^[\d.,:\-+%\/\s]+(ms|s|%|kWh|kVar|kVA|A|V|W|Ω|h|TB|GB|MB|KB|Mbps|MJ\/m²)?$/i.test(text.trim()) || /^\d{1,3}(\.\d{1,3}){3}/.test(text.trim())) {
              td.classList.add('radar-num-cell');
            }
          }
        }
      }
    }
    wrap.append(tbl);
    return wrap;
  }

  function renderKv(pairs) {
    const dl = el('dl', null, 'wb-kv-grid');
    for (const [k, v] of pairs) {
      dl.append(el('dt', k), el('dd', v == null || v === '' ? '—' : String(v)));
    }
    return dl;
  }

  function downloadText(filename, content, mime = 'text/plain;charset=utf-8') {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function toCsv(headers, rows) {
    const esc = v => '"' + String(v ?? '').replace(/"/g, '""') + '"';
    return '\uFEFF' + [headers.map(esc).join(','), ...rows.map(r => r.map(esc).join(','))].join('\n');
  }

  async function copyText(text, btn) {
    const orig = btn.textContent;
    try {
      await navigator.clipboard.writeText(text);
      window.dispatchEvent(new CustomEvent('dosbat:notice',{detail:{message:'已复制'}}));
      btn.textContent = '已复制 ✓';
    } catch {
      btn.textContent = '复制失败';
    }
    setTimeout(() => { btn.textContent = orig; }, 1500);
  }

  function cleanHost(input) {
    const trimmed = String(input || '').trim();
    if (!trimmed) return '';
    try {
      if (/^https?:\/\//i.test(trimmed)) return new URL(trimmed).hostname;
    } catch {}
    return trimmed.replace(/\/.*$/, '');
  }

  function cleanUrl(input) {
    const trimmed = String(input || '').trim();
    if (!trimmed) return '';
    return /^https?:\/\//i.test(trimmed) ? trimmed : 'https://' + trimmed;
  }

  async function fetchJson(url, opts = {}) {
    const res = await fetch(url, { signal: AbortSignal.timeout(15000), ...opts });
    if (!res.ok) throw Error('HTTP ' + res.status);
    return res.json();
  }

  async function queryDoh(host, rrType) {
    const q = '?name=' + encodeURIComponent(host) + '&type=' + encodeURIComponent(rrType);
    const tryEndpoint = (url, headers) => fetchJson(url, { signal: AbortSignal.timeout(8000), ...(headers ? { headers } : {}) });
    try {
      return await Promise.any([
        tryEndpoint('https://dns.alidns.com/resolve' + q),
        tryEndpoint('https://cloudflare-dns.com/dns-query' + q, { Accept: 'application/dns-json' })
      ]);
    } catch {
      return tryEndpoint('https://dns.google/resolve' + q);
    }
  }

  window.DosbatWB = {
    root, section, csvStore, copyStore, dlStore,
    el, renderTable, renderKv, downloadText, toCsv, copyText, cleanHost, cleanUrl, fetchJson, queryDoh
  };

  // ==================== UNIFIED FLOATING FROSTED COPY BUTTON ====================
  const COPY_ICON_SVG = '<svg class="wb-copy-svg is-copy" viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2.5"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
  const CHECK_ICON_SVG = '<svg class="wb-copy-svg is-check" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';

  function extractIoText(node) {
    if (!node) return '';
    if (node.tagName === 'TEXTAREA' || node.tagName === 'INPUT') return node.value || '';
    if (node.classList.contains('wb-kv-grid') || node.classList.contains('wb-kv')) {
      const dts = [...node.querySelectorAll('dt')];
      const dds = [...node.querySelectorAll('dd')];
      if (dts.length && dts.length === dds.length) {
        return dts.map((dt, i) => dt.textContent.trim() + ': ' + dds[i].textContent.trim()).join('\n');
      }
    }
    if (node.classList.contains('radar-table-wrap')) {
      const rows = [...node.querySelectorAll('tr')];
      return rows.map(tr => [...tr.children].map(c => c.textContent.trim()).join('\t')).join('\n');
    }
    return (node.innerText || node.textContent || '').trim();
  }

  function createFloatCopyButton(getText) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'wb-float-copy';
    btn.setAttribute('aria-label', '一键复制结果');
    btn.innerHTML = COPY_ICON_SVG + CHECK_ICON_SVG + '<span class="wb-copy-label">复制</span>';
    let timer;
    btn.addEventListener('click', async event => {
      event.preventDefault();
      event.stopPropagation();
      const text = String(getText() || '').trim();
      if (!text) return;
      let ok = false;
      try {
        await navigator.clipboard.writeText(text);
        window.dispatchEvent(new CustomEvent('dosbat:notice',{detail:{message:'已复制'}}));
        ok = true;
      } catch {
        try {
          const ta = document.createElement('textarea');
          ta.value = text;
          ta.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
          document.body.append(ta);
          ta.select();
          ok = document.execCommand('copy');
          ta.remove();
        } catch {}
      }
      if (!ok) return;
      btn.classList.remove('is-copied');
      void btn.offsetWidth;
      btn.classList.add('is-copied');
      const label = btn.querySelector('.wb-copy-label');
      if (label) label.textContent = '已复制';
      try { navigator.vibrate?.(12); } catch {}
      clearTimeout(timer);
      timer = setTimeout(() => {
        btn.classList.remove('is-copied');
        if (label) label.textContent = '复制';
      }, 1600);
    });
    return btn;
  }

  function wrapOutputWithFloatCopy(targetEl) {
    if (!targetEl || targetEl.dataset.wbFloatCopyReady === '1' || !targetEl.parentNode) return;
    targetEl.dataset.wbFloatCopyReady = '1';
    const wrap = document.createElement('div');
    wrap.className = 'wb-io-box' + (targetEl.tagName === 'TEXTAREA' ? ' is-textarea' : '');
    targetEl.parentNode.insertBefore(wrap, targetEl);
    wrap.append(targetEl, createFloatCopyButton(() => extractIoText(targetEl)));
  }

  function enhanceOutputsIn(container) {
    if (!container) return;
    container.querySelectorAll('textarea[id$="-out"], textarea[id*="robots-out"], textarea[id*="trans-out"], textarea[id*="jwt-out"], .wb-kv-grid, .wb-code, .radar-table-wrap, .wb-sens-preview, .wb-diff-view').forEach(node => {
      if (node.dataset.wbFloatCopyReady === '1' || node.closest('.wb-io-box')) return;
      wrapOutputWithFloatCopy(node);
    });
  }

  enhanceOutputsIn(root);
  root.querySelectorAll('[data-wb-out], [data-fin-out], [data-elec-out], [id$="-out"], .wb-box').forEach(out => {
    if (out.tagName === 'TEXTAREA') return;
    const observer = new MutationObserver(() => enhanceOutputsIn(out));
    observer.observe(out, { childList: true, subtree: true });
  });
})();
