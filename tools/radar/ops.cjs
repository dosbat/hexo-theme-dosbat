const { getJson, previous, save, run } = require('./shared.cjs');

const tools = [
  ['Docker Engine','moby/moby'], ['Nginx','nginx/nginx'], ['Ollama','ollama/ollama'],
  ['OpenWrt','openwrt/openwrt'], ['VS Code','microsoft/vscode']
];
const kev = 'https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json';
const catalog = 'https://www.cisa.gov/known-exploited-vulnerabilities-catalog';
const headers = { Accept: 'application/vnd.github+json' };
if (process.env.GITHUB_TOKEN) headers.Authorization = 'Bearer ' + process.env.GITHUB_TOKEN;

async function readKev() {
  const data = await getJson(kev);
  if (!Array.isArray(data.vulnerabilities) || !data.vulnerabilities.length) throw Error('Empty KEV catalog');
  return data.vulnerabilities.filter(item => /^CVE-\d{4}-\d{4,}$/.test(item.cveID))
    .sort((a,b) => b.dateAdded.localeCompare(a.dateAdded)).slice(0,15)
    .map(item => ({ id:item.cveID, vendor:item.vendorProject, product:item.product, name:item.vulnerabilityName,
      added:item.dateAdded, due:item.dueDate, url:catalog + '?search_api_fulltext=' + encodeURIComponent(item.cveID) }));
}
async function release(name, repo) {
  const api = 'https://api.github.com/repos/' + repo;
  let result;
  try { result = await getJson(api + '/releases/latest', { headers }); }
  catch (error) {
    if (error.message !== 'HTTP 404 from api.github.com') throw error;
    // Some projects promote source tags without creating GitHub Release objects.
    const tags = await getJson(api + '/tags?per_page=30', { headers });
    const tag = tags.find(item => /^(?:nginx-|v)?\d+(?:\.\d+){1,3}$/.test(item.name));
    if (!tag) throw Error('No stable release or tag');
    const commit = await getJson(api + '/commits/' + encodeURIComponent(tag.commit.sha), { headers });
    return { name, repo, version:tag.name, at:commit.commit?.committer?.date || null, kind:'tag',
      url:'https://github.com/' + repo + '/releases/tag/' + encodeURIComponent(tag.name) };
  }
  if (!result.tag_name || !result.published_at) throw Error('Incomplete release');
  return { name, repo, version:result.tag_name, at:result.published_at, kind:'release',
    url:'https://github.com/' + repo + '/releases/tag/' + encodeURIComponent(result.tag_name) };
}
async function main() {
  const old = await previous('ops.json');
  const at = new Date().toISOString();
  const [catalogResult, ...releases] = await Promise.allSettled([readKev(), ...tools.map(item => release(...item))]);
  if (catalogResult.status === 'rejected' && !releases.some(item => item.status === 'fulfilled')) {
    throw Error('KEV and all release feeds are unavailable; keeping the previous snapshot');
  }
  const kevItems = catalogResult.status === 'fulfilled' ? catalogResult.value : old.kev || [];
  const kevAt = catalogResult.status === 'fulfilled' ? at : old.kevAt || null;
  const missing = [];
  const versions = releases.flatMap((result,index) => {
    if (result.status === 'fulfilled') return [{ ...result.value, checkedAt:at }];
    const repo = tools[index][1];
    missing.push(repo);
    return old.versions?.filter(item => item.repo === repo) || [];
  });
  await save('ops.json', { at, kevAt, kevStale:catalogResult.status === 'rejected', missing, kev:kevItems, versions });
}
run(main);
