const { request, previous, save, run } = require('./shared.cjs');
const root = 'https://learn.microsoft.com/en-us/windows/release-health/';
const products = {
  client: { path: 'windows11-release-information', pattern: /Version (26H2|26H1|25H2|24H2) \(OS build \d+\)/, prefix: 'Windows 11 ' },
  server: { path: 'windows-server-release-info', pattern: /Windows Server (2025|2022|2019|2016) \(OS build \d+\)/, prefix: 'Windows Server ' },
};

async function collect({ path, pattern, prefix }) {
  const source = root + path;
  const html = await (await request(source)).text();
  const items = new Map();
  // Release-history tables follow the version heading. Later Hotpatch tables use a different date format.
  let version;
  for (const match of html.matchAll(/<strong>([^<]+)<\/strong>|<table\b[^>]*>([\s\S]*?)<\/table>/gi)) {
    if (match[1]) {
      version = match[1].match(pattern)?.[1] || version;
      continue;
    }
    if (!version || items.has(version)) continue;
    const rows = [...match[2].matchAll(/<tr>\s*<td>[^<]*(?:<span>[^<]*<\/span>[^<]*)?<\/td>\s*<td>(\d{4}-\d{2} B)<\/td>\s*<td>(\d{4}-\d{2}-\d{2})<\/td>\s*<td>(\d+\.\d+)<\/td>\s*<td><a href="https:\/\/support\.microsoft\.com\/help\/\d+"[^>]*>(KB\d+)<\/a>/gi)];
    rows.sort((a, b) => b[2].localeCompare(a[2]));
    const row = rows[0];
    if (!row) continue;
    items.set(version, { name: prefix + version, version, date: row[2], build: row[3], kb: row[4],
      url: 'https://support.microsoft.com/help/' + row[4].slice(2),
      health: ['2019','2016'].includes(version) ? source
        : root + (prefix.includes('Server') ? 'status-windows-server-' : 'status-windows-11-') + version.toLowerCase() });
  }
  if (!items.size) throw Error('No Windows B updates found in ' + path);
  return [...items.values()];
}

async function knownIssues(url) {
  const html = await (await request(url)).text();
  const sections = html.matchAll(/<(h[23])\b[^>]*>\s*Known issues in this update\s*<\/\1>([\s\S]*?)(?=<h[23]\b|$)/gi);
  return [...new Set([...sections].flatMap(section => [...section[2].matchAll(/<summary\b[^>]*>([\s\S]*?)<\/summary>/gi)]
    .map(match => match[1].replace(/<[^>]*>/g, ' ').replace(/&(?:nbsp|amp|quot|#39);/g,
      entity => ({'&nbsp;':' ','&amp;':'&','&quot;':'"','&#39;':"'"})[entity]).replace(/\s+/g, ' ').trim())
    .filter(Boolean)))];
}

run(async () => {
  const old = await previous('patches.json');
  const results = await Promise.allSettled(Object.values(products).map(collect));
  const data = { ...old };
  let collected = 0;
  Object.keys(products).forEach((key, index) => {
    const result = results[index];
    if (result.status === 'fulfilled') {
      data[key] = { items: result.value, at: new Date().toISOString() };
      collected++;
    } else console.warn(key + ': ' + result.reason.message);
  });
  if (!collected) throw Error('Windows release feeds failed');
  const items = [...(data.client?.items || []), ...(data.server?.items || [])];
  const oldItems = [...(old.client?.items || []), ...(old.server?.items || [])];
  const references = new Map();
  for (const item of items) {
    if (!references.has(item.kb)) references.set(item.kb, knownIssues(item.url).catch(error => {
      console.warn(item.kb + ': ' + error.message);
      return oldItems.find(oldItem => oldItem.kb === item.kb)?.issues;
    }));
  }
  await Promise.all(items.map(async item => {
    item.issues = await references.get(item.kb);
  }));
  await save('patches.json', { ...data, at: new Date().toISOString() });
});
