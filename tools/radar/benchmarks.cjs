'use strict';
const { request, getJson, previous, save, run } = require('./shared.cjs');

const sweFallbackUrl = 'https://www.swebench.com/#verified';
const valsBase = 'https://www.vals.ai/benchmarks/';
const sweLiveUrl = 'https://swe-bench-live.github.io/';
const liveUrl = 'https://livebench.ai/';
const limit = 15;

const orgMap = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  google: 'Google DeepMind',
  deepseek: 'DeepSeek',
  grok: 'xAI',
  xai: 'xAI',
  zai: 'Z.ai',
  kimi: 'Moonshot AI',
  moonshot: 'Moonshot AI',
  alibaba: 'Alibaba',
  qwen: 'Alibaba',
  meta: 'Meta',
  minimax: 'MiniMax',
  mistral: 'Mistral AI',
  bytedance: 'ByteDance'
};

function parseIsoDate(raw) {
  if (!raw) return null;
  const parsed = Date.parse(raw + ' UTC');
  return Number.isFinite(parsed) ? new Date(parsed).toISOString().slice(0, 10) : null;
}

function modelKey(name) {
  return String(name || '').toLowerCase()
    .replace(/^claude\s+([\d.]+)\s+(opus|sonnet|haiku|fable)\b/, 'claude $2 $1')
    .replace(/\s*\([^)]*\)\s*/g, ' ')
    .replace(/[^a-z0-9]/g, '');
}

