(() => {
  'use strict';
  const wb = window.DosbatWB;
  if (!wb || wb.section !== 'probe') return;
  const { root, section, csvStore, copyStore, dlStore, el, renderTable, renderKv, downloadText, toCsv, copyText, cleanHost, cleanUrl, fetchJson, queryDoh } = wb;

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
          const retry=el('button','重新尝试','radar-action');
          retry.type='button';
          retry.onclick=()=>form.requestSubmit();
          out.append(retry);
        } finally {
          if (submit) submit.disabled = false;
        }
      });
    });
  }

})();
