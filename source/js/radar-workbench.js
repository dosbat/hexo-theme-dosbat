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

  async function queryRdap(domain) {
    const host = cleanHost(domain).toLowerCase();
    const data = await fetchJson('https://rdap.org/domain/' + encodeURIComponent(host));
    const events = Object.fromEntries((data.events || []).map(e => [e.eventAction, (e.eventDate || '').slice(0, 10)]));
    const registrarEntity = (data.entities || []).find(e => (e.roles || []).includes('registrar'));
    const vcard = registrarEntity?.vcardArray?.[1] || [];
    const fn = vcard.find(item => item[0] === 'fn')?.[3] || registrarEntity?.handle || '—';
    const ns = (data.nameservers || []).map(n => n.ldhName).filter(Boolean).join(', ');
    const status = (data.status || []).join(', ');
    return {
      domain: data.ldhName || host,
      registrar: fn,
      created: events.registration || '—',
      updated: events['last changed'] || events['last update of RDAP database'] || '—',
      expires: events.expiration || '—',
      status: status || '—',
      nameservers: ns || '—'
    };
  }

  async function queryIp(ip) {
    const target = String(ip || '').trim();
    const url = target
      ? 'https://ipwho.is/' + encodeURIComponent(target)
      : 'https://ipwho.is/';
    const d = await fetchJson(url);
    if (d.success === false) throw Error(d.message || 'IP 查询失败');
    return {
      ip: d.ip,
      location: [d.country, d.region, d.city].filter(Boolean).join(' / '),
      asn: d.connection?.asn ? 'AS' + d.connection.asn : '—',
      isp: d.connection?.isp || d.connection?.org || '—',
      timezone: d.timezone?.id || '—',
      type: d.type || '—'
    };
  }

  async function runGlobalping(type, target, countries, measurementOptions = {}) {
    const locations = countries.map(country => ({ country, limit: 1 }));
    const created = await fetchJson('https://api.globalping.io/v1/measurements', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type, target, locations, measurementOptions })
    });
    const pollUrl = 'https://api.globalping.io/v1/measurements/' + encodeURIComponent(created.id);
    for (let i = 0; i < 12; i++) {
      await new Promise(r => setTimeout(r, 900));
      const result = await fetchJson(pollUrl);
      if (result.status !== 'in-progress') return result;
    }
    return fetchJson(pollUrl);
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

  const cdnSignatures = [
    { vendor: 'Cloudflare', cname: /cloudflare|cdn\.cloudflare\.net/i, header: (h) => Boolean(h['cf-ray'] || /cloudflare/i.test(h.server || '')) },
    { vendor: 'Fastly', cname: /fastly|fastlylb/i, header: (h) => Boolean(h['x-fastly-request-id'] || /fastly/i.test(h.via || '') || /cache-/i.test(h['x-served-by'] || '')) },
    { vendor: 'GitHub Pages / Fastly', cname: /github\.io/i, header: (h) => Boolean(h['x-github-request-id'] || /github\.com/i.test(h.server || '')) },
    { vendor: 'AWS CloudFront', cname: /cloudfront\.net/i, header: (h) => Boolean(h['x-amz-cf-id'] || /cloudfront/i.test(h.via || '') || /cloudfront/i.test(h['x-cache'] || '')) },
    { vendor: 'Akamai', cname: /akamai|edgesuite|edgekey|akamaiedge/i, header: (h) => Boolean(h['x-akamai-transformed'] || /akamai/i.test(h.server || '') || /akamai/i.test(h['x-cache'] || '')) },
    { vendor: '阿里云 CDN / DCDN', cname: /kunlun|alikunlun|aliyuncs\.com|w\.cdngslb\.com|cdngslb\.com/i, header: (h) => Boolean(h['x-swift-savetime'] || h['eagleid'] || /tengine|aliyun/i.test(h.server || '') || /aliyun/i.test(h.via || '')) },
    { vendor: '腾讯云 CDN / EdgeOne', cname: /dnsv1\.com|cdn\.dnsv1|qcloud|edgeone|eo-edge/i, header: (h) => Boolean(h['x-edgeone-request-id'] || h['x-nws-log-uuid'] || /eo-edge|nws/i.test(h.server || '')) },
    { vendor: '华为云 CDN', cname: /cdnhwc|huaweicloud/i, header: (h) => Boolean(h['x-hcdn-request-id'] || /huaweicloud/i.test(h.via || '')) },
    { vendor: '网宿科技 (ChinaNetCenter)', cname: /wscdns|lxdns|wscloudcdn|ourwebpic|chinanetcenter/i, header: (h) => Boolean(h['x-via'] && /ws|chinanetcenter/i.test(h['x-via'])) },
    { vendor: 'Vercel Edge Network', cname: /vercel-dns|vercel\.app/i, header: (h) => Boolean(h['x-vercel-id'] || /vercel/i.test(h.server || '')) },
    { vendor: 'Netlify Edge', cname: /netlify/i, header: (h) => Boolean(h['x-nf-request-id'] || /netlify/i.test(h.server || '')) },
    { vendor: 'Azure Front Door / CDN', cname: /azureedge\.net|azurefd\.net/i, header: (h) => Boolean(h['x-azure-ref'] || h['x-msedge-ref']) },
    { vendor: 'Google Cloud CDN', cname: /ghs\.googlehosted|1e100\.net/i, header: (h) => Boolean(/google/i.test(h.via || '') || h['x-goog-generation']) },
    { vendor: 'BunnyCDN', cname: /b-cdn\.net|bunny/i, header: (h) => /bunnycdn/i.test(h.server || '') || Boolean(h['cdn-pullzone']) },
    { vendor: '七牛云 CDN', cname: /qiniudns|clouddn\.com|qbox\.me/i, header: (h) => Boolean(h['x-qnm-cache'] || h['x-reqid']) },
    { vendor: '又拍云 CDN', cname: /aicdn\.com|upyun/i, header: (h) => Boolean(h['x-upyun-content-length'] || /marco/i.test(h.server || '')) },
    { vendor: '百度云加速', cname: /yunjiasu|bdydns/i, header: (h) => /yunjiasu/i.test(h.server || '') },
    { vendor: '火山引擎 CDN', cname: /bytecdntp|volcengine|bytedns/i, header: (h) => Boolean(h['x-tt-trace-id'] || /bytedance/i.test(h.server || '')) },
    { vendor: 'Imperva / Incapsula', cname: /incapdns/i, header: (h) => Boolean(h['x-iinfo'] || /incapsula/i.test(h['x-cdn'] || '')) },
    { vendor: 'Sucuri', cname: /sucuri/i, header: (h) => Boolean(h['x-sucuri-id'] || /sucuri/i.test(h.server || '')) }
  ];

  const ouiVendors = {
    '001E10': 'Huawei Technologies', '00259E': 'Huawei Technologies', '00464B': 'Huawei Technologies', '00E0FC': 'Huawei Technologies',
    '04B0E7': 'Huawei Technologies', '286ED4': 'Huawei Technologies', '4846FB': 'Huawei Technologies', '70723C': 'Huawei Technologies',
    '80FB06': 'Huawei Technologies', 'AC853D': 'Huawei Technologies', 'D46AA8': 'Huawei Technologies', 'F4E3FB': 'Huawei Technologies',
    '00000C': 'Cisco Systems', '000142': 'Cisco Systems', '000C29': 'VMware', '001B0D': 'Cisco Systems',
    '001C0E': 'Cisco Systems', '002304': 'Cisco Systems', '005056': 'VMware', '000569': 'VMware',
    '00155D': 'Microsoft Hyper-V', '525400': 'QEMU / KVM (VirtIO)', '00163E': 'Xen Virtual Machine', '0242AC': 'Docker Container',
    '000FE2': 'H3C / New H3C Technologies', '002389': 'H3C / New H3C Technologies', '3891D5': 'H3C / New H3C Technologies', '74258A': 'H3C / New H3C Technologies',
    'B44326': 'H3C / New H3C Technologies', 'E005C5': 'H3C / New H3C Technologies', '00D0F8': 'Ruijie Networks (锐捷)', '58696C': 'Ruijie Networks (锐捷)',
    '800588': 'Ruijie Networks (锐捷)', '000585': 'Juniper Networks', '0010DB': 'Juniper Networks', '2C2172': 'Juniper Networks',
    '001C73': 'Arista Networks', '28993A': 'Arista Networks', '444CA8': 'Arista Networks', '000C42': 'MikroTik',
    '488F5A': 'MikroTik', '64D154': 'MikroTik', 'D4CA6D': 'MikroTik', '00156D': 'Ubiquiti Networks',
    '18E829': 'Ubiquiti Networks', '245A4C': 'Ubiquiti Networks', '788A20': 'Ubiquiti Networks', 'F09FC2': 'Ubiquiti Networks',
    '00090F': 'Fortinet', '085B0E': 'Fortinet', '704CA5': 'Fortinet', '001B17': 'Palo Alto Networks',
    'B40C25': 'Palo Alto Networks', '0019C6': 'ZTE Corporation', '002293': 'ZTE Corporation', '14CF92': 'TP-Link',
    '50C7BF': 'TP-Link', 'B09575': 'TP-Link', 'D807B6': 'TP-Link', '001422': 'Dell Technologies',
    '180373': 'Dell Technologies', 'B8AC6F': 'Dell Technologies', '0017A4': 'Hewlett Packard Enterprise (HPE)', '3C5282': 'HPE / Aruba',
    '9C8E99': 'Hewlett Packard Enterprise (HPE)', '002590': 'Supermicro', 'AC1F6B': 'Supermicro', '3CECEF': 'Supermicro',
    '001B21': 'Intel Corporate', '3C970E': 'Lenovo', '6805CA': 'Intel Corporate', 'A0369F': 'Intel Corporate',
    '0002C9': 'Mellanox / NVIDIA', '248A07': 'Mellanox / NVIDIA', 'B8CEF6': 'Mellanox / NVIDIA', '00E04C': 'Realtek Semiconductor',
    '001018': 'Broadcom', 'B827EB': 'Raspberry Pi Foundation', 'DC A632': 'Raspberry Pi Foundation', 'DCA632': 'Raspberry Pi Foundation',
    'E45F01': 'Raspberry Pi Foundation', '240AC4': 'Espressif (ESP32/ESP8266)', '30AEA4': 'Espressif (ESP32/ESP8266)',
    '4419B6': 'Hikvision (海康威视)', '54C415': 'Hikvision (海康威视)', 'BCAD28': 'Hikvision (海康威视)', 'C056E3': 'Hikvision (海康威视)',
    '3CEF8C': 'Dahua Technology (大华)', '9002A9': 'Dahua Technology (大华)', '00408C': 'Axis Communications',
    '001CB3': 'Apple Inc.', '3C15C2': 'Apple Inc.', 'A45E60': 'Apple Inc.', 'F01898': 'Apple Inc.'
  };

  function reverseIpPtr(ip) {
    const trimmed = String(ip || '').trim();
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(trimmed)) {
      return trimmed.split('.').reverse().join('.') + '.in-addr.arpa';
    }
    if (trimmed.includes(':')) {
      const [head, tail] = trimmed.split('::');
      const left = head ? head.split(':') : [];
      const right = tail ? tail.split(':') : [];
      const missing = Math.max(0, 8 - left.length - right.length);
      const groups = [...left, ...Array(missing).fill('0'), ...right].map(g => g.padStart(4, '0'));
      if (groups.length === 8) {
        return groups.join('').split('').reverse().join('.') + '.ip6.arpa';
      }
    }
    return '';
  }

  function parseCymruTxt(ans) {
    const raw = (ans?.Answer || []).map(a => String(a.data || '').replace(/^"|"$/g, '').replace(/"\s*"/g, '')).find(s => s.includes('|'));
    return raw ? raw.split('|').map(s => s.trim()) : null;
  }

  async function queryCymruAsn(num) {
    const cleanNum = String(num || '').replace(/^AS/i, '').trim();
    if (!/^\d+$/.test(cleanNum)) return null;
    const parts = parseCymruTxt(await queryDoh('AS' + cleanNum + '.asn.cymru.com', 'TXT'));
    if (!parts) return null;
    return {
      asn: 'AS' + (parts[0] || cleanNum),
      country: parts[1] || '',
      rir: (parts[2] || '').toUpperCase(),
      allocated: parts[3] || '',
      holder: parts[4] || ''
    };
  }

  async function queryCymruIp(ipOrCidr) {
    const baseIp = String(ipOrCidr || '').trim().split('/')[0];
    const ptr = reverseIpPtr(baseIp);
    if (!ptr) return null;
    const lookup = ptr.endsWith('.in-addr.arpa')
      ? ptr.replace(/\.in-addr\.arpa$/, '.origin.asn.cymru.com')
      : ptr.replace(/\.ip6\.arpa$/, '.origin6.asn.cymru.com');
    const parts = parseCymruTxt(await queryDoh(lookup, 'TXT'));
    if (!parts) return null;
    const asnNums = (parts[0] || '').split(/\s+/).filter(n => /^\d+$/.test(n));
    const primaryAsn = asnNums[0] ? await queryCymruAsn(asnNums[0]).catch(() => null) : null;
    return {
      asns: asnNums.map(n => 'AS' + n),
      prefix: parts[1] || '',
      country: parts[2] || '',
      rir: (parts[3] || '').toUpperCase(),
      allocated: parts[4] || '',
      holder: primaryAsn?.holder || ''
    };
  }

  function buildGpRequest(u, method) {
    const req = { path: u.pathname || '/', method };
    const q = u.search.replace(/^\?/, '');
    if (q) req.query = q;
    return req;
  }

  // ==================== PROBE WORKBENCH ====================
  if (section === 'probe') {
    root.querySelectorAll('[data-wb-dl]').forEach(btn => {
      btn.addEventListener('click', () => {
        const item = dlStore.get(btn.dataset.wbDl);
        if (item) downloadText(item.filename, item.content, item.mime);
      });
    });
    root.querySelectorAll('[data-wb-csv]').forEach(btn => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.wbCsv;
        const payload = csvStore.get(key);
        if (payload) downloadText(key + '-' + new Date().toISOString().slice(0, 10) + '.csv', toCsv(payload.headers, payload.rows), 'text/csv;charset=utf-8');
      });
    });

    root.querySelectorAll('[data-wb-copy]').forEach(btn => {
      btn.addEventListener('click', () => {
        const text = copyStore.get(btn.dataset.wbCopy);
        if (text) copyText(text, btn);
      });
    });

    root.querySelectorAll('form[data-wb]').forEach(form => {
      form.addEventListener('submit', async event => {
        event.preventDefault();
        const type = form.dataset.wb;
        const out = root.querySelector('[data-wb-out="' + type + '"]');
        const submit = form.querySelector('button[type="submit"]');
        const csvBtn = root.querySelector('[data-wb-csv="' + type + '"]');
        const copyBtn = root.querySelector('[data-wb-copy="' + type + '"]');
        const dlBtn = root.querySelector('[data-wb-dl="' + type + '"]');
        if (csvBtn) csvBtn.hidden = true;
        if (copyBtn) copyBtn.hidden = true;
        if (dlBtn) dlBtn.hidden = true;
        if (submit) submit.disabled = true;
        out.replaceChildren(el('p', '正在实时探测，请稍候…', 'radar-message'));

        try {
          if (type === 'whois') {
            const info = await queryRdap(form.target.value);
            out.replaceChildren(renderKv([
              ['域名', info.domain],
              ['注册商', info.registrar],
              ['注册日期', info.created],
              ['最近更新', info.updated],
              ['到期日期', info.expires],
              ['DNS 服务器', info.nameservers],
              ['域名状态', info.status]
            ]));
          } else if (type === 'whois-batch') {
            const list = form.targets.value.split(/\r?\n/).map(cleanHost).filter(Boolean).slice(0, 20);
            const settled = await Promise.allSettled(list.map(d => queryRdap(d)));
            const headers = ['域名', '注册商', '注册日期', '到期日期', '状态'];
            const rows = list.map((d, i) => settled[i].status === 'fulfilled'
              ? [settled[i].value.domain, settled[i].value.registrar, settled[i].value.created, settled[i].value.expires, settled[i].value.status]
              : [d, '查询失败: ' + settled[i].reason.message, '—', '—', '—']);
            csvStore.set(type, { headers, rows });
            if (csvBtn) csvBtn.hidden = false;
            out.replaceChildren(renderTable(headers, rows));
          } else if (type === 'ip') {
            const info = await queryIp(form.target.value);
            out.replaceChildren(renderKv([
              ['IP 地址', info.ip],
              ['协议类型', info.type],
              ['地理位置', info.location],
              ['ASN', info.asn],
              ['运营商 / 组织', info.isp],
              ['时区', info.timezone]
            ]));
          } else if (type === 'ip-batch') {
            const list = form.targets.value.split(/\r?\n/).map(s => s.trim()).filter(Boolean).slice(0, 20);
            const settled = await Promise.allSettled(list.map(ip => queryIp(ip)));
            const headers = ['IP', '地理位置', 'ASN', '运营商 / 组织', '时区'];
            const rows = list.map((ip, i) => settled[i].status === 'fulfilled'
              ? [settled[i].value.ip, settled[i].value.location, settled[i].value.asn, settled[i].value.isp, settled[i].value.timezone]
              : [ip, '查询失败: ' + settled[i].reason.message, '—', '—', '—']);
            csvStore.set(type, { headers, rows });
            if (csvBtn) csvBtn.hidden = false;
            out.replaceChildren(renderTable(headers, rows));
          } else if (type === 'dns') {
            const host = cleanHost(form.target.value);
            const rrType = form.type.value;
            const d = await fetchJson('https://cloudflare-dns.com/dns-query?name=' + encodeURIComponent(host) + '&type=' + encodeURIComponent(rrType), {
              headers: { Accept: 'application/dns-json' }
            });
            const answers = d.Answer || [];
            if (!answers.length) {
              out.replaceChildren(el('p', '未返回 ' + rrType + ' 记录（RCODE ' + d.Status + '）。', 'radar-message'));
            } else {
              out.replaceChildren(renderTable(['名称', '类型', 'TTL', '记录值'], answers.map(a => [a.name, rrType, a.TTL + 's', a.data])));
            }
          } else if (type === 'http') {
            const u = new URL(cleanUrl(form.target.value));
            const countries = form.location.value.split('+');
            const m = await runGlobalping('http', u.hostname, countries, {
              protocol: u.protocol === 'http:' ? 'HTTP' : 'HTTPS',
              port: u.port ? Number(u.port) : (u.protocol === 'http:' ? 80 : 443),
              request: buildGpRequest(u, 'HEAD')
            });
            const rows = (m.results || []).map(r => {
              const p = r.probe || {};
              const res = r.result || {};
              const t = res.timings || {};
              return [
                [p.country, p.city].filter(Boolean).join(' · ') + (p.network ? ' (' + p.network + ')' : ''),
                res.statusCode != null ? 'HTTP ' + res.statusCode : (res.status || 'failed'),
                t.total != null ? t.total + ' ms' : '—',
                t.firstByte != null ? t.firstByte + ' ms' : '—',
                res.resolvedAddress || '—'
              ];
            });
            const firstHeaders = m.results?.[0]?.result?.rawHeaders;
            out.replaceChildren(renderTable(['探测节点', '状态码', '总耗时', 'TTFB', '解析 IP'], rows));
            if (firstHeaders) {
              const pre = el('pre', null, 'wb-code');
              pre.append(el('code', firstHeaders));
              out.append(el('h3', '响应头（首个节点）'), pre);
            }
          } else if (type === 'http-batch') {
            const urls = form.targets.value.split(/\r?\n/).map(cleanUrl).filter(Boolean).slice(0, 10);
            const settled = await Promise.allSettled(urls.map(async raw => {
              const u = new URL(raw);
              const m = await runGlobalping('http', u.hostname, ['SG'], {
                protocol: u.protocol === 'http:' ? 'HTTP' : 'HTTPS',
                request: { path: u.pathname || '/', method: 'HEAD' }
              });
              const r = m.results?.[0]?.result || {};
              return { url: raw, status: r.statusCode != null ? 'HTTP ' + r.statusCode : (r.status || 'error'), ms: r.timings?.total != null ? r.timings.total + ' ms' : '—', ip: r.resolvedAddress || '—' };
            }));
            const headers = ['目标 URL', '状态码', '总耗时', '解析 IP'];
            const rows = urls.map((u, i) => settled[i].status === 'fulfilled'
              ? [settled[i].value.url, settled[i].value.status, settled[i].value.ms, settled[i].value.ip]
              : [u, '探测失败', '—', settled[i].reason.message]);
            csvStore.set(type, { headers, rows });
            if (csvBtn) csvBtn.hidden = false;
            out.replaceChildren(renderTable(headers, rows));
          } else if (type === 'ping') {
            const host = cleanHost(form.target.value);
            const countries = form.location.value.split('+');
            const m = await runGlobalping('ping', host, countries, { packets: 3 });
            const rows = (m.results || []).map(r => {
              const p = r.probe || {};
              const s = r.result?.stats || {};
              return [
                [p.country, p.city].filter(Boolean).join(' · '),
                r.result?.resolvedAddress || '—',
                s.min != null ? s.min + ' ms' : '—',
                s.avg != null ? s.avg + ' ms' : '—',
                s.max != null ? s.max + ' ms' : '—',
                s.loss != null ? s.loss + '%' : '—'
              ];
            });
            out.replaceChildren(renderTable(['探针地区', '解析 IP', '最小', '平均', '最大', '丢包率'], rows));
          } else if (type === 'traceroute') {
            const host = cleanHost(form.target.value);
            const m = await runGlobalping('traceroute', host, [form.location.value], { protocol: 'ICMP' });
            const r = m.results?.[0]?.result;
            const raw = r?.rawOutput || '未获取到路由输出';
            const pre = el('pre', null, 'wb-code');
            pre.append(el('code', raw));
            out.replaceChildren(pre);
          } else if (type === 'speedtest') {
            const u = new URL(cleanUrl(form.target.value));
            const m = await runGlobalping('http', u.hostname, ['SG', 'JP', 'US', 'DE'], {
              protocol: u.protocol === 'http:' ? 'HTTP' : 'HTTPS',
              request: { path: u.pathname || '/', method: 'GET' }
            });
            const rows = (m.results || []).map(r => {
              const p = r.probe || {};
              const t = r.result?.timings || {};
              return [
                [p.country, p.city].filter(Boolean).join(' · '),
                r.result?.statusCode != null ? 'HTTP ' + r.result.statusCode : '—',
                t.dns != null ? t.dns + ' ms' : '—',
                t.tcp != null ? t.tcp + ' ms' : '—',
                t.tls != null ? t.tls + ' ms' : '—',
                t.firstByte != null ? t.firstByte + ' ms' : '—',
                t.total != null ? t.total + ' ms' : '—'
              ];
            });
            out.replaceChildren(renderTable(['探测节点', '状态', 'DNS', 'TCP', 'TLS', 'TTFB', '总耗时'], rows));
          } else if (type === 'cdn') {
            const host = cleanHost(form.target.value);
            const [cnameRes, aRes, gp] = await Promise.all([
              queryDoh(host, 'CNAME').catch(() => ({})),
              queryDoh(host, 'A').catch(() => ({})),
              runGlobalping('http', host, ['US', 'DE', 'SG', 'JP'], {
                protocol: 'HTTPS',
                request: { path: '/', method: 'HEAD' }
              }).catch(() => ({ results: [] }))
            ]);
            const cnames = (cnameRes.Answer || []).filter(a => a.type === 5).map(a => a.data.replace(/\.$/, ''));
            const aIps = (aRes.Answer || []).filter(a => a.type === 1).map(a => a.data);
            const probeRows = (gp.results || []).map(r => {
              const p = r.probe || {};
              const res = r.result || {};
              return {
                region: [p.country, p.city].filter(Boolean).join(' · '),
                ip: res.resolvedAddress || '—',
                status: res.statusCode != null ? 'HTTP ' + res.statusCode : '—',
                headers: res.headers || {}
              };
            });
            const mergedHeaders = Object.assign({}, ...probeRows.map(r => r.headers));
            const lowerHeaders = Object.fromEntries(Object.entries(mergedHeaders).map(([k, v]) => [k.toLowerCase(), Array.isArray(v) ? v.join(', ') : String(v)]));
            const matched = [];
            for (const sig of cdnSignatures) {
              const hitCname = cnames.some(c => sig.cname.test(c));
              const hitHeader = sig.header(lowerHeaders);
              if (hitCname || hitHeader) {
                matched.push(sig.vendor + '（' + [hitCname ? 'CNAME' : '', hitHeader ? '响应头指纹' : ''].filter(Boolean).join(' + ') + '）');
              }
            }
            const uniqueIps = [...new Set([...aIps, ...probeRows.map(r => r.ip).filter(ip => ip && ip !== '—')])];
            const multiIpHint = uniqueIps.length > 1 ? '多地解析出 ' + uniqueIps.length + ' 个不同节点 IP（疑似 Anycast / GeoDNS 分发）' : '多地解析 IP 一致（可能是单源站或单一 Anycast 入口）';
            const evidenceHeaders = ['server', 'via', 'x-cache', 'x-served-by', 'cf-ray', 'x-fastly-request-id', 'x-amz-cf-id', 'x-edgeone-request-id', 'x-vercel-id', 'x-nf-request-id', 'x-github-request-id', 'x-swift-savetime', 'x-cdn']
              .filter(k => lowerHeaders[k]).map(k => k + ': ' + lowerHeaders[k]).join('\n');
            out.replaceChildren(renderKv([
              ['检测目标', host],
              ['识别结果', matched.length ? matched.join('；') : '未匹配已知主流 CDN 指纹（可能为源站直连或隐藏响应头）'],
              ['CNAME 链', cnames.length ? cnames.join(' → ') : '无 CNAME（根域名 A/ALIAS 解析）'],
              ['多地解析判断', multiIpHint],
              ['发现节点 IP', uniqueIps.length ? uniqueIps.join(', ') : '—']
            ]));
            if (probeRows.length) {
              out.append(el('h3', '全球多地解析与响应节点'), renderTable(['探测节点', '解析 IP', '状态码', 'Server / Via / X-Cache'], probeRows.map(r => {
                const lh = Object.fromEntries(Object.entries(r.headers).map(([k, v]) => [k.toLowerCase(), Array.isArray(v) ? v.join(', ') : String(v)]));
                return [r.region, r.ip, r.status, [lh.server, lh.via, lh['x-cache'], lh['cf-ray']].filter(Boolean).join(' | ') || '—'];
              })));
            }
            if (evidenceHeaders) {
              const pre = el('pre', null, 'wb-code');
              pre.append(el('code', evidenceHeaders));
              out.append(el('h3', '关键 CDN 特征响应头'), pre);
            }
          } else if (type === 'ssl') {
            const host = cleanHost(form.target.value);
            const [gp, ct] = await Promise.all([
              runGlobalping('http', host, ['SG'], {
                protocol: 'HTTPS',
                request: { path: '/', method: 'HEAD' }
              }),
              fetchJson('https://api.certspotter.com/v1/issuances?domain=' + encodeURIComponent(host) + '&include_subdomains=false&expand=dns_names&expand=issuer').catch(() => [])
            ]);
            const tls = gp.results?.[0]?.result?.tls;
            if (!tls) throw Error('目标未返回有效 TLS 握手信息（可能未启用 HTTPS）');
            const now = Date.now();
            const expMs = Date.parse(tls.expiresAt || '');
            const daysLeft = Number.isFinite(expMs) ? Math.floor((expMs - now) / 86400000) : null;
            const statusText = tls.authorized
              ? (daysLeft != null && daysLeft < 0 ? '已过期 (' + Math.abs(daysLeft) + ' 天前)' : '有效 · 剩余 ' + (daysLeft ?? '—') + ' 天')
              : '证书校验未通过（' + (tls.error || '不受信任') + '）';
            out.replaceChildren(renderKv([
              ['检测域名', host],
              ['证书状态', statusText],
              ['TLS 协议与套件', [tls.protocol, tls.cipherName].filter(Boolean).join(' · ')],
              ['主体 (Subject CN)', tls.subject?.CN || '—'],
              ['SAN 备用域名', tls.subject?.alt || '—'],
              ['签发机构 (Issuer)', [tls.issuer?.O, tls.issuer?.CN, tls.issuer?.C].filter(Boolean).join(' / ') || '—'],
              ['密钥算法', [tls.keyType, tls.keyBits ? tls.keyBits + ' bit' : ''].filter(Boolean).join(' ') || '—'],
              ['生效日期', (tls.createdAt || '').slice(0, 19).replace('T', ' ') || '—'],
              ['到期日期', (tls.expiresAt || '').slice(0, 19).replace('T', ' ') || '—'],
              ['序列号', tls.serialNumber || '—'],
              ['SHA-256 指纹', tls.fingerprint256 || '—']
            ]));
            if (Array.isArray(ct) && ct.length) {
              const ctRows = ct.slice().sort((a, b) => String(b.not_before || '').localeCompare(String(a.not_before || ''))).slice(0, 12).map(item => [
                (item.not_before || '').slice(0, 10),
                (item.not_after || '').slice(0, 10),
                item.issuer?.friendly_name || item.issuer?.name || '—',
                (item.dns_names || []).slice(0, 5).join(', ')
              ]);
              out.append(el('h3', '证书透明度（CT）近期签发记录'), renderTable(['生效时间', '到期时间', '签发机构', '覆盖域名'], ctRows));
            }
          } else if (type === 'subdomain') {
            const host = cleanHost(form.target.value).toLowerCase().replace(/^www\./, '');
            const [ctRes, htRes] = await Promise.allSettled([
              fetchJson('https://api.certspotter.com/v1/issuances?domain=' + encodeURIComponent(host) + '&include_subdomains=true&expand=dns_names'),
              fetch('https://api.hackertarget.com/hostsearch/?q=' + encodeURIComponent(host), { signal: AbortSignal.timeout(15000) }).then(r => r.text())
            ]);
            const map = new Map();
            const addSub = (name, source, ip = '') => {
              const clean = String(name || '').trim().toLowerCase().replace(/^\*\./, '');
              if (!clean || (!clean.endsWith('.' + host) && clean !== host) || /\s/.test(clean)) return;
              const prev = map.get(clean) || { name: clean, ips: new Set(), sources: new Set() };
              if (ip) prev.ips.add(ip);
              prev.sources.add(source);
              map.set(clean, prev);
            };
            if (ctRes.status === 'fulfilled' && Array.isArray(ctRes.value)) {
              for (const item of ctRes.value) {
                for (const d of (item.dns_names || [])) addSub(d, 'CertSpotter CT');
              }
            }
            if (htRes.status === 'fulfilled' && htRes.value && !/API count exceeded|error check/i.test(htRes.value)) {
              for (const line of htRes.value.trim().split(/\r?\n/)) {
                const [sub, ip] = line.split(',');
                if (sub) addSub(sub, 'HackerTarget', (ip || '').trim());
              }
            }
            const list = [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
            if (!list.length) {
              out.replaceChildren(el('p', '暂未检索到公开子域名记录（可能触发公共接口频率限制或暂无 CT 公开记录）。', 'radar-message'));
            } else {
              const headers = ['子域名', '已知解析 IP', '数据来源'];
              const rows = list.map(item => [item.name, [...item.ips].join(', ') || '—', [...item.sources].join(' + ')]);
              csvStore.set(type, { headers, rows });
              if (csvBtn) csvBtn.hidden = false;
              out.replaceChildren(
                el('p', '共发现 ' + list.length + ' 个唯一域名记录（来源去重合并）。', 'radar-note'),
                renderTable(headers, rows)
              );
            }
          } else if (type === 'bgp') {
            const raw = form.target.value.trim();
            if (!raw) throw Error('请输入 ASN（如 AS13335 / 4134）、IP 或网段');
            const isAsn = /^(?:AS)?\d+$/i.test(raw);
            if (isAsn) {
              const num = raw.replace(/^AS/i, '');
              const asn = 'AS' + num;
              const [ov, wh, cymru] = await Promise.all([
                fetchJson('https://stat.ripe.net/data/as-overview/data.json?resource=' + encodeURIComponent(asn), { signal: AbortSignal.timeout(7000) }).catch(() => null),
                fetchJson('https://stat.ripe.net/data/whois/data.json?resource=' + encodeURIComponent(asn), { signal: AbortSignal.timeout(7000) }).catch(() => null),
                queryCymruAsn(num).catch(() => null)
              ]);
              if (!ov && !cymru) throw Error('RIPEstat 与 Team Cymru BGP 数据源均暂不可用，请稍后重试');
              const d = ov?.data || {};
              const rec = Object.fromEntries((wh?.data?.records?.[0] || []).map(r => [r.key, r.value]));
              const sources = [ov ? 'RIPEstat' : '', cymru ? 'Team Cymru DoH' : ''].filter(Boolean).join(' + ');
              out.replaceChildren(renderKv([
                ['查询 ASN', asn],
                ['持有组织 (Holder)', d.holder || cymru?.holder || rec['as-name'] || '—'],
                ['全局路由公告', ov ? (d.announced ? '已公告 (Announced)' : '未公告') : (cymru?.holder ? '已登记分配' : '—')],
                ['注册管理区 (RIR)', d.block?.name || d.block?.resource || cymru?.rir || '—'],
                ['分配日期', cymru?.allocated || '—'],
                ['组织描述', rec.descr || rec['org-name'] || cymru?.holder || '—'],
                ['国家 / 地区', rec.country || cymru?.country || '—'],
                ['数据源', sources]
              ]));
            } else {
              let queryTarget = raw;
              let resolvedNote = '';
              const basePart = raw.split('/')[0];
              const isIpLike = /^\d{1,3}(\.\d{1,3}){3}$/.test(basePart) || basePart.includes(':');
              if (!isIpLike) {
                const host = cleanHost(raw);
                const dnsA = await queryDoh(host, 'A').catch(() => null);
                const firstIp = (dnsA?.Answer || []).find(a => a.type === 1)?.data;
                if (!firstIp) throw Error('无法解析目标域名或 IP 格式无效：' + raw);
                queryTarget = firstIp;
                resolvedNote = host + ' → ' + firstIp;
              }
              const baseIp = queryTarget.split('/')[0];
              const [ni, po, wh, cymru, geo] = await Promise.all([
                fetchJson('https://stat.ripe.net/data/network-info/data.json?resource=' + encodeURIComponent(queryTarget), { signal: AbortSignal.timeout(7000) }).catch(() => null),
                fetchJson('https://stat.ripe.net/data/prefix-overview/data.json?resource=' + encodeURIComponent(queryTarget), { signal: AbortSignal.timeout(7000) }).catch(() => null),
                fetchJson('https://stat.ripe.net/data/whois/data.json?resource=' + encodeURIComponent(queryTarget), { signal: AbortSignal.timeout(7000) }).catch(() => null),
                queryCymruIp(baseIp).catch(() => null),
                queryIp(baseIp).catch(() => null)
              ]);
              if (!po && !ni && !cymru && !geo) throw Error('RIPEstat、Team Cymru BGP 与 GeoIP 数据源均不可达，请检查网络连接');
              const pd = po?.data || {};
              const ripeAsns = (pd.asns || []).map(a => 'AS' + a.asn + (a.holder ? ' (' + a.holder + ')' : ''));
              const cymruAsns = cymru?.asns?.length ? cymru.asns.map((a, i) => i === 0 && cymru.holder ? a + ' (' + cymru.holder + ')' : a) : [];
              const originAsnText = ripeAsns.length
                ? ripeAsns.join('；')
                : (ni?.data?.asns?.length ? ni.data.asns.map(a => 'AS' + a).join(', ') : (cymruAsns.length ? cymruAsns.join('；') : (geo?.asn || '—')));
              const prefixText = pd.resource || ni?.data?.prefix || cymru?.prefix || '—';
              const announcedText = po
                ? (pd.announced ? '全局路由表已公告' : '未公告')
                : (cymru?.prefix ? '全局路由表已公告 (BGP Origin)' : '—');
              const rec = Object.fromEntries((wh?.data?.records?.[0] || []).map(r => [r.key, r.value]));
              const sources = [po || ni ? 'RIPEstat' : '', cymru ? 'Team Cymru DoH' : '', geo ? 'ipwho.is' : ''].filter(Boolean).join(' + ');
              const rows = [
                ['查询目标', resolvedNote || raw],
                ['BGP 路由前缀', prefixText],
                ['宣告状态', announcedText],
                ['起源 ASN', originAsnText],
                ['注册管理区 / 分配日', [cymru?.rir, cymru?.allocated].filter(Boolean).join(' · ') || '—'],
                ['网段 / 运营商', rec.netname || rec.NetName || geo?.isp || '—'],
                ['地址段 (inetnum)', rec.inetnum || rec.NetRange || cymru?.prefix || '—'],
                ['国家 / 归属地', geo?.location || rec.country || rec.Country || cymru?.country || '—'],
                ['组织描述', rec.descr || rec.OrgName || cymru?.holder || '—'],
                ['数据源', sources]
              ];
              out.replaceChildren(renderKv(rows));
            }
          } else if (type === 'mailsec') {
            const host = cleanHost(form.target.value).toLowerCase();
            const [mx, txt, dmarc, caa, ns] = await Promise.all([
              queryDoh(host, 'MX').catch(() => ({})),
              queryDoh(host, 'TXT').catch(() => ({})),
              queryDoh('_dmarc.' + host, 'TXT').catch(() => ({})),
              queryDoh(host, 'CAA').catch(() => ({})),
              queryDoh(host, 'NS').catch(() => ({}))
            ]);
            const mxList = (mx.Answer || []).map(a => a.data);
            const spfRec = (txt.Answer || []).map(a => a.data.replace(/^"|"$/g, '').replace(/"\s*"/g, '')).find(s => /^v=spf1\b/i.test(s)) || '';
            const dmarcRec = (dmarc.Answer || []).map(a => a.data.replace(/^"|"$/g, '').replace(/"\s*"/g, '')).find(s => /^v=DMARC1\b/i.test(s)) || '';
            const caaList = (caa.Answer || []).map(a => a.data);
            const nsList = (ns.Answer || []).map(a => a.data.replace(/\.$/, ''));
            let score = 0;
            const tips = [];
            if (mxList.length) score += 20; else tips.push('未配置 MX 记录（若不收发邮件可忽略）');
            if (/-all\b/.test(spfRec)) score += 30;
            else if (/~all\b/.test(spfRec)) { score += 22; tips.push('SPF 使用软拒绝 ~all，严格场景建议升级为 -all'); }
            else if (spfRec) { score += 10; tips.push('SPF 策略偏宽松，建议核对末位 all 策略'); }
            else tips.push('缺失 SPF 记录，发信易被判垃圾邮件或被伪造');
            if (/p=reject/i.test(dmarcRec)) score += 35;
            else if (/p=quarantine/i.test(dmarcRec)) { score += 26; tips.push('DMARC 为隔离策略 p=quarantine，成熟后可升级为 p=reject'); }
            else if (dmarcRec) { score += 14; tips.push('DMARC 当前仅监控 p=none，尚未拦截伪造发信'); }
            else tips.push('缺失 _dmarc 记录，建议添加 DMARC 防域名钓鱼');
            if (caaList.length) score += 15; else tips.push('未配置 CAA 记录，建议限制允许签发证书的 CA');
            const grade = score >= 90 ? 'A+ (优秀)' : score >= 75 ? 'A (良好)' : score >= 55 ? 'B (中等)' : score >= 35 ? 'C (待加固)' : 'D (风险较高)';
            out.replaceChildren(renderKv([
              ['检测域名', host],
              ['安全评级', grade + ' · ' + score + ' / 100'],
              ['MX 邮件服务器', mxList.length ? mxList.join(' | ') : '未配置'],
              ['SPF 记录', spfRec || '未配置'],
              ['DMARC 记录', dmarcRec || '未配置'],
              ['CAA 证书授权', caaList.length ? caaList.join(' | ') : '未配置'],
              ['NS 权威服务器', nsList.length ? nsList.join(', ') : '—'],
              ['加固建议', tips.length ? tips.join('；') : '各项邮件与域名安全记录均已规范配置！']
            ]));
          } else if (type === 'rdns') {
            const ip = form.target.value.trim();
            const ptrName = reverseIpPtr(ip);
            if (!ptrName) throw Error('请输入合法的 IPv4 或 IPv6 地址');
            const [ptrRes, niRes, cymruRes, geoRes] = await Promise.allSettled([
              queryDoh(ptrName, 'PTR'),
              fetchJson('https://stat.ripe.net/data/network-info/data.json?resource=' + encodeURIComponent(ip), { signal: AbortSignal.timeout(7000) }),
              queryCymruIp(ip),
              queryIp(ip)
            ]);
            const ptrs = ptrRes.status === 'fulfilled' ? (ptrRes.value.Answer || []).map(a => a.data.replace(/\.$/, '')) : [];
            const ni = niRes.status === 'fulfilled' ? niRes.value.data : null;
            const cymru = cymruRes.status === 'fulfilled' ? cymruRes.value : null;
            const geo = geoRes.status === 'fulfilled' ? geoRes.value : null;
            out.replaceChildren(renderKv([
              ['目标 IP', ip],
              ['反向查询域名', ptrName],
              ['PTR 主机名', ptrs.length ? ptrs.join(', ') : '无 PTR 反向解析记录'],
              ['BGP 路由前缀', ni?.prefix || cymru?.prefix || '—'],
              ['所属 ASN', ni?.asns?.length ? ni.asns.map(a => 'AS' + a).join(', ') : (cymru?.asns?.length ? cymru.asns.join(', ') : (geo?.asn || '—'))],
              ['运营商 / 位置', geo ? [geo.isp, geo.location].filter(Boolean).join(' · ') : (cymru?.holder || '—')]
            ]));
          } else if (type === 'mac') {
            const clean = form.target.value.replace(/[^0-9a-fA-F]/g, '').toUpperCase();
            if (clean.length !== 12) throw Error('请输入合法的 48 位（12 个十六进制字符）MAC 地址');
            const octets = clean.match(/.{2}/g);
            const firstByte = parseInt(octets[0], 16);
            const isMulticast = Boolean(firstByte & 1);
            const isLocal = Boolean(firstByte & 2);
            const oui = clean.slice(0, 6);
            const vendor = ouiVendors[oui] || (isLocal ? '本地管理 / 随机隐私 MAC (LAA)' : '未命中内置主流网工 OUI 库（可查 IEEE OUI 官方表）');
            const euiFirst = (firstByte ^ 2).toString(16).padStart(2, '0').toLowerCase();
            const eui64 = ('fe80::' + euiFirst + octets[1].toLowerCase() + ':' + octets[2].toLowerCase() + 'ff:fe' + octets[3].toLowerCase() + ':' + octets[4].toLowerCase() + octets[5].toLowerCase()).replace(/:0+([0-9a-f])/g, ':$1');
            out.replaceChildren(renderKv([
              ['厂商识别 (OUI ' + octets.slice(0, 3).join(':') + ')', vendor],
              ['地址类型', (isMulticast ? '组播 / 广播 (Multicast)' : '单播 (Unicast)') + ' · ' + (isLocal ? '本地管理 / 随机 MAC (LAA)' : '全球唯一出厂烧录 (UAA)')],
              ['标准冒号格式 (Linux/macOS)', octets.join(':')],
              ['中横线格式 (Windows)', octets.join('-')],
              ['思科格式 (Cisco)', clean.toLowerCase().match(/.{4}/g).join('.')],
              ['华为 / H3C 格式', clean.toLowerCase().match(/.{4}/g).join('-')],
              ['纯十六进制', clean],
              ['IPv6 EUI-64 链路本地地址', eui64]
            ]));
          } else if (type === 'source') {
            const targetUrl = cleanUrl(form.target.value);
            const mode = form.mode?.value || 'html';
            if (mode === 'markdown') {
              const res = await fetch('https://r.jina.ai/' + targetUrl, { signal: AbortSignal.timeout(20000) });
              if (!res.ok) throw Error('Jina Reader 返回 HTTP ' + res.status);
              const md = await res.text();
              copyStore.set('source', md);
              dlStore.set('source', { filename: cleanHost(targetUrl) + '.md', content: md, mime: 'text/markdown;charset=utf-8' });
              if (copyBtn) copyBtn.hidden = false;
              if (dlBtn) dlBtn.hidden = false;
              const pre = el('pre', null, 'wb-code wb-code-tall');
              pre.append(el('code', md.slice(0, 80000) + (md.length > 80000 ? '\n\n/* 内容超过 80KB，已截断预览，点击“复制内容”或“下载文件”获取完整内容 */' : '')));
              out.replaceChildren(el('p', '已提取完整页面正文（Markdown），共 ' + md.length.toLocaleString('zh-CN') + ' 字符。', 'radar-note'), pre);
            } else {
              let currentUrl = new URL(targetUrl);
              let finalRes = null;
              const hops = [];
              for (let hop = 0; hop < 3; hop++) {
                const m = await runGlobalping('http', currentUrl.hostname, ['SG'], {
                  protocol: currentUrl.protocol === 'http:' ? 'HTTP' : 'HTTPS',
                  port: currentUrl.port ? Number(currentUrl.port) : (currentUrl.protocol === 'http:' ? 80 : 443),
                  request: buildGpRequest(currentUrl, 'GET')
                });
                finalRes = m.results?.[0]?.result;
                if (!finalRes) throw Error('探针未返回响应');
                hops.push(currentUrl.href + ' (HTTP ' + (finalRes.statusCode ?? finalRes.status) + ')');
                const loc = finalRes.headers?.location;
                if (finalRes.statusCode >= 300 && finalRes.statusCode < 400 && loc) {
                  currentUrl = new URL(Array.isArray(loc) ? loc[0] : loc, currentUrl);
                  continue;
                }
                break;
              }
              const body = finalRes.rawBody || finalRes.rawOutput || '';
              if (!body) throw Error('目标未返回文本源码（HTTP ' + (finalRes.statusCode ?? '未知') + '）');
              const title = body.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.replace(/\s+/g, ' ').trim() || '—';
              const desc = body.match(/<meta[^>]+name=["']description["'][^>]*content=["']([^"']+)["']/i)?.[1]
                || body.match(/<meta[^>]+content=["']([^"']+)["'][^>]*name=["']description["']/i)?.[1] || '—';
              copyStore.set('source', body);
              dlStore.set('source', { filename: currentUrl.hostname + '.html', content: body, mime: 'text/html;charset=utf-8' });
              if (copyBtn) copyBtn.hidden = false;
              if (dlBtn) dlBtn.hidden = false;
              const pre = el('pre', null, 'wb-code wb-code-tall');
              pre.append(el('code', body));
              out.replaceChildren(
                renderKv([
                  ['最终地址', currentUrl.href],
                  ['HTTP 状态', 'HTTP ' + (finalRes.statusCode ?? '—') + (finalRes.truncated ? '（Globalping 节点单次上限 10KB，查看全页请切“完整正文 Markdown”模式）' : '')],
                  ['重定向链', hops.join(' → ')],
                  ['页面标题', title],
                  ['Meta 描述', desc],
                  ['Content-Type / Server', [finalRes.headers?.['content-type'], finalRes.headers?.server].filter(Boolean).join(' · ') || '—']
                ]),
                pre
              );
            }
          }
        } catch (err) {
          out.replaceChildren(el('p', '执行失败：' + (err?.message || '网络或目标不可达'), 'radar-message'));
        } finally {
          if (submit) submit.disabled = false;
        }
      });
    });
  }

  // ==================== DEV WORKBENCH ====================
  if (section === 'dev') {
    const encIn = document.querySelector('#dev-encode-in');
    const encOut = document.querySelector('#dev-encode-out');
    const encMode = document.querySelector('#dev-encode-mode');
    const encStatus = document.querySelector('#dev-encode-status');
    const bytesToBase64 = bytes => btoa(Array.from(bytes, b => String.fromCharCode(b)).join(''));
    const base64ToBytes = b64 => Uint8Array.from(atob(b64.trim()), c => c.charCodeAt(0));

    function runEncode(encode) {
      try {
        const mode = encMode.value;
        const src = encIn.value;
        let out = '';
        if (mode === 'base64') {
          out = encode
            ? bytesToBase64(new TextEncoder().encode(src))
            : new TextDecoder().decode(base64ToBytes(src));
        } else if (mode === 'url') {
          out = encode ? encodeURIComponent(src) : decodeURIComponent(src);
        } else if (mode === 'unicode') {
          out = encode
            ? [...src].map(ch => ch.codePointAt(0) > 127 ? '\\u' + ch.codePointAt(0).toString(16).padStart(4, '0') : ch).join('')
            : src.replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
        } else if (mode === 'html') {
          if (encode) {
            out = src.replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
          } else {
            const d = document.createElement('textarea');
            d.innerHTML = src;
            out = d.value;
          }
        } else if (mode === 'hex') {
          if (encode) {
            out = Array.from(new TextEncoder().encode(src), b => b.toString(16).padStart(2, '0')).join(' ');
          } else {
            const clean = src.replace(/[^0-9a-fA-F]/g, '');
            const arr = new Uint8Array(clean.length / 2);
            for (let i = 0; i < arr.length; i++) arr[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
            out = new TextDecoder().decode(arr);
          }
        }
        encOut.value = out;
        encStatus.textContent = (encode ? '编码' : '解码') + '完成 · 共 ' + out.length + ' 字符。';
      } catch (e) {
        encStatus.textContent = '转换失败：' + e.message;
      }
    }
    document.querySelector('#dev-encode-run')?.addEventListener('click', () => runEncode(true));
    document.querySelector('#dev-decode-run')?.addEventListener('click', () => runEncode(false));
    document.querySelector('#dev-encode-swap')?.addEventListener('click', () => {
      const tmp = encIn.value; encIn.value = encOut.value; encOut.value = tmp;
    });
    document.querySelector('#dev-encode-copy')?.addEventListener('click', e => copyText(encOut.value, e.currentTarget));

    // Formatter & Minifier
    const fmtIn = document.querySelector('#dev-fmt-in');
    const fmtOut = document.querySelector('#dev-fmt-out');
    const fmtLang = document.querySelector('#dev-fmt-lang');
    const fmtStatus = document.querySelector('#dev-fmt-status');
    function runFmt(minify) {
      try {
        const lang = fmtLang.value;
        const src = fmtIn.value;
        let out = '';
        if (lang === 'json') {
          out = JSON.stringify(JSON.parse(src), null, minify ? 0 : 2);
        } else if (lang === 'css') {
          out = minify
            ? src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s*([{:;,}])\s*/g, '$1').replace(/\s+/g, ' ').trim()
            : src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s*\{\s*/g, ' {\n  ').replace(/;\s*/g, ';\n  ').replace(/\s*\}\s*/g, '\n}\n').replace(/  \n\}/g, '}').trim();
        } else if (lang === 'html') {
          out = minify
            ? src.replace(/<!--[\s\S]*?-->/g, '').replace(/>\s+</g, '><').replace(/\s+/g, ' ').trim()
            : src.replace(/>\s*</g, '>\n<').trim();
        } else {
          out = minify
            ? src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s+/g, ' ').trim()
            : src.replace(/;\s*/g, ';\n').replace(/\{\s*/g, ' {\n  ').replace(/\s*\}/g, '\n}\n').trim();
        }
        fmtOut.value = out;
        fmtStatus.textContent = (minify ? '压缩' : '格式化') + '成功 · ' + src.length + ' → ' + out.length + ' 字符。';
      } catch (e) {
        fmtStatus.textContent = '解析错误：' + e.message;
      }
    }
    document.querySelector('#dev-fmt-pretty')?.addEventListener('click', () => runFmt(false));
    document.querySelector('#dev-fmt-minify')?.addEventListener('click', () => runFmt(true));
    document.querySelector('#dev-fmt-copy')?.addEventListener('click', e => copyText(fmtOut.value, e.currentTarget));

    // Timestamp
    const tsNow = document.querySelector('#dev-ts-now');
    const tsBj = document.querySelector('#dev-ts-bj');
    const tsPause = document.querySelector('#dev-ts-pause');
    const tsInput = document.querySelector('#dev-ts-input');
    const dateInput = document.querySelector('#dev-date-input');
    const tsDateOut = document.querySelector('#dev-ts-date-out');
    const dateTsOut = document.querySelector('#dev-date-ts-out');
    const bjFmt = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
    let paused = false;
    function tick() {
      if (paused || !tsNow) return;
      const now = new Date();
      tsNow.textContent = String(Math.floor(now.getTime() / 1000));
      tsBj.textContent = bjFmt.format(now);
    }
    if (tsInput && !tsInput.value) tsInput.value = String(Math.floor(Date.now() / 1000));
    if (dateInput && !dateInput.value) dateInput.value = bjFmt.format(new Date());
    tick();
    setInterval(tick, 1000);
    tsPause?.addEventListener('click', () => {
      paused = !paused;
      tsPause.textContent = paused ? '继续' : '暂停';
    });
    document.querySelector('#dev-ts-copy-now')?.addEventListener('click', e => copyText(tsNow.textContent, e.currentTarget));
    document.querySelector('#dev-ts-to-date')?.addEventListener('click', () => {
      const raw = Number(tsInput.value.trim());
      if (!Number.isFinite(raw)) { tsDateOut.textContent = '请输入合法数字时间戳'; return; }
      const ms = Math.abs(raw) < 1e11 ? raw * 1000 : raw;
      const d = new Date(ms);
      tsDateOut.replaceChildren(renderKv([
        ['北京时间 (UTC+8)', bjFmt.format(d)],
        ['UTC / ISO 8601', d.toISOString()],
        ['本地时间', d.toLocaleString('zh-CN')]
      ]));
    });
    document.querySelector('#dev-date-to-ts')?.addEventListener('click', () => {
      const raw = dateInput.value.trim();
      const parsed = Date.parse(raw.includes('T') || /Z|[+-]\d\d/.test(raw) ? raw : raw.replace(' ', 'T') + '+08:00');
      if (!Number.isFinite(parsed)) { dateTsOut.textContent = '无法解析该日期格式'; return; }
      dateTsOut.replaceChildren(renderKv([
        ['秒级时间戳 (10 位)', Math.floor(parsed / 1000)],
        ['毫秒时间戳 (13 位)', parsed],
        ['ISO 8601', new Date(parsed).toISOString()]
      ]));
    });

    // Crypto
    const cAlg = document.querySelector('#dev-crypto-alg');
    const cKey = document.querySelector('#dev-crypto-key');
    const cIn = document.querySelector('#dev-crypto-in');
    const cOut = document.querySelector('#dev-crypto-out');
    const cStatus = document.querySelector('#dev-crypto-status');
    const toHex = buf => Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, '0')).join('');
    async function deriveAesKey(pass, salt) {
      const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pass), 'PBKDF2', false, ['deriveKey']);
      return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: 100000, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    }
    document.querySelector('#dev-crypto-enc')?.addEventListener('click', async () => {
      try {
        const alg = cAlg.value;
        const data = new TextEncoder().encode(cIn.value);
        if (alg === 'sha-256' || alg === 'sha-512') {
          const hash = await crypto.subtle.digest(alg.toUpperCase(), data);
          cOut.value = toHex(hash);
          cStatus.textContent = alg.toUpperCase() + ' 计算完成。';
        } else if (alg === 'hmac-sha256') {
          if (!cKey.value) throw Error('请输入 HMAC 密钥');
          const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(cKey.value), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
          const sig = await crypto.subtle.sign('HMAC', key, data);
          cOut.value = toHex(sig);
          cStatus.textContent = 'HMAC-SHA256 签名完成。';
        } else {
          if (!cKey.value) throw Error('请输入加密密钥');
          const salt = crypto.getRandomValues(new Uint8Array(16));
          const iv = crypto.getRandomValues(new Uint8Array(12));
          const key = await deriveAesKey(cKey.value, salt);
          const enc = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, data));
          const packed = new Uint8Array(salt.length + iv.length + enc.length);
          packed.set(salt, 0); packed.set(iv, 16); packed.set(enc, 28);
          cOut.value = bytesToBase64(packed);
          cStatus.textContent = 'AES-256-GCM 加密完成（含随机 Salt + IV）。';
        }
      } catch (e) { cStatus.textContent = '失败：' + e.message; }
    });
    document.querySelector('#dev-crypto-dec')?.addEventListener('click', async () => {
      try {
        if (cAlg.value !== 'aes-gcm') throw Error('仅 AES-256-GCM 支持解密');
        if (!cKey.value) throw Error('请输入解密密钥');
        const packed = base64ToBytes(cIn.value);
        const salt = packed.slice(0, 16), iv = packed.slice(16, 28), cipher = packed.slice(28);
        const key = await deriveAesKey(cKey.value, salt);
        const dec = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, cipher);
        cOut.value = new TextDecoder().decode(dec);
        cStatus.textContent = 'AES-256-GCM 解密成功。';
      } catch (e) { cStatus.textContent = '解密失败：请核对密钥或密文格式。'; }
    });
    document.querySelector('#dev-crypto-copy')?.addEventListener('click', e => copyText(cOut.value, e.currentTarget));

    // Password Generator
    const pwdLen = document.querySelector('#dev-pwd-len');
    const pwdLenVal = document.querySelector('#dev-pwd-len-val');
    const pwdCount = document.querySelector('#dev-pwd-count');
    const pwdList = document.querySelector('#dev-pwd-list');
    const pwdStrength = document.querySelector('#dev-pwd-strength');
    let latestPasswords = [];
    function generatePasswords() {
      if (!pwdList) return;
      const len = Math.max(8, Math.min(64, Number(pwdLen?.value || 16)));
      const cnt = Math.max(1, Math.min(20, Number(pwdCount?.value || 5)));
      if (pwdLenVal) pwdLenVal.textContent = String(len);
      const excludeAmbig = document.querySelector('#dev-pwd-ambig')?.checked;
      const strip = s => excludeAmbig ? s.replace(/[0O1lI]/g, '') : s;
      const sets = [];
      if (document.querySelector('#dev-pwd-upper')?.checked) sets.push(strip('ABCDEFGHIJKLMNOPQRSTUVWXYZ'));
      if (document.querySelector('#dev-pwd-lower')?.checked) sets.push(strip('abcdefghijklmnopqrstuvwxyz'));
      if (document.querySelector('#dev-pwd-num')?.checked) sets.push(strip('0123456789'));
      if (document.querySelector('#dev-pwd-sym')?.checked) sets.push('!@#$%^&*()-_=+[]{}');
      if (!sets.length) {
        pwdList.replaceChildren(el('p', '请至少勾选一种字符集。', 'radar-message'));
        return;
      }
      const pool = sets.join('');
      const randIndex = max => {
        const buf = new Uint32Array(1);
        const limit = Math.floor(0xffffffff / max) * max;
        let x;
        do { crypto.getRandomValues(buf); x = buf[0]; } while (x >= limit);
        return x % max;
      };
      latestPasswords = [];
      for (let i = 0; i < cnt; i++) {
        const chars = sets.map(s => s[randIndex(s.length)]);
        while (chars.length < len) chars.push(pool[randIndex(pool.length)]);
        for (let j = chars.length - 1; j > 0; j--) {
          const k = randIndex(j + 1);
          [chars[j], chars[k]] = [chars[k], chars[j]];
        }
        latestPasswords.push(chars.join(''));
      }
      const entropy = Math.round(len * Math.log2(pool.length));
      const level = entropy >= 90 ? '极强' : entropy >= 65 ? '强' : entropy >= 45 ? '中等' : '偏弱';
      if (pwdStrength) pwdStrength.textContent = '熵值约 ' + entropy + ' bits · 强度：' + level;
      pwdList.replaceChildren(...latestPasswords.map(pw => {
        const row = el('div', null, 'wb-pwd-row');
        row.append(el('code', pw, 'mono'));
        const btn = el('button', '复制', 'radar-action');
        btn.type = 'button';
        btn.addEventListener('click', () => copyText(pw, btn));
        row.append(btn);
        return row;
      }));
    }
    ['dev-pwd-len', 'dev-pwd-count', 'dev-pwd-upper', 'dev-pwd-lower', 'dev-pwd-num', 'dev-pwd-sym', 'dev-pwd-ambig']
      .forEach(id => document.querySelector('#' + id)?.addEventListener('input', generatePasswords));
    document.querySelector('#dev-pwd-gen')?.addEventListener('click', generatePasswords);
    document.querySelector('#dev-pwd-copy-all')?.addEventListener('click', e => copyText(latestPasswords.join('\n'), e.currentTarget));
    generatePasswords();

    // Sensitive / Prohibited Words Checker
    const sensDict = [
      { cat: '极限绝对词', words: ['国家级', '世界级', '最高级', '最佳', '最大', '第一', '全网第一', '唯一', '首个', '首选', '顶级', '顶尖', '极致', '绝对', '永久', '万能', '100%', '零故障', '零风险', '史无前例', '前无古人', '绝无仅有', '全网最低', '最低价', '最便宜', '王牌', '领袖', '冠军', '销量第一', '终极', '极品'] },
      { cat: '虚假权威背书', words: ['国家免检', '特供', '专供', '机关专供', '领导人推荐', '国家认证', '国家级认证', '免检产品', '权威认证', '官方指定'] },
      { cat: '医疗功效宣称', words: ['根治', '包治百病', '药到病除', '立竿见影', '无效退款', '彻底治愈', '防癌', '抗癌', '神效', '奇效', '祖传秘方', '无副作用', '安全无毒'] },
      { cat: '金融保本承诺', words: ['稳赚不赔', '保本保息', '零风险高收益', '躺赚', '日入过万', '翻倍收益', '内部消息', '稳赚', '高额回报'] },
      { cat: '诱导紧迫营销', words: ['错过再无', '最后一天', '仅限今天', '限时秒杀', '抢疯了', '不买后悔', '转发有礼', '点击就送', '免费领', '买一送一'] }
    ];
    const sensIn = document.querySelector('#dev-sens-in');
    const sensCustom = document.querySelector('#dev-sens-custom');
    const sensSummary = document.querySelector('#dev-sens-summary');
    const sensPreview = document.querySelector('#dev-sens-preview');
    const sensList = document.querySelector('#dev-sens-list');
    function runSensitiveCheck() {
      if (!sensIn || !sensPreview) return;
      const text = sensIn.value || '';
      const customWords = (sensCustom?.value || '').split(/[,，\n]+/).map(s => s.trim()).filter(Boolean);
      const catalog = customWords.length ? [...sensDict, { cat: '自定义词库', words: customWords }] : sensDict;
      const wordToCat = new Map();
      for (const group of catalog) {
        for (const w of group.words) wordToCat.set(w, group.cat);
      }
      const allWords = [...wordToCat.keys()].sort((a, b) => b.length - a.length);
      const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const hits = new Map();
      sensPreview.replaceChildren();
      if (!text.trim()) {
        sensSummary.textContent = '请输入待检测文案。';
        sensList.replaceChildren();
        return;
      }
      const re = new RegExp(allWords.map(escapeRe).join('|'), 'gi');
      let last = 0;
      let totalHits = 0;
      for (const m of text.matchAll(re)) {
        if (m.index > last) sensPreview.append(document.createTextNode(text.slice(last, m.index)));
        const matchedText = m[0];
        const canonical = allWords.find(w => w.toLowerCase() === matchedText.toLowerCase()) || matchedText;
        const cat = wordToCat.get(canonical) || '风险词';
        const mark = el('mark', matchedText, 'wb-sens-mark');
        mark.title = cat;
        sensPreview.append(mark);
        const entry = hits.get(canonical) || { word: canonical, cat, count: 0 };
        entry.count++;
        hits.set(canonical, entry);
        totalHits++;
        last = m.index + matchedText.length;
      }
      if (last < text.length) sensPreview.append(document.createTextNode(text.slice(last)));
      sensSummary.textContent = totalHits
        ? '共检出 ' + totalHits + ' 处风险词（涉及 ' + hits.size + ' 个词条），建议替换为客观描述或补充权威依据。'
        : '未检出内置词库中的常见违禁词。';
      sensList.replaceChildren(...[...hits.values()].map(h => el('span', h.word + ' · ' + h.cat + ' ×' + h.count, 'wb-sens-pill')));
    }
    document.querySelector('#dev-sens-run')?.addEventListener('click', runSensitiveCheck);
    document.querySelector('#dev-sens-clear')?.addEventListener('click', () => {
      sensIn.value = '';
      runSensitiveCheck();
    });
    runSensitiveCheck();

    // JWT Decoder
    const jwtIn = document.querySelector('#dev-jwt-in');
    const jwtHeader = document.querySelector('#dev-jwt-header');
    const jwtPayload = document.querySelector('#dev-jwt-payload');
    const jwtMeta = document.querySelector('#dev-jwt-meta');
    const jwtStatus = document.querySelector('#dev-jwt-status');
    const b64UrlDecode = str => {
      const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - str.length % 4) % 4);
      return new TextDecoder().decode(base64ToBytes(padded));
    };
    function runJwtDecode() {
      if (!jwtIn) return;
      const raw = jwtIn.value.trim();
      if (!raw) {
        jwtHeader.textContent = '—';
        jwtPayload.textContent = '—';
        jwtMeta.replaceChildren();
        jwtStatus.textContent = '请粘贴三段式 JWT 令牌。';
        return;
      }
      try {
        const parts = raw.split('.');
        if (parts.length < 2) throw Error('格式无效，至少应包含 Header.Payload 两段');
        const h = JSON.parse(b64UrlDecode(parts[0]));
        const p = JSON.parse(b64UrlDecode(parts[1]));
        jwtHeader.textContent = JSON.stringify(h, null, 2);
        jwtPayload.textContent = JSON.stringify(p, null, 2);
        const fmtSec = sec => Number.isFinite(sec) ? bjFmt.format(new Date(sec * 1000)) + ' (' + sec + ')' : null;
        const pairs = [];
        if (h.alg) pairs.push(['签名算法 (alg)', h.alg]);
        if (p.iss) pairs.push(['签发者 (iss)', p.iss]);
        if (p.sub) pairs.push(['主体 (sub)', p.sub]);
        if (p.iat) pairs.push(['签发时间 (iat)', fmtSec(p.iat)]);
        if (p.exp) {
          const expired = p.exp * 1000 < Date.now();
          pairs.push(['过期时间 (exp)', fmtSec(p.exp) + (expired ? ' · 已过期' : ' · 有效')]);
        }
        jwtMeta.replaceChildren(pairs.length ? renderKv(pairs) : el('p', 'Payload 中无标准时间声明。', 'radar-note'));
        jwtStatus.textContent = 'JWT 解析成功（仅本地解码，不验证服务端签名密钥）。';
      } catch (e) {
        jwtStatus.textContent = '解析失败：' + e.message;
      }
    }
    document.querySelector('#dev-jwt-run')?.addEventListener('click', runJwtDecode);
    document.querySelector('#dev-jwt-sample')?.addEventListener('click', () => {
      const encUrl = obj => bytesToBase64(new TextEncoder().encode(JSON.stringify(obj))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      const nowSec = Math.floor(Date.now() / 1000);
      jwtIn.value = encUrl({ alg: 'HS256', typ: 'JWT' }) + '.' + encUrl({ sub: 'dosbat-admin', role: 'ops', iat: nowSec, exp: nowSec + 3600 }) + '.demo_signature';
      runJwtDecode();
    });

    // FX Real-Time Exchange Rate (open.er-api.com)
    let fxRates = null;
    let fxUpdated = '';
    const fxAmount = document.querySelector('#dev-fx-amount');
    const fxFrom = document.querySelector('#dev-fx-from');
    const fxTo = document.querySelector('#dev-fx-to');
    const fxResult = document.querySelector('#dev-fx-result');
    const fxTable = document.querySelector('#dev-fx-table');
    async function loadFx() {
      if (!fxResult) return;
      try {
        if (!fxRates) {
          const d = await fetchJson('https://open.er-api.com/v6/latest/USD');
          fxRates = d.rates;
          fxUpdated = (d.time_last_update_utc || '').slice(0, 22);
        }
        const amt = Number(fxAmount.value || 0);
        const f = fxFrom.value, t = fxTo.value;
        const unitRate = fxRates[t] / fxRates[f];
        const converted = amt * unitRate;
        fxResult.textContent = amt.toLocaleString('zh-CN') + ' ' + f + ' = ' + converted.toLocaleString('zh-CN', { maximumFractionDigits: 4 }) + ' ' + t + '（1 ' + f + ' ≈ ' + unitRate.toFixed(4) + ' ' + t + '）';
        const major = ['CNY', 'USD', 'EUR', 'JPY', 'HKD', 'GBP', 'SGD', 'KRW', 'TWD', 'AUD'];
        fxTable.replaceChildren(
          el('p', '汇率基准时间：' + (fxUpdated || '最新') + '（实时参考价）', 'radar-note'),
          renderTable(['目标币种', '1 ' + f + ' 折合', amt + ' ' + f + ' 折合'], major.filter(c => c !== f).map(c => {
            const r = fxRates[c] / fxRates[f];
            return [c, r.toFixed(4), (amt * r).toLocaleString('zh-CN', { maximumFractionDigits: 2 })];
          }))
        );
      } catch (e) {
        fxResult.textContent = '实时汇率暂不可用：' + e.message;
      }
    }
    document.querySelector('#dev-fx-run')?.addEventListener('click', loadFx);
    [fxAmount, fxFrom, fxTo].forEach(n => n?.addEventListener('change', loadFx));
    document.querySelector('#dev-fx-swap')?.addEventListener('click', () => {
      const tmp = fxFrom.value; fxFrom.value = fxTo.value; fxTo.value = tmp; loadFx();
    });
    loadFx();

    // Multi-Language Translation (MyMemory Free API)
    const trFrom = document.querySelector('#dev-tr-from');
    const trTo = document.querySelector('#dev-tr-to');
    const trIn = document.querySelector('#dev-tr-in');
    const trOut = document.querySelector('#dev-tr-out');
    const trStatus = document.querySelector('#dev-tr-status');
    document.querySelector('#dev-tr-swap')?.addEventListener('click', () => {
      const f = trFrom.value, t = trTo.value;
      if ([...trFrom.options].some(o => o.value === t) && [...trTo.options].some(o => o.value === f)) {
        trFrom.value = t; trTo.value = f;
        const txt = trIn.value; trIn.value = trOut.value; trOut.value = txt;
      }
    });
    document.querySelector('#dev-tr-run')?.addEventListener('click', async () => {
      const text = (trIn?.value || '').trim();
      if (!text) return;
      trStatus.textContent = '正在调用 MyMemory 翻译 API…';
      try {
        const chunks = text.match(/[\s\S]{1,450}/g) || [text];
        const outParts = [];
        for (const chunk of chunks.slice(0, 4)) {
          const d = await fetchJson('https://api.mymemory.translated.net/get?q=' + encodeURIComponent(chunk) + '&langpair=' + encodeURIComponent(trFrom.value + '|' + trTo.value));
          outParts.push(d.responseData?.translatedText || '');
        }
        trOut.value = outParts.join('\n');
        trStatus.textContent = '翻译完成（' + trFrom.value + ' → ' + trTo.value + '）。';
      } catch (e) {
        trStatus.textContent = '翻译失败：' + e.message;
      }
    });
    document.querySelector('#dev-tr-copy')?.addEventListener('click', e => copyText(trOut.value, e.currentTarget));

    // Chinese Holidays & Workday Calculator (Timor + Nager.Date Free APIs)
    const holYear = document.querySelector('#dev-hol-year');
    const holStatus = document.querySelector('#dev-hol-status');
    const holList = document.querySelector('#dev-hol-list');
    const holStart = document.querySelector('#dev-hol-start');
    const holEnd = document.querySelector('#dev-hol-end');
    const holCalcOut = document.querySelector('#dev-hol-calc-out');
    const holCache = new Map();
    async function fetchYearHolidays(year) {
      if (holCache.has(year)) return holCache.get(year);
      let map = new Map();
      let source = '';
      try {
        const d = await fetchJson('https://timor.tech/api/holiday/year/' + encodeURIComponent(year));
        if (d.code === 0 && d.holiday) {
          for (const item of Object.values(d.holiday)) {
            map.set(item.date, { date: item.date, name: item.name, holiday: Boolean(item.holiday) });
          }
          source = 'Timor 节假日 API（含调休补班）';
        }
      } catch {}
      if (!map.size) {
        const arr = await fetchJson('https://date.nager.at/api/v3/PublicHolidays/' + encodeURIComponent(year) + '/CN');
        for (const item of arr) {
          map.set(item.date, { date: item.date, name: item.localName || item.name, holiday: true });
        }
        source = 'Nager.Date 公共节假日 API';
      }
      const entry = { map, source };
      holCache.set(year, entry);
      return entry;
    }
    async function renderHolidays() {
      if (!holYear || !holList) return;
      const year = holYear.value;
      holStatus.textContent = '正在读取 ' + year + ' 年节假日安排…';
      try {
        const { map, source } = await fetchYearHolidays(year);
        const rows = [...map.values()].sort((a, b) => a.date.localeCompare(b.date))
          .map(item => [item.date, item.name, item.holiday ? '法定休假' : '调休补班']);
        holStatus.textContent = year + ' 年共 ' + rows.length + ' 条节假/调休记录 · 来源：' + source;
        holList.replaceChildren(renderTable(['日期', '节日名称', '类型'], rows));
      } catch (e) {
        holStatus.textContent = '读取失败：' + e.message;
      }
    }
    async function calcWorkdays() {
      if (!holStart || !holEnd || !holCalcOut) return;
      const s = Date.parse(holStart.value + 'T00:00:00Z');
      const e = Date.parse(holEnd.value + 'T00:00:00Z');
      if (!Number.isFinite(s) || !Number.isFinite(e) || e < s) {
        holCalcOut.replaceChildren(el('p', '请选择合法的起止日期（结束日期需不早于开始日期）。', 'radar-message'));
        return;
      }
      const y1 = new Date(s).getUTCFullYear(), y2 = new Date(e).getUTCFullYear();
      const merged = new Map();
      for (let y = y1; y <= Math.min(y2, y1 + 3); y++) {
        try {
          const { map } = await fetchYearHolidays(String(y));
          for (const [k, v] of map) merged.set(k, v);
        } catch {}
      }
      let total = 0, workdays = 0, weekends = 0, holidays = 0, makeups = 0;
      for (let t = s; t <= e; t += 86400000) {
        total++;
        const dt = new Date(t);
        const iso = dt.toISOString().slice(0, 10);
        const dow = dt.getUTCDay();
        const rec = merged.get(iso);
        if (rec) {
          if (rec.holiday) holidays++;
          else { workdays++; makeups++; }
        } else if (dow === 0 || dow === 6) {
          weekends++;
        } else {
          workdays++;
        }
      }
      holCalcOut.replaceChildren(renderKv([
        ['统计区间', holStart.value + ' 至 ' + holEnd.value],
        ['自然日总计', total + ' 天'],
        ['实际工作日', workdays + ' 天（含调休补班 ' + makeups + ' 天）'],
        ['休息日总计', (weekends + holidays) + ' 天（常规周末 ' + weekends + ' 天 + 法定节假日 ' + holidays + ' 天）']
      ]));
    }
    document.querySelector('#dev-hol-load')?.addEventListener('click', renderHolidays);
    holYear?.addEventListener('change', renderHolidays);
    document.querySelector('#dev-hol-calc')?.addEventListener('click', calcWorkdays);
    renderHolidays();
    calcWorkdays();

    // ShortURL (is.gd) & QR Code (QRServer)
    const shortForm = document.querySelector('#dev-short-form');
    const shortIn = document.querySelector('#dev-short-in');
    const shortOut = document.querySelector('#dev-short-out');
    shortForm?.addEventListener('submit', async event => {
      event.preventDefault();
      shortOut.replaceChildren(el('p', '正在生成短链接…', 'radar-message'));
      try {
        const d = await fetchJson('https://is.gd/create.php?format=json&url=' + encodeURIComponent(shortIn.value.trim()));
        if (!d.shorturl) throw Error(d.errormessage || '生成失败');
        const row = el('div', null, 'wb-pwd-row');
        const link = el('a', d.shorturl, 'mono');
        link.href = d.shorturl; link.target = '_blank'; link.rel = 'noopener noreferrer';
        const btn = el('button', '复制短链', 'radar-action');
        btn.type = 'button';
        btn.addEventListener('click', () => copyText(d.shorturl, btn));
        row.append(link, btn);
        shortOut.replaceChildren(row);
      } catch (e) {
        shortOut.replaceChildren(el('p', '短链生成失败：' + e.message, 'radar-message'));
      }
    });
    const qrIn = document.querySelector('#dev-qr-in');
    const qrOut = document.querySelector('#dev-qr-out');
    function renderQr() {
      if (!qrIn || !qrOut) return;
      const val = qrIn.value.trim();
      if (!val) { qrOut.replaceChildren(); return; }
      const src = 'https://api.qrserver.com/v1/create-qr-code/?size=220x220&margin=10&data=' + encodeURIComponent(val);
      const img = el('img');
      img.src = src; img.alt = '二维码'; img.width = 220; img.height = 220;
      const dl = el('a', '下载 PNG 二维码', 'radar-action');
      dl.href = src; dl.target = '_blank'; dl.rel = 'noopener noreferrer';
      qrOut.replaceChildren(img, dl);
    }
    document.querySelector('#dev-qr-run')?.addEventListener('click', renderQr);
    renderQr();

    // Text / Config Line Diff
    const diffA = document.querySelector('#dev-diff-a');
    const diffB = document.querySelector('#dev-diff-b');
    const diffOut = document.querySelector('#dev-diff-out');
    const diffStat = document.querySelector('#dev-diff-stat');
    function runDiff() {
      if (!diffA || !diffB || !diffOut) return;
      const a = diffA.value.split(/\r?\n/), b = diffB.value.split(/\r?\n/);
      const m = a.length, n = b.length;
      if (m * n > 250000) {
        diffStat.textContent = '文本行数过大（建议单侧不超过 500 行）。';
        return;
      }
      const dp = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
      for (let i = m - 1; i >= 0; i--) {
        for (let j = n - 1; j >= 0; j--) {
          dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
        }
      }
      const lines = [];
      let i = 0, j = 0, added = 0, removed = 0;
      while (i < m && j < n) {
        if (a[i] === b[j]) { lines.push(['same', '  ' + a[i]]); i++; j++; }
        else if (dp[i + 1][j] >= dp[i][j + 1]) { lines.push(['del', '- ' + a[i]]); removed++; i++; }
        else { lines.push(['add', '+ ' + b[j]]); added++; j++; }
      }
      while (i < m) { lines.push(['del', '- ' + a[i++]]); removed++; }
      while (j < n) { lines.push(['add', '+ ' + b[j++]]); added++; }
      diffStat.textContent = '新增 +' + added + ' 行 · 删除 -' + removed + ' 行';
      diffOut.replaceChildren(...lines.map(([kind, text]) => el('div', text, 'wb-diff-line is-' + kind)));
    }
    document.querySelector('#dev-diff-run')?.addEventListener('click', runDiff);
    document.querySelector('#dev-diff-swap')?.addEventListener('click', () => {
      const tmp = diffA.value; diffA.value = diffB.value; diffB.value = tmp; runDiff();
    });
    runDiff();

    // robots.txt generator
    const rOut = document.querySelector('#dev-robots-out');
    const rDisallow = document.querySelector('#dev-robots-disallow');
    const rAllow = document.querySelector('#dev-robots-allow');
    const rSitemap = document.querySelector('#dev-robots-sitemap');
    const rChecks = [...document.querySelectorAll('#dev-robots-bots input[type="checkbox"]')];
    function buildRobots() {
      if (!rOut) return;
      const lines = [];
      const disallows = rDisallow.value.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
      const allows = rAllow.value.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
      const blockBots = new Set(['GPTBot', 'ClaudeBot', 'Bytespider']);
      const selected = rChecks.filter(c => c.checked).map(c => c.value);
      for (const bot of selected) {
        lines.push('User-agent: ' + bot);
        if (blockBots.has(bot)) {
          lines.push('Disallow: /');
        } else {
          for (const a of allows) lines.push('Allow: ' + a);
          for (const d of disallows) lines.push('Disallow: ' + d);
        }
        lines.push('');
      }
      if (rSitemap.value.trim()) lines.push('Sitemap: ' + rSitemap.value.trim());
      rOut.value = lines.join('\n').trim() + '\n';
    }
    [rDisallow, rAllow, rSitemap, ...rChecks].forEach(el => el?.addEventListener('input', buildRobots));
    rChecks.forEach(el => el?.addEventListener('change', buildRobots));
    document.querySelector('#dev-robots-copy')?.addEventListener('click', e => copyText(rOut.value, e.currentTarget));
    document.querySelector('#dev-robots-download')?.addEventListener('click', () => downloadText('robots.txt', rOut.value));
    buildRobots();
  }

  // ==================== UTIL FREE-API WORKBENCH ====================
  if (section === 'util') {
    const wmoMap = {
      0: '晴朗', 1: '大部晴朗', 2: '局部多云', 3: '阴天', 45: '雾', 48: '冻雾',
      51: '小毛毛雨', 53: '中等毛毛雨', 55: '浓毛毛雨', 61: '小雨', 63: '中雨', 65: '大雨',
      66: '冻雨', 67: '强冻雨', 71: '小雪', 73: '中雪', 75: '大雪', 77: '雪粒',
      80: '小阵雨', 81: '中阵雨', 82: '强阵雨', 85: '小阵雪', 86: '大阵雪',
      95: '雷暴', 96: '雷暴伴小冰雹', 99: '强雷暴伴冰雹'
    };
    const countryFallback = [
      { zh: '中国', en: 'China', cca2: 'CN', cca3: 'CHN', dial: '+86', capital: 'Beijing (北京)', currency: 'CNY (人民币 ¥)', region: 'Asia / Eastern Asia', tz: 'UTC+08:00', tld: '.cn' },
      { zh: '日本', en: 'Japan', cca2: 'JP', cca3: 'JPN', dial: '+81', capital: 'Tokyo (东京)', currency: 'JPY (日元 ¥)', region: 'Asia / Eastern Asia', tz: 'UTC+09:00', tld: '.jp' },
      { zh: '美国', en: 'United States', cca2: 'US', cca3: 'USA', dial: '+1', capital: 'Washington, D.C.', currency: 'USD (美元 $)', region: 'Americas / North America', tz: 'UTC-10:00 ~ UTC-05:00', tld: '.us' },
      { zh: '韩国', en: 'South Korea', cca2: 'KR', cca3: 'KOR', dial: '+82', capital: 'Seoul (首尔)', currency: 'KRW (韩元 ₩)', region: 'Asia / Eastern Asia', tz: 'UTC+09:00', tld: '.kr' },
      { zh: '新加坡', en: 'Singapore', cca2: 'SG', cca3: 'SGP', dial: '+65', capital: 'Singapore', currency: 'SGD (新加坡元 S$)', region: 'Asia / South-Eastern Asia', tz: 'UTC+08:00', tld: '.sg' },
      { zh: '英国', en: 'United Kingdom', cca2: 'GB', cca3: 'GBR', dial: '+44', capital: 'London (伦敦)', currency: 'GBP (英镑 £)', region: 'Europe / Northern Europe', tz: 'UTC+00:00', tld: '.uk' },
      { zh: '德国', en: 'Germany', cca2: 'DE', cca3: 'DEU', dial: '+49', capital: 'Berlin (柏林)', currency: 'EUR (欧元 €)', region: 'Europe / Western Europe', tz: 'UTC+01:00', tld: '.de' },
      { zh: '法国', en: 'France', cca2: 'FR', cca3: 'FRA', dial: '+33', capital: 'Paris (巴黎)', currency: 'EUR (欧元 €)', region: 'Europe / Western Europe', tz: 'UTC+01:00', tld: '.fr' },
      { zh: '加拿大', en: 'Canada', cca2: 'CA', cca3: 'CAN', dial: '+1', capital: 'Ottawa (渥太华)', currency: 'CAD (加元 C$)', region: 'Americas / North America', tz: 'UTC-08:00 ~ UTC-03:30', tld: '.ca' },
      { zh: '澳大利亚', en: 'Australia', cca2: 'AU', cca3: 'AUS', dial: '+61', capital: 'Canberra (堪培拉)', currency: 'AUD (澳元 A$)', region: 'Oceania', tz: 'UTC+08:00 ~ UTC+10:00', tld: '.au' },
      { zh: '香港', en: 'Hong Kong', cca2: 'HK', cca3: 'HKG', dial: '+852', capital: 'Hong Kong', currency: 'HKD (港币 HK$)', region: 'Asia / Eastern Asia', tz: 'UTC+08:00', tld: '.hk' },
      { zh: '台湾', en: 'Taiwan', cca2: 'TW', cca3: 'TWN', dial: '+886', capital: 'Taipei (台北)', currency: 'TWD (新台币 NT$)', region: 'Asia / Eastern Asia', tz: 'UTC+08:00', tld: '.tw' },
      { zh: '澳门', en: 'Macau', cca2: 'MO', cca3: 'MAC', dial: '+853', capital: 'Macau', currency: 'MOP (澳门元 MOP$)', region: 'Asia / Eastern Asia', tz: 'UTC+08:00', tld: '.mo' },
      { zh: '俄罗斯', en: 'Russia', cca2: 'RU', cca3: 'RUS', dial: '+7', capital: 'Moscow (莫斯科)', currency: 'RUB (卢布 ₽)', region: 'Europe / Asia', tz: 'UTC+02:00 ~ UTC+12:00', tld: '.ru' },
      { zh: '印度', en: 'India', cca2: 'IN', cca3: 'IND', dial: '+91', capital: 'New Delhi', currency: 'INR (卢比 ₹)', region: 'Asia / Southern Asia', tz: 'UTC+05:30', tld: '.in' },
      { zh: '泰国', en: 'Thailand', cca2: 'TH', cca3: 'THA', dial: '+66', capital: 'Bangkok (曼谷)', currency: 'THB (泰铢 ฿)', region: 'Asia / South-Eastern Asia', tz: 'UTC+07:00', tld: '.th' },
      { zh: '越南', en: 'Vietnam', cca2: 'VN', cca3: 'VNM', dial: '+84', capital: 'Hanoi (河内)', currency: 'VND (越南盾 ₫)', region: 'Asia / South-Eastern Asia', tz: 'UTC+07:00', tld: '.vn' },
      { zh: '马来西亚', en: 'Malaysia', cca2: 'MY', cca3: 'MYS', dial: '+60', capital: 'Kuala Lumpur (吉隆坡)', currency: 'MYR (林吉特 RM)', region: 'Asia / South-Eastern Asia', tz: 'UTC+08:00', tld: '.my' },
      { zh: '印度尼西亚', en: 'Indonesia', cca2: 'ID', cca3: 'IDN', dial: '+62', capital: 'Jakarta (雅加达)', currency: 'IDR (印尼盾 Rp)', region: 'Asia / South-Eastern Asia', tz: 'UTC+07:00 ~ UTC+09:00', tld: '.id' },
      { zh: '荷兰', en: 'Netherlands', cca2: 'NL', cca3: 'NLD', dial: '+31', capital: 'Amsterdam', currency: 'EUR (欧元 €)', region: 'Europe / Western Europe', tz: 'UTC+01:00', tld: '.nl' },
      { zh: '瑞士', en: 'Switzerland', cca2: 'CH', cca3: 'CHE', dial: '+41', capital: 'Bern', currency: 'CHF (瑞士法郎)', region: 'Europe / Western Europe', tz: 'UTC+01:00', tld: '.ch' },
      { zh: '瑞典', en: 'Sweden', cca2: 'SE', cca3: 'SWE', dial: '+46', capital: 'Stockholm', currency: 'SEK (瑞典克朗)', region: 'Europe / Northern Europe', tz: 'UTC+01:00', tld: '.se' },
      { zh: '意大利', en: 'Italy', cca2: 'IT', cca3: 'ITA', dial: '+39', capital: 'Rome', currency: 'EUR (欧元 €)', region: 'Europe / Southern Europe', tz: 'UTC+01:00', tld: '.it' },
      { zh: '西班牙', en: 'Spain', cca2: 'ES', cca3: 'ESP', dial: '+34', capital: 'Madrid', currency: 'EUR (欧元 €)', region: 'Europe / Southern Europe', tz: 'UTC+01:00', tld: '.es' },
      { zh: '巴西', en: 'Brazil', cca2: 'BR', cca3: 'BRA', dial: '+55', capital: 'Brasília', currency: 'BRL (雷亚尔 R$)', region: 'Americas / South America', tz: 'UTC-05:00 ~ UTC-02:00', tld: '.br' },
      { zh: '阿联酋', en: 'United Arab Emirates', cca2: 'AE', cca3: 'ARE', dial: '+971', capital: 'Abu Dhabi', currency: 'AED (迪拉姆)', region: 'Asia / Western Asia', tz: 'UTC+04:00', tld: '.ae' },
      { zh: '菲律宾', en: 'Philippines', cca2: 'PH', cca3: 'PHL', dial: '+63', capital: 'Manila', currency: 'PHP (比索 ₱)', region: 'Asia / South-Eastern Asia', tz: 'UTC+08:00', tld: '.ph' },
      { zh: '新西兰', en: 'New Zealand', cca2: 'NZ', cca3: 'NZL', dial: '+64', capital: 'Wellington', currency: 'NZD (纽元 NZ$)', region: 'Oceania', tz: 'UTC+12:00', tld: '.nz' },
      { zh: '墨西哥', en: 'Mexico', cca2: 'MX', cca3: 'MEX', dial: '+52', capital: 'Mexico City', currency: 'MXN (比索)', region: 'Americas / North America', tz: 'UTC-08:00 ~ UTC-05:00', tld: '.mx' },
      { zh: '土耳其', en: 'Turkey', cca2: 'TR', cca3: 'TUR', dial: '+90', capital: 'Ankara', currency: 'TRY (里拉 ₺)', region: 'Asia / Western Asia', tz: 'UTC+03:00', tld: '.tr' },
      { zh: '沙特阿拉伯', en: 'Saudi Arabia', cca2: 'SA', cca3: 'SAU', dial: '+966', capital: 'Riyadh', currency: 'SAR (里亚尔)', region: 'Asia / Western Asia', tz: 'UTC+03:00', tld: '.sa' },
      { zh: '爱尔兰', en: 'Ireland', cca2: 'IE', cca3: 'IRL', dial: '+353', capital: 'Dublin', currency: 'EUR (欧元 €)', region: 'Europe / Northern Europe', tz: 'UTC+00:00', tld: '.ie' },
      { zh: '波兰', en: 'Poland', cca2: 'PL', cca3: 'POL', dial: '+48', capital: 'Warsaw', currency: 'PLN (兹罗提)', region: 'Europe / Central Europe', tz: 'UTC+01:00', tld: '.pl' },
      { zh: '以色列', en: 'Israel', cca2: 'IL', cca3: 'ISR', dial: '+972', capital: 'Jerusalem', currency: 'ILS (新谢克尔 ₪)', region: 'Asia / Western Asia', tz: 'UTC+02:00', tld: '.il' },
      { zh: '南非', en: 'South Africa', cca2: 'ZA', cca3: 'ZAF', dial: '+27', capital: 'Pretoria', currency: 'ZAR (兰特)', region: 'Africa / Southern Africa', tz: 'UTC+02:00', tld: '.za' }
    ];
    const zhCountryMap = Object.fromEntries(countryFallback.map(c => [c.zh, c.en.toLowerCase()]));
    zhCountryMap['澳洲'] = 'australia';
    zhCountryMap['沙特'] = 'saudi arabia';
    zhCountryMap['印尼'] = 'indonesia';
    zhCountryMap['大马'] = 'malaysia';
    const dnsblZones = [
      ['Spamhaus ZEN', 'zen.spamhaus.org'],
      ['SpamCop', 'bl.spamcop.net'],
      ['Barracuda', 'b.barracudacentral.org'],
      ['SORBS', 'dnsbl.sorbs.net'],
      ['PSBL', 'psbl.surriel.com']
    ];

    root.querySelectorAll('[data-util-form]').forEach(form => {
      const type = form.dataset.utilForm;
      const out = root.querySelector('[data-util-out="' + type + '"]');
      form.addEventListener('submit', async e => {
        e.preventDefault();
        out.replaceChildren(el('p', '正在调用公共 API 查询，请稍候…', 'radar-note'));
        try {
          if (type === 'cve') {
            const eco = form.eco.value;
            const target = form.target.value.trim();
            const ver = (form.version?.value || '').trim();
            if (!target) throw Error('请输入漏洞编号或开源包名称');
            if (eco === 'id') {
              const v = await fetchJson('https://api.osv.dev/v1/vulns/' + encodeURIComponent(target));
              const aliases = (v.aliases || []).join(', ') || '—';
              const sev = (v.severity || []).map(s => (s.type || '') + ': ' + (s.score || '')).join(' | ') || (v.database_specific?.severity || '—');
              const fixed = [];
              (v.affected || []).forEach(a => {
                const pkg = a.package ? (a.package.ecosystem + '/' + a.package.name) : '';
                (a.ranges || []).forEach(r => (r.events || []).forEach(ev => {
                  if (ev.fixed) fixed.push((pkg ? pkg + ' ≥ ' : '') + ev.fixed);
                }));
              });
              const refs = (v.references || []).slice(0, 4).map(r => r.url).join(' ; ') || '—';
              out.replaceChildren(renderKv([
                ['漏洞编号', v.id || target],
                ['关联编号 (Aliases)', aliases],
                ['严重级别 / CVSS', sev],
                ['发布 / 更新时间', [v.published?.slice(0, 10), v.modified?.slice(0, 10)].filter(Boolean).join(' / ') || '—'],
                ['摘要', v.summary || '—'],
                ['修复版本', fixed.length ? [...new Set(fixed)].slice(0, 8).join('；') : '请参考官方公告'],
                ['详细说明', (v.details || '—').slice(0, 500) + ((v.details || '').length > 500 ? '…' : '')],
                ['参考链接', refs]
              ]));
            } else {
              const payload = { package: { ecosystem: eco, name: target } };
              if (ver) payload.version = ver;
              const d = await fetchJson('https://api.osv.dev/v1/query', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
              });
              const vulns = d.vulns || [];
              if (!vulns.length) {
                out.replaceChildren(el('p', '未在 OSV 数据库中检索到 ' + eco + '/' + target + (ver ? '@' + ver : '') + ' 的公开漏洞记录。', 'radar-note'));
              } else {
                const rows = vulns.slice(0, 25).map(v => {
                  const fix = [];
                  (v.affected || []).forEach(a => (a.ranges || []).forEach(r => (r.events || []).forEach(ev => { if (ev.fixed) fix.push(ev.fixed); })));
                  return [
                    v.id,
                    (v.aliases || []).slice(0, 2).join(', ') || '—',
                    v.database_specific?.severity || (v.severity?.[0]?.score || '—'),
                    fix.length ? [...new Set(fix)].slice(0, 3).join(', ') : '—',
                    (v.summary || v.details || '—').slice(0, 80)
                  ];
                });
                out.replaceChildren(
                  el('p', '共检索到 ' + vulns.length + ' 条关联漏洞（展示前 ' + rows.length + ' 条）：', 'radar-note'),
                  renderTable(['OSV ID', 'CVE 别名', '严重度', '修复版本', '摘要'], rows)
                );
              }
            }
          } else if (type === 'pkg') {
            const reg = form.registry.value;
            const target = form.target.value.trim();
            if (!target) throw Error('请输入包名或 owner/repo');
            if (reg === 'npm') {
              const d = await fetchJson('https://registry.npmjs.org/' + encodeURIComponent(target) + '/latest');
              out.replaceChildren(renderKv([
                ['npm 包名', d.name || target],
                ['最新版本', d.version || '—'],
                ['开源协议', typeof d.license === 'string' ? d.license : (d.license?.type || '—')],
                ['简介', d.description || '—'],
                ['直接依赖数', String(Object.keys(d.dependencies || {}).length)],
                ['安装命令', 'npm install ' + (d.name || target)],
                ['主页 / 仓库', d.homepage || (typeof d.repository === 'string' ? d.repository : d.repository?.url) || '—']
              ]));
            } else if (reg === 'pypi') {
              const d = await fetchJson('https://pypi.org/pypi/' + encodeURIComponent(target) + '/json');
              const info = d.info || {};
              out.replaceChildren(renderKv([
                ['PyPI 包名', info.name || target],
                ['最新版本', info.version || '—'],
                ['Python 版本要求', info.requires_python || '—'],
                ['开源协议', info.license || '—'],
                ['简介', info.summary || '—'],
                ['作者', info.author || info.maintainer || '—'],
                ['安装命令', 'pip install ' + (info.name || target)],
                ['项目链接', info.home_page || info.project_url || '—']
              ]));
            } else {
              const slug = target.replace(/^https?:\/\/github\.com\//i, '').replace(/\/+$/, '');
              const [repo, rel] = await Promise.all([
                fetchJson('https://api.github.com/repos/' + slug),
                fetchJson('https://api.github.com/repos/' + slug + '/releases/latest').catch(() => null)
              ]);
              out.replaceChildren(renderKv([
                ['GitHub 仓库', repo.full_name || slug],
                ['最新版本 (Release)', rel ? (rel.tag_name + ' · ' + (rel.published_at || '').slice(0, 10)) : '无正式 Release'],
                ['Stars / Forks / Issues', (repo.stargazers_count ?? 0).toLocaleString() + ' / ' + (repo.forks_count ?? 0).toLocaleString() + ' / ' + (repo.open_issues_count ?? 0).toLocaleString()],
                ['主语言 / 协议', [repo.language, repo.license?.spdx_id].filter(Boolean).join(' · ') || '—'],
                ['默认分支', repo.default_branch || '—'],
                ['简介', repo.description || '—'],
                ['仓库地址', repo.html_url || '—']
              ]));
            }
          } else if (type === 'dnsbl') {
            const ip = form.target.value.trim();
            if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) throw Error('请输入合法的 IPv4 地址（DNSBL 主要面向 IPv4）');
            const rev = ip.split('.').reverse().join('.');
            const results = await Promise.all(dnsblZones.map(async ([name, zone]) => {
              try {
                const d = await queryDoh(rev + '.' + zone, 'A');
                const ans = (d.Answer || []).filter(a => a.type === 1).map(a => a.data);
                const listed = ans.length > 0 && !ans.every(a => a.startsWith('127.255.'));
                return [name, zone, listed ? '已命中黑名单' : '正常（未命中）', ans.join(', ') || 'NXDOMAIN'];
              } catch {
                return [name, zone, '查询超时', '—'];
              }
            }));
            const hitCount = results.filter(r => r[2] === '已命中黑名单').length;
            out.replaceChildren(
              el('p', 'IP ' + ip + ' 检测完成：' + (hitCount ? '命中 ' + hitCount + ' 个黑名单，建议排查邮件/发包行为并申请申诉解封。' : '5 大主流 DNSBL 均未命中，IP 信誉良好。'), 'radar-note'),
              renderTable(['黑名单组织', '查询域', '状态', '返回码'], results)
            );
          } else if (type === 'weather') {
            const city = form.target.value.trim();
            const geo = await fetchJson('https://geocoding-api.open-meteo.com/v1/search?name=' + encodeURIComponent(city) + '&count=1&language=zh&format=json');
            const loc = geo.results?.[0];
            if (!loc) throw Error('未找到城市：' + city + '，可尝试更常见的中英文城市名');
            const wf = await fetchJson(
              'https://api.open-meteo.com/v1/forecast?latitude=' + loc.latitude + '&longitude=' + loc.longitude +
              '&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m' +
              '&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=auto'
            );
            const cur = wf.current || {};
            const daily = wf.daily || {};
            const days = (daily.time || []).map((t, i) => [
              t,
              wmoMap[daily.weather_code?.[i]] || ('代码 ' + daily.weather_code?.[i]),
              daily.temperature_2m_min?.[i] + '°C ~ ' + daily.temperature_2m_max?.[i] + '°C',
              (daily.precipitation_probability_max?.[i] ?? '—') + '%'
            ]);
            out.replaceChildren(
              renderKv([
                ['城市 / 地区', [loc.name, loc.admin1, loc.country].filter(Boolean).join(' · ')],
                ['经纬度 / 时区', loc.latitude.toFixed(3) + ', ' + loc.longitude.toFixed(3) + ' · ' + (wf.timezone || loc.timezone || '—')],
                ['当前天气', wmoMap[cur.weather_code] || ('WMO ' + cur.weather_code)],
                ['实时温度 / 体感', cur.temperature_2m + ' °C（体感 ' + cur.apparent_temperature + ' °C）'],
                ['相对湿度 / 风速', cur.relative_humidity_2m + '% · ' + cur.wind_speed_10m + ' km/h']
              ]),
              renderTable(['日期', '天气现象', '温度区间', '降水概率'], days)
            );
          } else if (type === 'country') {
            const raw = form.target.value.trim();
            const mapped = zhCountryMap[raw] || raw;
            const norm = raw.toLowerCase().replace(/^\+/, '');
            const localHit = countryFallback.find(c =>
              c.zh === raw ||
              c.en.toLowerCase() === mapped.toLowerCase() ||
              c.cca2.toLowerCase() === norm ||
              c.cca3.toLowerCase() === norm ||
              c.dial.replace(/^\+/, '') === norm
            );
            if (localHit) {
              out.replaceChildren(renderKv([
                ['国家 / 地区', localHit.zh + ' · ' + localHit.en],
                ['ISO 代码', localHit.cca2 + ' / ' + localHit.cca3],
                ['国际电话区号', localHit.dial],
                ['首都', localHit.capital],
                ['货币', localHit.currency],
                ['所在区域', localHit.region],
                ['时区', localHit.tz],
                ['顶级域 (TLD)', localHit.tld],
                ['数据源', '内置 ISO-3166 / ITU-T E.164 权威库']
              ]));
              return;
            }
            const fields = '?fields=name,cca2,idd,currencies,capital,region,timezones,tld';
            const url = /^[a-zA-Z]{2,3}$/.test(mapped)
              ? 'https://restcountries.com/v3.1/alpha/' + encodeURIComponent(mapped) + fields
              : 'https://restcountries.com/v3.1/name/' + encodeURIComponent(mapped) + fields;
            let c = null;
            if (!/^\+?\d{1,4}$/.test(raw)) {
              const res = await fetchJson(url, { signal: AbortSignal.timeout(6000) }).catch(() => null);
              c = Array.isArray(res) ? res[0] : res;
            }
            if (c && c.name) {
              const dial = c.idd?.root ? (c.idd.suffixes?.length === 1 ? c.idd.root + c.idd.suffixes[0] : c.idd.root + (c.idd.suffixes?.length ? ' (' + c.idd.suffixes.slice(0, 4).join(', ') + ')' : '')) : '—';
              const cur = Object.entries(c.currencies || {}).map(([k, v]) => k + ' (' + v.name + (v.symbol ? ' ' + v.symbol : '') + ')').join('；') || '—';
              out.replaceChildren(renderKv([
                ['国家 / 地区', (c.name?.common || raw) + (c.name?.official ? ' (' + c.name.official + ')' : '')],
                ['ISO 代码', c.cca2 || '—'],
                ['国际电话区号', dial],
                ['首都', (c.capital || []).join(', ') || '—'],
                ['货币', cur],
                ['所在区域', c.region || '—'],
                ['时区', (c.timezones || []).join(', ') || '—'],
                ['顶级域 (TLD)', (c.tld || []).join(', ') || '—'],
                ['数据源', 'REST Countries v3.1 API']
              ]));
            } else {
              throw Error('未匹配到国家/地区：' + raw + '（支持中英文国名、两字母代码或国际区号如 +81）');
            }
          } else if (type === 'dict') {
            const word = form.target.value.trim().toLowerCase();
            if (!/^[a-z-]+$/i.test(word)) throw Error('请输入英文单词（仅限字母与连字符）');
            const arr = await fetchJson('https://api.dictionaryapi.dev/api/v2/entries/en/' + encodeURIComponent(word));
            const entry = arr[0];
            const phonetic = entry.phonetic || (entry.phonetics || []).find(p => p.text)?.text || '—';
            const audioUrl = (entry.phonetics || []).find(p => p.audio)?.audio || '';
            const rows = [];
            (entry.meanings || []).forEach(m => {
              (m.definitions || []).slice(0, 3).forEach(def => {
                rows.push([m.partOfSpeech, def.definition, def.example || '—']);
              });
            });
            const frag = document.createDocumentFragment();
            frag.append(renderKv([
              ['单词', entry.word],
              ['音标', phonetic],
              ['同义词', (entry.meanings || []).flatMap(m => m.synonyms || []).slice(0, 8).join(', ') || '—']
            ]));
            if (audioUrl) {
              const audio = document.createElement('audio');
              audio.controls = true;
              audio.src = audioUrl;
              audio.style.margin = '10px 0';
              frag.append(audio);
            }
            frag.append(renderTable(['词性', '英文释义', '例句'], rows));
            out.replaceChildren(frag);
          } else if (type === 'wiki') {
            const lang = form.lang.value === 'en' ? 'en' : 'zh';
            const title = form.target.value.trim();
            let d = await fetchJson('https://' + lang + '.wikipedia.org/api/rest_v1/page/summary/' + encodeURIComponent(title), { signal: AbortSignal.timeout(6000) }).catch(() => null);
            let sourceName = 'Wikipedia (' + lang + ')';
            let link = d?.content_urls?.desktop?.page || '';
            let desc = d?.description || '—';
            let extract = d?.extract || '';
            let heading = d?.title || title;
            if (!extract) {
              const bk = await fetchJson('https://60s.viki.moe/v2/baike?word=' + encodeURIComponent(title), { signal: AbortSignal.timeout(8000) }).catch(() => null);
              if (bk?.data?.abstract || bk?.data?.description) {
                sourceName = '百度百科公共镜像 (Wikipedia 不可达时自动兜底)';
                heading = bk.data.title || title;
                desc = bk.data.description || '—';
                extract = bk.data.abstract || bk.data.description;
                link = bk.data.url || '';
              }
            }
            if (!extract) throw Error('Wikipedia 与百科镜像均未找到词条：' + title);
            const frag = document.createDocumentFragment();
            frag.append(renderKv([
              ['词条标题', heading],
              ['简述', desc],
              ['摘要', extract],
              ['数据源', sourceName],
              ['原文链接', link || '—']
            ]));
            if (link) {
              const a = el('a', '打开完整词条原文 →', 'radar-action');
              a.href = link; a.target = '_blank'; a.rel = 'noopener noreferrer';
              a.style.marginTop = '10px'; a.style.display = 'inline-flex';
              frag.append(a);
            }
            out.replaceChildren(frag);
          } else if (type === 'crypto') {
            const ids = form.target.value.split(/[,\s]+/).map(s => s.trim().toLowerCase()).filter(Boolean).slice(0, 15);
            if (!ids.length) throw Error('请至少输入一个 CoinGecko 币种 ID');
            const d = await fetchJson('https://api.coingecko.com/api/v3/simple/price?ids=' + encodeURIComponent(ids.join(',')) + '&vs_currencies=usd,cny&include_24hr_change=true', { signal: AbortSignal.timeout(7000) }).catch(() => null);
            let rows;
            let srcLabel = 'CoinGecko 实时公开接口';
            if (d) {
              rows = ids.map(id => {
                const item = d[id];
                if (!item) return [id, '未找到', '—', '—'];
                const chg = typeof item.usd_24h_change === 'number' ? (item.usd_24h_change >= 0 ? '+' : '') + item.usd_24h_change.toFixed(2) + '%' : '—';
                return [
                  id.toUpperCase(),
                  '$' + Number(item.usd).toLocaleString('en-US', { maximumFractionDigits: 4 }),
                  '¥' + Number(item.cny).toLocaleString('zh-CN', { maximumFractionDigits: 2 }),
                  chg
                ];
              });
            } else {
              const symMap = { bitcoin: 'BTCUSDT', ethereum: 'ETHUSDT', solana: 'SOLUSDT', binancecoin: 'BNBUSDT', ripple: 'XRPUSDT', dogecoin: 'DOGEUSDT', toncoin: 'TONUSDT' };
              const fx = await fetchJson('https://open.er-api.com/v6/latest/USD', { signal: AbortSignal.timeout(6000) }).catch(() => null);
              const cnyRate = fx?.rates?.CNY || 7.25;
              const tickers = await Promise.all(ids.map(async id => {
                const sym = symMap[id] || (id.toUpperCase() + 'USDT');
                const t = await fetchJson('https://api.binance.com/api/v3/ticker/24hr?symbol=' + encodeURIComponent(sym), { signal: AbortSignal.timeout(6000) }).catch(() => null);
                return [id, t];
              }));
              if (!tickers.some(([, t]) => t?.lastPrice)) throw Error('CoinGecko 与 Binance 公共行情接口均暂不可达');
              srcLabel = 'Binance Public Ticker 兜底';
              rows = tickers.map(([id, t]) => {
                if (!t?.lastPrice) return [id.toUpperCase(), '未匹配', '—', '—'];
                const usd = Number(t.lastPrice);
                const chg = Number(t.priceChangePercent);
                return [
                  id.toUpperCase(),
                  '$' + usd.toLocaleString('en-US', { maximumFractionDigits: 4 }),
                  '¥' + (usd * cnyRate).toLocaleString('zh-CN', { maximumFractionDigits: 2 }),
                  (chg >= 0 ? '+' : '') + chg.toFixed(2) + '%'
                ];
              });
            }
            out.replaceChildren(
              el('p', '数据来源 ' + srcLabel + '（' + new Date().toLocaleTimeString('zh-CN', { hour12: false }) + ' 更新）：', 'radar-note'),
              renderTable(['币种', '美元 (USD)', '人民币 (CNY)', '24h 涨跌'], rows)
            );
          } else if (type === 'aqi') {
            const city = form.target.value.trim();
            const geo = await fetchJson('https://geocoding-api.open-meteo.com/v1/search?name=' + encodeURIComponent(city) + '&count=1&language=zh&format=json');
            const loc = geo.results?.[0];
            if (!loc) throw Error('未找到城市：' + city);
            const aq = await fetchJson(
              'https://air-quality-api.open-meteo.com/v1/air-quality?latitude=' + loc.latitude + '&longitude=' + loc.longitude +
              '&current=us_aqi,european_aqi,pm2_5,pm10,carbon_monoxide,nitrogen_dioxide,ozone,uv_index&timezone=auto'
            );
            const c = aq.current || {};
            const level = c.us_aqi <= 50 ? '优 (Good)' : c.us_aqi <= 100 ? '良 (Moderate)' : c.us_aqi <= 150 ? '轻度敏感' : c.us_aqi <= 200 ? '中度污染' : '重度污染';
            out.replaceChildren(renderKv([
              ['监测城市', [loc.name, loc.admin1, loc.country].filter(Boolean).join(' · ')],
              ['空气质量等级 (US AQI)', (c.us_aqi ?? '—') + ' · ' + level],
              ['欧标指数 (EU AQI)', String(c.european_aqi ?? '—')],
              ['PM2.5 / PM10', (c.pm2_5 ?? '—') + ' μg/m³ · ' + (c.pm10 ?? '—') + ' μg/m³'],
              ['臭氧 (O₃) / 二氧化氮 (NO₂)', (c.ozone ?? '—') + ' μg/m³ · ' + (c.nitrogen_dioxide ?? '—') + ' μg/m³'],
              ['一氧化碳 (CO) / 紫外线 UV', (c.carbon_monoxide ?? '—') + ' μg/m³ · UV ' + (c.uv_index ?? '—')]
            ]));
          } else if (type === 'sun') {
            const city = form.target.value.trim();
            const geo = await fetchJson('https://geocoding-api.open-meteo.com/v1/search?name=' + encodeURIComponent(city) + '&count=1&language=zh&format=json');
            const loc = geo.results?.[0];
            if (!loc) throw Error('未找到城市：' + city);
            const d = await fetchJson(
              'https://api.open-meteo.com/v1/forecast?latitude=' + loc.latitude + '&longitude=' + loc.longitude +
              '&daily=sunrise,sunset,daylight_duration,uv_index_max&timezone=auto'
            );
            const daily = d.daily || {};
            const rows = (daily.time || []).map((t, i) => {
              const sec = Number(daily.daylight_duration?.[i] || 0);
              const hrs = Math.floor(sec / 3600);
              const mins = Math.round((sec % 3600) / 60);
              return [
                t,
                (daily.sunrise?.[i] || '').slice(11, 16) || '—',
                (daily.sunset?.[i] || '').slice(11, 16) || '—',
                hrs + ' 小时 ' + mins + ' 分',
                String(daily.uv_index_max?.[i] ?? '—')
              ];
            });
            out.replaceChildren(
              renderKv([
                ['目标城市', [loc.name, loc.admin1, loc.country].filter(Boolean).join(' · ')],
                ['经纬度 / 时区', loc.latitude.toFixed(4) + ', ' + loc.longitude.toFixed(4) + ' · ' + (d.timezone || '—')],
                ['今日光控建议', '日落 ' + (rows[0]?.[2] || '—') + ' 开灯/切红外 · 次日日出 ' + (rows[1]?.[1] || rows[0]?.[1] || '—') + ' 关灯']
              ]),
              renderTable(['日期', '日出', '日落', '昼长', '最大 UV'], rows)
            );
          } else if (type === 'ghuser') {
            const user = form.target.value.trim().replace(/^@/, '');
            if (!user) throw Error('请输入 GitHub 用户名或组织名');
            const [profile, repos] = await Promise.all([
              fetchJson('https://api.github.com/users/' + encodeURIComponent(user)),
              fetchJson('https://api.github.com/users/' + encodeURIComponent(user) + '/repos?sort=updated&per_page=30').catch(() => [])
            ]);
            const top = (Array.isArray(repos) ? repos : []).sort((a, b) => (b.stargazers_count || 0) - (a.stargazers_count || 0)).slice(0, 8);
            const rows = top.map(r => [r.name, r.language || '—', String(r.stargazers_count || 0), String(r.forks_count || 0), (r.description || '—').slice(0, 60)]);
            out.replaceChildren(
              renderKv([
                ['账号 / 名称', profile.login + (profile.name ? ' (' + profile.name + ')' : '')],
                ['类型 / 所在地', [profile.type, profile.location].filter(Boolean).join(' · ') || '—'],
                ['简介', profile.bio || '—'],
                ['公开仓库 / Followers / Following', (profile.public_repos ?? 0) + ' / ' + (profile.followers ?? 0).toLocaleString() + ' / ' + (profile.following ?? 0)],
                ['注册时间 / 主页', (profile.created_at || '').slice(0, 10) + ' · ' + (profile.blog || profile.html_url || '—')]
              ]),
              top.length ? renderTable(['仓库名', '主语言', 'Stars', 'Forks', '简介'], rows) : el('p', '暂无公开仓库。', 'radar-note')
            );
          } else if (type === 'hitokoto') {
            const cat = form.cat.value;
            const d = await fetchJson('https://v1.hitokoto.cn/?encode=json' + (cat ? '&c=' + encodeURIComponent(cat) : ''));
            const quote = d.hitokoto || '—';
            const from = [d.from_who, d.from ? '《' + d.from + '》' : ''].filter(Boolean).join(' · ') || '佚名';
            const copyBtn = el('button', '复制语录', 'radar-action');
            copyBtn.type = 'button';
            copyBtn.style.marginTop = '10px';
            copyBtn.addEventListener('click', () => copyText(quote + ' —— ' + from, copyBtn));
            const frag = document.createDocumentFragment();
            frag.append(renderKv([
              ['一言内容', quote],
              ['出处 / 作者', from],
              ['编号', '#' + (d.id || '—')]
            ]), copyBtn);
            out.replaceChildren(frag);
          }
        } catch (err) {
          out.replaceChildren(el('p', '查询失败：' + (err.message || err), 'radar-error'));
        }
      });
    });
  }

  // ==================== ELECTRICAL & LOW-VOLTAGE WORKBENCH ====================
  if (section === 'electric') {
    const breakerSpecs = [6, 10, 16, 20, 25, 32, 40, 50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800, 1000, 1250];
    const cuCableTable = [
      [1.5, 16], [2.5, 25], [4, 32], [6, 42], [10, 60], [16, 80], [25, 105],
      [35, 130], [50, 160], [70, 205], [95, 250], [120, 290], [150, 330], [185, 375], [240, 440]
    ];
    const eia96Base = [
      100,102,105,107,110,113,115,118,121,124,127,130,133,137,140,143,147,150,154,158,162,165,169,174,
      178,182,187,191,196,200,205,210,215,221,226,232,237,243,249,255,261,267,274,280,287,294,301,309,
      316,324,332,340,348,357,365,374,383,392,402,412,422,432,442,453,464,475,487,499,511,523,536,549,
      562,576,590,604,619,634,649,665,681,698,715,732,750,768,787,806,825,845,866,887,909,931,953,976
    ];
    const eia96Mul = { Z: 0.001, Y: 0.01, R: 0.01, X: 0.1, S: 0.1, A: 1, B: 10, H: 10, C: 100, D: 1000, E: 10000, F: 100000 };
    function fmtOhm(ohms) {
      if (ohms >= 1e6) return (ohms / 1e6).toFixed(2).replace(/\.00$/, '') + ' MΩ';
      if (ohms >= 1e3) return (ohms / 1e3).toFixed(2).replace(/\.00$/, '') + ' kΩ';
      return ohms.toFixed(2).replace(/\.00$/, '') + ' Ω';
    }
    function decodeSmd(code) {
      const s = String(code || '').trim().toUpperCase();
      if (!s) return null;
      if (/^\d*R\d*$/.test(s) && s !== 'R') return { val: parseFloat(s.replace('R', '.')), rule: 'R 小数点标识' };
      if (/^\d{3}$/.test(s)) return { val: parseInt(s.slice(0, 2), 10) * Math.pow(10, parseInt(s[2], 10)), rule: '3 位标准贴片码 (±5%)' };
      if (/^\d{4}$/.test(s)) return { val: parseInt(s.slice(0, 3), 10) * Math.pow(10, parseInt(s[3], 10)), rule: '4 位精密贴片码 (±1%)' };
      const m = s.match(/^(\d{2})([A-Z])$/);
      if (m) {
        const idx = parseInt(m[1], 10) - 1;
        if (idx >= 0 && idx < 96 && eia96Mul[m[2]] != null) {
          return { val: eia96Base[idx] * eia96Mul[m[2]], rule: 'EIA-96 1% 精密码' };
        }
      }
      return null;
    }

    async function runElec(form) {
      const type = form.dataset.elecForm;
      const out = root.querySelector('[data-elec-out="' + type + '"]');
      try {
        if (type === 'power') {
          const phase = Number(form.phase.value);
          const kw = Number(form.kw.value);
          const pf = Number(form.pf.value);
          const isMotor = form.load.value === 'motor';
          const u = phase === 3 ? 380 : 220;
          const current = phase === 3 ? (kw * 1000) / (Math.sqrt(3) * u * pf) : (kw * 1000) / (u * pf);
          const factor = isMotor ? 1.5 : 1.25;
          const breaker = breakerSpecs.find(b => b >= current * factor) || Math.ceil(current * factor);
          const curve = isMotor ? 'D 型（抗启动冲击）或配电机保护型塑壳' : 'C 型（常规配电/照明）';
          const contactor = breakerSpecs.find(b => b >= current * (isMotor ? 1.3 : 1.15)) || breaker;
          out.replaceChildren(renderKv([
            ['计算工作电流 (Ic)', current.toFixed(2) + ' A'],
            ['视在功率 (S)', (kw / pf).toFixed(2) + ' kVA（有功 ' + kw + ' kW · cosφ=' + pf + '）'],
            ['推荐断路器额定电流', breaker + ' A（按 ' + factor + '× 安全系数）'],
            ['脱扣曲线建议', curve],
            ['交流接触器建议', contactor + ' A（AC-3 级）'],
            ['热继电器整定范围', (current * 0.95).toFixed(1) + ' A ~ ' + (current * 1.15).toFixed(1) + ' A']
          ]));
        } else if (type === 'cable') {
          const phase = Number(form.phase.value);
          const isCu = form.material.value === 'cu';
          const kw = Number(form.kw.value);
          const len = Number(form.length.value);
          const pf = Number(form.pf.value);
          const u = phase === 3 ? 380 : 220;
          const rho = isCu ? 0.0175 : 0.0283;
          const current = phase === 3 ? (kw * 1000) / (Math.sqrt(3) * u * pf) : (kw * 1000) / (u * pf);
          const table = cuCableTable.map(([s, amp]) => [s, isCu ? amp : Math.round(amp * 0.78)]);
          const ampPick = table.find(([, amp]) => amp >= current * 1.15) || table[table.length - 1];
          let dropPick = table[table.length - 1];
          const rows = table.filter(([s]) => s >= Math.max(1.5, ampPick[0] * 0.5)).slice(0, 7).map(([s, amp]) => {
            const du = phase === 3 ? (Math.sqrt(3) * current * len * rho * pf) / s : (2 * current * len * rho * pf) / s;
            const pct = (du / u) * 100;
            const ok = amp >= current * 1.1 && pct <= 5;
            if (ok && dropPick === table[table.length - 1] && s < dropPick[0]) dropPick = [s, amp];
            return [s + ' mm²', amp + ' A', du.toFixed(2) + ' V', pct.toFixed(2) + '%', ok ? '符合规范' : (amp < current * 1.1 ? '载流不足' : '压降超 5%')];
          });
          const best = table.find(([s, amp]) => {
            const du = phase === 3 ? (Math.sqrt(3) * current * len * rho * pf) / s : (2 * current * len * rho * pf) / s;
            return amp >= current * 1.15 && (du / u) * 100 <= 5;
          }) || table[table.length - 1];
          const bestDu = phase === 3 ? (Math.sqrt(3) * current * len * rho * pf) / best[0] : (2 * current * len * rho * pf) / best[0];
          out.replaceChildren(
            renderKv([
              ['计算电流 / 距离', current.toFixed(2) + ' A · ' + len + ' m（' + (isCu ? '铜芯' : '铝芯') + ' ' + (phase === 3 ? '三相380V' : '单相220V') + '）'],
              ['推荐国标截面积', best[0] + ' mm²（允许载流 ' + best[1] + ' A）'],
              ['实算电压降 (ΔU)', bestDu.toFixed(2) + ' V（占比 ' + ((bestDu / u) * 100).toFixed(2) + '%，规范要求 ≤ 5%）']
            ]),
            renderTable(['国标截面', '参考载流量', '压降 (V)', '压降率', '合规评估'], rows)
          );
        } else if (type === 'ups') {
          const kw = Number(form.kw.value);
          const dc = Number(form.dc.value);
          const ah = Number(form.ah.value);
          const groups = Number(form.groups.value);
          const eff = Number(form.eff.value);
          const cells = Math.round(dc / 12);
          const dcCurrent = (kw * 1000) / (dc * eff);
          const totalAh = ah * groups;
          // Peukert-adjusted realistic lead-acid usable capacity factor (~0.75 at high C-rate, up to 0.9 at low C-rate)
          const cRate = dcCurrent / totalAh;
          const usableFactor = Math.max(0.55, Math.min(0.92, 0.92 - cRate * 0.25));
          const hoursFull = (totalAh * usableFactor) / dcCurrent;
          const minsFull = Math.round(hoursFull * 60);
          const minsHalf = Math.round(minsFull * 2.25);
          const recKva = Math.ceil((kw / 0.8) / 5) * 5;
          out.replaceChildren(renderKv([
            ['直流放电电流', dcCurrent.toFixed(1) + ' A（倍率 ' + cRate.toFixed(2) + 'C）'],
            ['电池总配置', cells + ' 节串联 × ' + groups + ' 组并联 = 共 ' + (cells * groups) + ' 节（12V ' + ah + 'Ah）'],
            ['满载预估后备时长', Math.floor(minsFull / 60) + ' 小时 ' + (minsFull % 60) + ' 分钟（约 ' + minsFull + ' 分钟）'],
            ['半载（50%）预估时长', Math.floor(minsHalf / 60) + ' 小时 ' + (minsHalf % 60) + ' 分钟（约 ' + minsHalf + ' 分钟）'],
            ['推荐 UPS 额定容量', '≥ ' + Math.max(recKva, Math.ceil(kw / 0.8)) + ' kVA（按 0.8 负载率留余量）']
          ]));
        } else if (type === 'cctv') {
          const cams = Number(form.cams.value);
          const mbps = Number(form.bitrate.value);
          const days = Number(form.days.value);
          const poew = Number(form.poew.value);
          const totalMbps = cams * mbps;
          const gbPerDay = (totalMbps * 86400) / 8 / 1024;
          const totalTbNet = (gbPerDay * days) / 1024;
          const rawTb = totalTbNet / 0.91;
          const disks8t = Math.ceil(rawTb / 8) + 1; // +1 for RAID5 parity
          const totalPoeW = cams * poew;
          const switchBudget = Math.ceil(totalPoeW * 1.25);
          out.replaceChildren(renderKv([
            ['总视频码率带宽', totalMbps + ' Mbps（约 ' + (totalMbps / 8).toFixed(1) + ' MB/s，建议上联千兆/万兆口）'],
            ['每日录像增量', gbPerDay.toFixed(1) + ' GB / 天'],
            [days + ' 天净存储 / 标称硬盘', totalTbNet.toFixed(2) + ' TB（净） → 需标称 ' + rawTb.toFixed(2) + ' TB（按 0.91 折算）'],
            ['8TB 企业监控盘（RAID5）', '需 ' + disks8t + ' 块（含 1 块校验盘，可用约 ' + ((disks8t - 1) * 8 * 0.91).toFixed(1) + ' TB）'],
            ['PoE 总功耗 / 交换机预算', totalPoeW.toFixed(0) + ' W → 建议选配 ≥ ' + switchBudget + ' W PoE+ 整机功率']
          ]));
        } else if (type === 'signal') {
          const sigType = form.type.value;
          const val = Number(form.val.value);
          const lo = Number(form.min.value);
          const hi = Number(form.max.value);
          const unit = (form.unit.value || '').trim();
          const [sMin, sMax, sUnit] = sigType === '4-20' ? [4, 20, 'mA'] : sigType === '0-10' ? [0, 10, 'V'] : [1, 5, 'V'];
          const ratio = (val - sMin) / (sMax - sMin);
          const eng = lo + ratio * (hi - lo);
          const s7 = Math.round(ratio * 27648);
          const mitsu = Math.round(ratio * 4000);
          const adc12 = Math.round(ratio * 4095);
          const status = val < sMin * 0.9 ? '⚠️ 低于量程下限（疑似传感器断线/掉电）' : val > sMax * 1.02 ? '⚠️ 超出量程上限（溢出告警）' : '正常量程内';
          out.replaceChildren(renderKv([
            ['换算工程量', eng.toFixed(4) + (unit ? ' ' + unit : '') + '（量程百分比 ' + (ratio * 100).toFixed(2) + '%）'],
            ['通道状态诊断', status],
            ['西门子 S7-1200/1500 码值', s7 + '（0 ~ 27648）'],
            ['三菱 FX/Q 系列码值', mitsu + '（0 ~ 4000）'],
            ['通用 12-bit ADC 码值', adc12 + '（0 ~ 4095）'],
            ['信号规格', sigType + ' ' + sUnit + ' → 对应 ' + lo + ' ~ ' + hi + ' ' + unit]
          ]));
        } else if (type === 'resistor') {
          const smdRes = decodeSmd(form.smd.value);
          const uIn = form.u.value !== '' ? Number(form.u.value) : null;
          const iIn = form.i.value !== '' ? Number(form.i.value) : null;
          const rIn = form.r.value !== '' ? Number(form.r.value) : (smdRes ? smdRes.val : null);
          let u = uIn, i = iIn, r = rIn;
          if (u != null && r != null && r > 0 && i == null) i = u / r;
          else if (u != null && i != null && i > 0 && r == null) r = u / i;
          else if (i != null && r != null && u == null) u = i * r;
          const p = (u != null && i != null) ? u * i : null;
          const rows = [];
          if (form.smd.value.trim()) {
            rows.push(['贴片电阻丝印 (' + form.smd.value.trim().toUpperCase() + ')', smdRes ? fmtOhm(smdRes.val) + '（' + smdRes.rule + '）' : '未能识别该丝印格式']);
          }
          if (u != null && i != null && r != null) {
            const pRec = p <= 0.125 ? '0805 (1/8W)' : p <= 0.25 ? '1206 / 1/4W 色环' : p <= 0.5 ? '1/2W 金属膜' : p <= 2 ? '2W~3W 氧化膜' : '≥ ' + Math.ceil(p * 2) + 'W 水泥/铝壳电阻';
            rows.push(
              ['电压 U', u.toFixed(3).replace(/\.?0+$/, '') + ' V'],
              ['电流 I', i >= 1 ? i.toFixed(3) + ' A' : (i * 1000).toFixed(2) + ' mA'],
              ['电阻 R', fmtOhm(r)],
              ['耗散功率 P', p >= 1 ? p.toFixed(3) + ' W' : (p * 1000).toFixed(2) + ' mW'],
              ['推荐电阻功率封装（2×余量）', pRec]
            );
          } else {
            rows.push(['欧姆定律提示', '请任意输入 U / I / R 中的两项进行求解']);
          }
          out.replaceChildren(renderKv(rows));
        } else if (type === 'motor') {
          const kw = Number(form.kw.value);
          const pf1 = Number(form.pf1.value);
          const pf2 = Number(form.pf2.value);
          const kva = Number(form.kva.value);
          const iRated = (kw * 1000) / (Math.sqrt(3) * 380 * pf1);
          const iDol = iRated * 6.5;
          const iYd = iDol / 3;
          const tan1 = Math.tan(Math.acos(pf1));
          const tan2 = Math.tan(Math.acos(pf2));
          const qc = Math.max(0, kw * (tan1 - tan2));
          const loadBefore = ((kw / pf1) / kva) * 100;
          const loadAfter = ((kw / pf2) / kva) * 100;
          out.replaceChildren(renderKv([
            ['380V 额定电流 (In)', iRated.toFixed(2) + ' A'],
            ['直接全压启动电流 (~6.5×)', iDol.toFixed(1) + ' A（建议 ≤15kW 使用）'],
            ['星三角降压启动电流 (~1/3)', iYd.toFixed(1) + ' A（启动转矩同步降为 1/3）'],
            ['需装无功补偿电容 (Qc)', qc.toFixed(1) + ' kVar（cosφ ' + pf1 + ' → ' + pf2 + '）'],
            ['变压器负载率变化 (' + kva + ' kVA)', loadBefore.toFixed(1) + '% → 补偿后 ' + loadAfter.toFixed(1) + '%（释放视在容量 ' + ((kw / pf1) - (kw / pf2)).toFixed(1) + ' kVA）']
          ]));
        } else if (type === 'solar') {
          out.replaceChildren(el('p', '正在调用 Open-Meteo 太阳能辐照 API 测算…', 'radar-note'));
          const city = form.city.value.trim();
          const kwp = Number(form.kwp.value);
          const pr = Number(form.pr.value);
          const geo = await fetchJson('https://geocoding-api.open-meteo.com/v1/search?name=' + encodeURIComponent(city) + '&count=1&language=zh&format=json');
          const loc = geo.results?.[0];
          if (!loc) throw Error('未找到城市：' + city);
          const sf = await fetchJson(
            'https://api.open-meteo.com/v1/forecast?latitude=' + loc.latitude + '&longitude=' + loc.longitude +
            '&daily=shortwave_radiation_sum,sunshine_duration,sunrise,sunset&timezone=auto'
          );
          const daily = sf.daily || {};
          let sumKwh = 0;
          const rows = (daily.time || []).map((t, i) => {
            const mj = Number(daily.shortwave_radiation_sum?.[i] || 0);
            const psh = mj / 3.6; // MJ/m² -> kWh/m² (Peak Sun Hours)
            const kwh = psh * kwp * pr;
            sumKwh += kwh;
            const sunH = (Number(daily.sunshine_duration?.[i] || 0) / 3600).toFixed(1);
            return [t, mj.toFixed(1) + ' MJ/m²', psh.toFixed(2) + ' h', sunH + ' h', kwh.toFixed(1) + ' kWh'];
          });
          out.replaceChildren(
            renderKv([
              ['测算地点', [loc.name, loc.admin1, loc.country].filter(Boolean).join(' · ')],
              ['装机容量 / 系统效率', kwp + ' kWp · PR = ' + (pr * 100).toFixed(0) + '%'],
              ['未来 7 天预计总发电量', sumKwh.toFixed(1) + ' kWh（日均 ' + (sumKwh / Math.max(1, rows.length)).toFixed(1) + ' kWh）'],
              ['预计 7 天 CO₂ 减排', (sumKwh * 0.5703).toFixed(1) + ' kg（按国家电网碳排因子 0.5703 kg/kWh）']
            ]),
            renderTable(['日期', '总太阳辐照', '满发等效时', '日照时长', '预计发电量'], rows)
          );
        }
      } catch (err) {
        out.replaceChildren(el('p', '计算或查询失败：' + (err.message || err), 'radar-error'));
      }
    }

    root.querySelectorAll('[data-elec-form]').forEach(form => {
      form.addEventListener('submit', e => { e.preventDefault(); runElec(form); });
      if (form.dataset.elecForm !== 'solar') runElec(form);
    });
  }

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
