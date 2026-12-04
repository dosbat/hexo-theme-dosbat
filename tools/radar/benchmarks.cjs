const { request, getJson, previous, save, run } = require('./shared.cjs');

const sweUrl = 'https://www.swebench.com/#verified';
const liveUrl = 'https://livebench.ai/';
const limit = 15;

async function verified() {
  const raw = await getJson('https://raw.githubusercontent.com/SWE-bench/swe-bench.github.io/master/data/leaderboards.json');
  const results = raw.leaderboards.find(board => board.name === 'Verified').results;
  const models = new Map();
  for (const row of results.sort((a, b) => b.resolved - a.resolved || b.date.localeCompare(a.date))) {
    const name = row.model_display?.trim();
    if (!name || /^(multiple|unknown|n\/a|undisclosed)$/i.test(name) || !Number.isFinite(row.resolved) || row.warning) continue;
    const key = name.toLowerCase()
      .replace(/^claude\s+([\d.]+)\s+(opus|sonnet|haiku)\b/, 'claude $2 $1')
      .replace(/[^a-z0-9]/g, '');
    if (!models.has(key)) models.set(key, { name, org: row.model_org, agent: row.agent, score: row.resolved, date: row.date });
  }
  return { url: sweUrl, items: [...models.values()].slice(0, limit) };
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
  const feeds = { swe: verified, live: liveBench };
  const results = await Promise.allSettled(Object.values(feeds).map(collect => collect().then(board => {
    if (board.items.length < limit) throw Error('Fewer than 15 ranked models');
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
  if (!collected) throw Error('Both benchmark feeds failed');
  await save('benchmarks.json', { ...next, at: new Date().toISOString() });
});
