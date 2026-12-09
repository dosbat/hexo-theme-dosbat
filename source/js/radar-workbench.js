(() => {
  'use strict';
  const root = document.querySelector('.radar');
  if (!root) return;
  const section = root.dataset.radarKey;
  if (section !== 'probe' && section !== 'dev') return;

  const csvStore = new Map();
  const copyStore = new Map();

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
        if (cell instanceof Node) td.append(cell);
        else td.textContent = cell == null || cell === '' ? '—' : String(cell);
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
    return fetchJson('https://cloudflare-dns.com/dns-query?name=' + encodeURIComponent(host) + '&type=' + encodeURIComponent(rrType), {
      headers: { Accept: 'application/dns-json' }
    });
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

  // ==================== PROBE WORKBENCH ====================
  if (section === 'probe') {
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
        if (csvBtn) csvBtn.hidden = true;
        if (copyBtn) copyBtn.hidden = true;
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
              request: { path: u.pathname || '/', query: u.search.replace(/^\?/, ''), method: 'HEAD' }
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
          } else if (type === 'source') {
            const u = new URL(cleanUrl(form.target.value));
            const m = await runGlobalping('http', u.hostname, ['SG'], {
              protocol: u.protocol === 'http:' ? 'HTTP' : 'HTTPS',
              request: { path: u.pathname || '/', query: u.search.replace(/^\?/, ''), method: 'GET' }
            });
            const body = m.results?.[0]?.result?.rawBody || m.results?.[0]?.result?.rawOutput || '';
            if (!body) throw Error('未能获取到页面源码');
            copyStore.set('source', body);
            if (copyBtn) copyBtn.hidden = false;
            const pre = el('pre', null, 'wb-code wb-code-tall');
            pre.append(el('code', body.slice(0, 60000) + (body.length > 60000 ? '\n\n/* 源码超过 60KB，已截断预览，点击“复制源码”可获取完整内容 */' : '')));
            out.replaceChildren(el('p', '已获取 ' + body.length.toLocaleString('zh-CN') + ' 字符。', 'radar-note'), pre);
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
})();