async function valsBoard(slug, hasHarness) {
  const url = valsBase + slug;
  const html = await (await request(url, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; dosbat-radar/1.0)' } })).text();
  const asOf = parseIsoDate(html.match(/As of\s+([A-Za-z]+\s+\d{1,2},\s+\d{4})/i)?.[1]);
  const firstTable = html.match(/<table[^>]*>[\s\S]*?<\/table>/i)?.[0] || html;
  const trs = [...firstTable.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].slice(1);
  const models = new Map();
  for (const tr of trs) {
    const modelSlug = tr[1].match(/href="\/models\/([^"]+)"/)?.[1] || '';
    if (!modelSlug) continue;
    const cells = [...tr[1].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/g)]
      .map(c => c[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
    if (cells.length < (hasHarness ? 4 : 3)) continue;
    const name = cells[1];
    const agent = hasHarness ? cells[2] : null;
    const scoreRaw = cells[hasHarness ? 3 : 2];
    const cost = cells[hasHarness ? 4 : 3] || null;
    const score = Number.parseFloat(String(scoreRaw).replace('%', ''));
    if (!name || !Number.isFinite(score)) continue;
    const key = modelKey(name);
    const prefix = modelSlug.split('_')[0]?.toLowerCase() || '';
    const org = orgMap[prefix] || prefix || '';
    const existing = models.get(key);
    if (!existing || score > existing.score) {
      models.set(key, {
        name,
        org,
        ...(agent ? { agent } : {}),
        ...(cost && /^\$/.test(cost) ? { cost } : {}),
        score,
        ...(asOf ? { date: asOf } : {})
      });
    }
  }
  const items = [...models.values()].sort((a, b) => b.score - a.score).slice(0, limit);
  if (items.length < 10) throw Error('Too few rows parsed from Vals.ai ' + slug);
  return { url, ...(asOf ? { release: asOf } : {}), items };
}

async function sweVerifiedLegacy() {
  const raw = await getJson('https://raw.githubusercontent.com/SWE-bench/swe-bench.github.io/master/data/leaderboards.json');
  const results = raw.leaderboards.find(board => board.name === 'Verified').results;
  const models = new Map();
  for (const row of results.sort((a, b) => b.resolved - a.resolved || b.date.localeCompare(a.date))) {
    const name = row.model_display?.trim();
    if (!name || /^(multiple|unknown|n\/a|undisclosed)$/i.test(name) || !Number.isFinite(row.resolved) || row.warning) continue;
    const key = modelKey(name);
    if (!models.has(key)) models.set(key, { name, org: row.model_org, agent: row.agent, score: row.resolved, date: row.date });
  }
  return { url: sweFallbackUrl, items: [...models.values()].slice(0, limit) };
}

async function verified() {
  try {
    return await valsBoard('swebench', true);
  } catch (err) {
    console.warn('vals swebench failed, falling back to swebench.com:', err.message);
    return sweVerifiedLegacy();
  }
}

async function sweLive() {
  const txt = await (await request(sweLiveUrl + 'reports-0605.jsonl')).text();
  const rows = txt.trim().split(/\r?\n/).map(line => JSON.parse(line)).filter(r => r.set === 'lite' && Number.isFinite(r.resolved) && Number.isFinite(r.total) && r.total > 0);
  const models = new Map();
  let latestDate = '';
  for (const row of rows) {
    if (row.date && row.date > latestDate) latestDate = row.date;
    const score = (row.resolved / row.total) * 100;
    const parts = String(row.name || '').split(/\s*\+\s*/);
    const agent = parts.length > 1 ? parts[0].trim() : 'SWE-bench-Live';
    const name = parts.length > 1 ? parts.slice(1).join(' + ').trim() : String(row.name || '').trim();
    if (!name) continue;
    const key = modelKey(name);
    const existing = models.get(key);
    if (!existing || score > existing.score || (score === existing.score && String(row.date || '') > String(existing.date || ''))) {
      models.set(key, { name, org: '', agent, score: Number(score.toFixed(2)), date: row.date || null, detail: row.resolved + '/' + row.total });
    }
  }
  const items = [...models.values()].sort((a, b) => b.score - a.score || String(b.date || '').localeCompare(String(a.date || ''))).slice(0, limit);
  if (items.length < 6) throw Error('Too few rows parsed from SWE-bench-Live');
  return { url: sweLiveUrl, ...(latestDate ? { release: latestDate } : {}), items };
}

async function liveBench() {
  const home = await (await request(liveUrl)).text();
  const bundle = home.match(/src="([^"]*\/static\/js\/main\.[\w.-]+\.js)"/)?.[1];
  if (!bundle) throw Error('LiveBench bundle not found');
  const script = await (await request(new URL(bundle, liveUrl))).text();
  const releases = [...script.matchAll(/\[((?:"20\d{6}",)*"20\d{6}")\]/g)]
    .flatMap(match => JSON.parse('[' + match[1] + ']')).sort();
  const release = releases.at(-1);
  if (!release) throw Error('LiveBench release not found');
  const base = new URL('data/' + release + '/', liveUrl);
  const [csv, categories] = await Promise.all([
    request(new URL('table.csv', base)).then(response => response.text()),
    getJson(new URL('categories.json', base)),
  ]);
  // This official CSV contains unquoted numeric cells and model identifiers.
  const [columns, ...lines] = csv.trim().split(/\r?\n/).map(line => line.split(','));
  if (columns[0] !== 'model' || !columns.includes('coding')) throw Error('Unexpected LiveBench columns');
  const weights = categories._overall_weights || {};
  const suites = Object.entries(categories).filter(([, keys]) => Array.isArray(keys) && keys.length);
  if (suites.some(([, keys]) => keys.some(key => !columns.includes(key)))) throw Error('LiveBench suite columns changed');
  const items = lines.filter(line => line[0]).map(line => {
    const cell = key => {
      const value = line[columns.indexOf(key)]?.trim();
      return value && Number.isFinite(Number(value)) ? Number(value) : null;
    };
    let sum = 0;
    let weight = 0;
    for (const [suite, keys] of suites) {
      const scores = keys.map(cell).filter(value => value !== null);
      if (!scores.length) continue;
      const w = weights[suite] ?? 1;
      sum += scores.reduce((total, score) => total + score, 0) / scores.length * w;
      weight += w;
    }
    return { name: line[0], score: weight ? sum / weight : null, coding: cell('coding') };
  }).filter(row => row.score !== null);
  return { url: liveUrl + '#/release/' + release.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3'), release, items: items.sort((a, b) => b.score - a.score).slice(0, limit) };
}

run(async () => {
  const old = await previous('benchmarks.json');
  const feeds = {
    swe: verified,
    terminal: () => valsBoard('terminal-bench-4', true),
    vals: () => valsBoard('vals_index', false),
    swelive: sweLive,
    live: liveBench
  };
  const results = await Promise.allSettled(Object.values(feeds).map(collect => collect().then(board => {
    if (board.items.length < 6) throw Error('Fewer than 6 ranked models');
    return board;
  })));
  const next = { ...old };
  let collected = 0;
  Object.keys(feeds).forEach((key, index) => {
    const result = results[index];
    if (result.status === 'fulfilled') {
      next[key] = { ...result.value, at: new Date().toISOString() };
      collected++;
    } else console.warn(key + ': ' + result.reason.message);
  });
  if (!collected) throw Error('All benchmark feeds failed');
  await save('benchmarks.json', { ...next, at: new Date().toISOString() });
});
