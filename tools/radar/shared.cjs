const fs = require('node:fs/promises');
const path = require('node:path');

const output = path.resolve(__dirname, '../../source/data/radar');
async function request(url, options) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(12000) });
  if (!response.ok) throw Error('HTTP ' + response.status + ' from ' + new URL(url).hostname);
  return response;
}
async function getJson(url, options) { return (await request(url, options)).json(); }
async function previous(file) {
  try { return JSON.parse(await fs.readFile(path.join(output, file), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return {}; throw error; }
}
async function save(file, data) {
  await fs.mkdir(output, { recursive: true });
  const target = path.join(output, file);
  const temporary = target + '.' + process.pid + '.tmp';
  await fs.writeFile(temporary, JSON.stringify(data) + '\n');
  await fs.rename(temporary, target);
  console.log('Updated ' + file);
}
async function exchange() {
  const data = await getJson('https://open.er-api.com/v6/latest/USD');
  if (data.result !== 'success' || data.base_code !== 'USD' || !(data.rates?.CNY > 0)) throw Error('Invalid FX rates');
  return { rates: data.rates, at: new Date(data.time_last_update_unix * 1000).toISOString() };
}
function run(main) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
module.exports = { request, getJson, previous, save, exchange, run };
