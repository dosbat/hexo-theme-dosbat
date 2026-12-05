const { request, getJson, previous, save, run } = require('./shared.cjs');

const amount = text => [...text.matchAll(/\$([\d,]+\.\d{2})/g)].map(match=>Number(match[1].replace(/,/g,'')));
const quote = (register,renew,at) => Number.isFinite(register) && Number.isFinite(renew) && register>0 && renew>0
  ? {register,renew,at} : null;

async function porkbun(registrar,suffixes) {
  const data = await getJson('https://api.porkbun.com/api/json/v3/pricing/get');
  const at = new Date().toISOString();
  return Object.fromEntries(suffixes.map(tld=>{
    const price = data.pricing?.[tld];
    return [tld,quote(Number(price?.registration),Number(price?.renewal),at)];
  }));
}

async function cloudflare(registrar,suffixes) {
  const html = await (await request(registrar.url)).text();
  const at = new Date().toISOString();
  const rows = [...html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map(row=>
    [...row[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)].map(cell=>cell[1].replace(/<[^>]*>/g,'').trim()));
  return Object.fromEntries(suffixes.map(tld=>{
    const row = rows.find(row=>row[0]==='.'+tld || row[0]===tld);
    return [tld,row ? quote(amount(row[1]).at(-1),amount(row[2]).at(-1),at) : null];
  }));
}

run(async()=>{
  const snapshot = await previous('domains.json');
  const sources = {pb:porkbun,cf:cloudflare};
  if (!snapshot.registrars?.length) throw Error('Missing registrar seed');
  const results = await Promise.allSettled(snapshot.registrars.filter(item=>sources[item.id]).map(async item=>{
    const values = await sources[item.id](item,snapshot.suffixes);
    let updated = 0;
    for (const [tld,value] of Object.entries(values)) {
      if (!value) continue;
      const existing = item.quotes[tld] || {};
      const {register,renew,at} = value;
      // The public endpoints can return an advertised offer in the registration field.
      const canVerifyRegular = register === renew;
      const promotions = (existing.promotions || []).filter(offer => !offer.observed);
      if (!canVerifyRegular) promotions.push({
        amount:register,years:1,terms:'首注展示价，普通价待核',observed:true
      });
      item.quotes[tld] = {
        ...existing, register:canVerifyRegular ? register : null, renew, at,
        minYears:tld==='ai'?2:1, registerYears:1, renewYears:1, promotions
      };
      updated++;
    }
    if (!updated) throw Error('No usable public prices from ' + item.name);
  }));
  results.filter(result=>result.status==='rejected').forEach(result=>console.warn(result.reason.message));
  if (results.every(result=>result.status==='rejected')) throw Error('Keeping the existing domain snapshot');
  await save('domains.json',{...snapshot,at:new Date().toISOString()});
});
