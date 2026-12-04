const { getJson, previous, save, run } = require('./shared.cjs');

const products = {
  ubuntu:'Ubuntu', debian:'Debian', 'rocky-linux':'Rocky Linux', 'windows-server':'Windows Server',
  mysql:'MySQL', nginx:'Nginx', python:'Python', nodejs:'Node.js'
};
const date = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
async function main() {
  const prior = await previous('eol.json');
  const at = new Date().toISOString();
  const results = await Promise.allSettled(Object.entries(products).map(async ([id,name]) => {
    const url = 'https://endoflife.date/' + id;
    const { result } = await getJson('https://endoflife.date/api/v1/products/' + id + '/');
    if (!result?.releases?.length) throw Error('No release cycles for ' + id);
    return { id,name,url,source:result.links?.html || url,checkedAt:at,releases:result.releases.map(row => ({
      version:row.name, label:row.label, released:date(row.releaseDate),
      activeUntil:date(row.eoasFrom), eol:date(row.eolFrom), extendedUntil:date(row.eoesFrom),
      ended:row.isEol === true, lts:row.isLts === true,
      latest:row.latest?.link || null
    })) };
  }));
  if (!results.some(row => row.status === 'fulfilled')) throw Error('No lifecycle data verified');
  const ids=Object.keys(products);
  const items=results.flatMap((row,i) => {
    if(row.status === 'fulfilled') return [row.value];
    console.warn(ids[i]+': lifecycle feed unavailable');
    return prior.items?.filter(item => item.id === ids[i]) || [];
  });
  await save('eol.json',{ at,items });
}
if (require.main===module) run(main);
