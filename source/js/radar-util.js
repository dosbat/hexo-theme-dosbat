(() => {
  'use strict';
  const wb = window.DosbatWB;
  if (!wb || wb.section !== 'util') return;
  const { root, section, csvStore, copyStore, dlStore, el, renderTable, renderKv, downloadText, toCsv, copyText, cleanHost, cleanUrl, fetchJson, queryDoh } = wb;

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
          const retry=el('button','重新尝试','radar-action');
          retry.type='button';
          retry.onclick=()=>form.requestSubmit();
          out.append(retry);
        }
      });
    });
  }

})();
