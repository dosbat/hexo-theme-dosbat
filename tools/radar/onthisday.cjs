'use strict';
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../../source/data/radar');
const output = path.resolve(process.argv[2] || path.join(root, 'onthisday.json'));
const seed = path.join(root, 'onthisday.json');

function stripHtml(str) {
  return String(str || '')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function parseYear(raw) {
  const s = String(raw || '').trim();
  const m = s.match(/(-?\d+)/);
  return m ? Number(m[1]) : 0;
}

function formatYear(y) {
  if (!Number.isFinite(y) || y === 0) return '—';
  return y < 0 ? '前' + Math.abs(y) : String(y);
}

function shanghaiDate(offsetDays = 0) {
  const now = new Date(Date.now() + offsetDays * 86400000);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(now);
  const get = t => parts.find(p => p.type === t)?.value || '';
  return { y: Number(get('year')), m: get('month'), d: get('day'), key: get('month') + '-' + get('day') };
}

async function fetchJson(url, headers = {}) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 Dosbat OnThisDay/1.0 (https://dosbat.com)', ...headers },
    signal: AbortSignal.timeout(12000)
  });
  if (!res.ok) throw Error('HTTP ' + res.status);
  return res.json();
}

async function fetchBaiduMonth(mm) {
  const data = await fetchJson(`https://baike.baidu.com/cms/home/eventsOnHistory/${mm}.json`);
  return data?.[mm] || {};
}

function trimDesc(str, max = 72) {
  const clean = stripHtml(str);
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max);
  const stop = Math.max(cut.lastIndexOf('。'), cut.lastIndexOf('；'));
  if (stop >= 28) return cut.slice(0, stop + 1);
  return cut.replace(/[，、：,\s·]+$/, '') + '…';
}

function normalizeBaiduDay(list) {
  const events = [], births = [], deaths = [];
  for (const item of Array.isArray(list) ? list : []) {
    const yearNum = parseYear(item.year);
    const title = stripHtml(item.title);
    const desc = trimDesc(item.desc, 72);
    const url = typeof item.link === 'string' && /^https?:\/\//i.test(item.link) ? item.link : '';
    if (!title) continue;
    const row = { year: formatYear(yearNum), y: yearNum, title, desc, url };
    if (item.type === 'birth') births.push(row);
    else if (item.type === 'death') deaths.push(row);
    else events.push(row);
  }
  const sortDesc = arr => arr.sort((a, b) => b.y - a.y).map(({ y, ...rest }) => rest);
  return {
    events: sortDesc(events).slice(0, 8),
    births: sortDesc(births).slice(0, 8),
    deaths: sortDesc(deaths).slice(0, 8)
  };
}

function scoreWiki(item) {
  const p = item.pages?.[0];
  return (item.pages?.length || 0) * 30 + (p?.extract?.length || 0) + (p?.thumbnail ? 120 : 0) + (item.year < 1990 ? 50 : 0);
}

function mapWikiList(arr, limit = 8) {
  return [...(Array.isArray(arr) ? arr : [])]
    .filter(x => x && x.text && Number.isFinite(Number(x.year)))
    .sort((a, b) => scoreWiki(b) - scoreWiki(a))
    .slice(0, limit)
    .sort((a, b) => Number(b.year) - Number(a.year))
    .map(x => {
      const p = x.pages?.[0];
      const text = stripHtml(x.text).replace(/（圖）/g, '').replace(/\(圖\)/g, '').trim();
      const desc = p?.description ? stripHtml(p.description).slice(0, 72) : '';
      const url = p?.content_urls?.desktop?.page || '';
      return { year: formatYear(Number(x.year)), title: text, desc, url };
    });
}

async function fetchWikiDay(mm, dd) {
  const data = await fetchJson(
    `https://api.wikimedia.org/feed/v1/wikipedia/zh/onthisday/all/${mm}/${dd}`,
    { 'Accept-Language': 'zh-CN,zh;q=0.9' }
  );
  const selected = mapWikiList(data.selected, 5);
  const moreEvents = mapWikiList(data.events, 8).filter(e => !selected.some(s => s.year === e.year && s.title.slice(0, 10) === e.title.slice(0, 10)));
  return {
    events: [...selected, ...moreEvents].slice(0, 8),
    births: mapWikiList(data.births, 8),
    deaths: mapWikiList(data.deaths, 8)
  };
}

(async () => {
  const prev = fs.existsSync(seed) ? JSON.parse(fs.readFileSync(seed, 'utf8')) : { days: {} };
  const targets = [];
  for (let off = -7; off <= 7; off++) targets.push(shanghaiDate(off));
  const months = [...new Set(targets.map(t => t.m))];
  const baiduCache = new Map();
  let sourceName = '百度百科';

  for (const mm of months) {
    try {
      baiduCache.set(mm, await fetchBaiduMonth(mm));
    } catch {
      baiduCache.set(mm, null);
    }
  }

  const days = {};
  let freshCount = 0;
  for (const t of targets) {
    const baiduMonth = baiduCache.get(t.m);
    const baiduRaw = baiduMonth?.[t.m + t.d];
    let entry = baiduRaw ? normalizeBaiduDay(baiduRaw) : null;

    // Supplement or fallback via Wikimedia when Baidu data is missing or sparse
    if (!entry || (entry.events.length + entry.births.length + entry.deaths.length) < 4) {
      try {
        const wiki = await fetchWikiDay(t.m, t.d);
        if (!entry) {
          entry = wiki;
          sourceName = '维基百科';
        } else {
          if (entry.events.length < 3) entry.events = [...entry.events, ...wiki.events].slice(0, 8);
          if (entry.births.length < 2) entry.births = [...entry.births, ...wiki.births].slice(0, 8);
          if (entry.deaths.length < 2) entry.deaths = [...entry.deaths, ...wiki.deaths].slice(0, 8);
          sourceName = '百度百科 / 维基百科';
        }
      } catch {}
    }

    if (entry && (entry.events.length || entry.births.length || entry.deaths.length)) {
      days[t.key] = entry;
      freshCount++;
    } else if (prev.days?.[t.key]) {
      days[t.key] = prev.days[t.key];
    }
  }

  if (!Object.keys(days).length) {
    throw Error('No onthisday data collected');
  }

  const payload = {
    at: new Date().toISOString(),
    source: sourceName,
    days
  };
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, JSON.stringify(payload), 'utf8');
  console.log(`onthisday: wrote ${Object.keys(days).length} days (${freshCount} fresh, source=${sourceName}) -> ${output}`);
})().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
