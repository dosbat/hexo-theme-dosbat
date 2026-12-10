'use strict';
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname,'../../source/data/radar');
const output = path.resolve(process.argv[2] || path.join(root,'briefing.json'));
const seed = path.join(root,'briefing.json');
const api = 'https://api.dosbat.com/api/';
const coins = {
  BTC:'bitcoin', ETH:'ethereum', SOL:'solana', BNB:'binancecoin', XRP:'ripple',
  DOGE:'dogecoin', ADA:'cardano', TRX:'tron', TON:'the-open-network', SUI:'sui', USDT:'tether', USDC:'usd-coin', PAXG:'pax-gold'
};
const regionalAssets = { nasdaq:'^IXIC', sp500:'^GSPC', wti:'CL=F', sse:'000001.SS' };
const read = file=>JSON.parse(fs.readFileSync(file,'utf8'));
const number = value=>value != null && value !== '' && Number.isFinite(Number(value)) ? Number(value) : null;

async function get(url) {
  const response = await fetch(url,{headers:{'User-Agent':'Mozilla/5.0 Dosbat public briefing'},signal:AbortSignal.timeout(12000)});
  if (!response.ok) throw Error('HTTP '+response.status+' '+new URL(url).hostname);
  return response.json();
}
function iso(timestamp) {
  const value=number(timestamp);
  return value !== null && value>0 ? new Date(value*1000).toISOString() : null;
}
function mergeFresh(current, previous, keys) {
  const result = {...current};
  for(const key of keys) if(result[key] == null && previous?.[key] != null) result[key]=previous[key];
  return result;
}
async function rate(symbol) {
  const file='/v1/currencies/'+symbol+'.json';
  const response=await get('https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest'+file)
    .catch(()=>get('https://latest.currency-api.pages.dev'+file));
  if(!number(response[symbol]?.cny)) throw Error('Invalid '+symbol+' rate');
  return {usd:number(response[symbol].usd),cny:number(response[symbol].cny),date:response.date};
}
async function marketCoin() {
  const query=new URLSearchParams({ids:Object.values(coins).join(','),vs_currencies:'usd,cny',include_24hr_change:'true',include_last_updated_at:'true'});
  try {
    const data=await get('https://api.coingecko.com/api/v3/simple/price?'+query);
    const items=Object.entries(coins).flatMap(([symbol,id])=>{
      const row=data[id];
      return number(row?.usd) !== null ? [{symbol,usd:number(row.usd),cny:number(row.cny),change:number(row.usd_24h_change),date:iso(row.last_updated_at),source:'CoinGecko'}] : [];
    });
    if(items.length) return items;
  } catch {}
  const requested=Object.keys(coins).filter(symbol=>symbol!=='USDT').map(symbol=>symbol+'USDT');
  const alternatives=await Promise.allSettled([
    get('https://api.binance.com/api/v3/ticker/24hr?symbols='+encodeURIComponent(JSON.stringify(requested))),
    get('https://api.coinlore.net/api/tickers/?start=0&limit=100')
  ]);
  const binance=Array.isArray(alternatives[0].value) ? alternatives[0].value : [];
  const lore=Array.isArray(alternatives[1].value?.data) ? alternatives[1].value.data : [];
  const items=Object.keys(coins).flatMap(symbol=>{
    const dollar=lore.find(row=>row.symbol===symbol);
    const pair=binance.find(row=>row.symbol===symbol+'USDT');
    if(number(dollar?.price_usd)!==null) return [{symbol,usd:number(dollar.price_usd),change:number(dollar.percent_change_24h),source:'CoinLore'}];
    return number(pair?.lastPrice)!==null ? [{symbol,usdt:number(pair.lastPrice),change:number(pair.priceChangePercent),date:iso(pair.closeTime/1000),source:'Binance'}] : [];
  });
  if(!items.length) throw Error('Crypto feeds unavailable');
  return items;
}
async function chart(symbol) {
  const result=await get('https://query1.finance.yahoo.com/v8/finance/chart/'+encodeURIComponent(symbol)+'?interval=1d&range=5d');
  const item=result.chart?.result?.[0];
  const price=number(item?.meta?.regularMarketPrice);
  if(price===null) throw Error('No quotation for '+symbol);
  const samples=item.timestamp || [];
  const regular=item.meta.regularMarketTime;
  const closes=item.indicators?.quote?.[0]?.close || [];
  const prior=number(closes[samples.findLastIndex(time=>time<regular-20*3600)]);
  return {price,date:iso(regular),currency:item.meta.currency,change:prior ? (price/prior-1)*100 : null,source:'Yahoo Finance'};
}
async function fear() {
  const data=(await get('https://api.alternative.me/fng/?limit=1')).data?.[0];
  const score=number(data?.value);
  if(score===null || score<0 || score>100) throw Error('Invalid sentiment index');
  return {score,date:iso(data.timestamp),source:'Alternative.me'};
}
async function kev() {
  const rows=(await get('https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json')).vulnerabilities;
  if(!Array.isArray(rows)) throw Error('Invalid CISA feed');
  return rows.sort((a,b)=>b.dateAdded.localeCompare(a.dateAdded)).slice(0,5).map(row=>({
    id:row.cveID, vendor:row.vendorProject, product:row.product, added:row.dateAdded, due:row.dueDate
  }));
}
async function kernel() {
  const data=await get('https://www.kernel.org/releases.json');
  if (!Array.isArray(data.releases)) throw Error('Invalid Kernel.org feed');
  return ['mainline','stable','longterm'].flatMap(kind=>{
    const row=data.releases.find(item=>item.moniker===kind && !item.iseol);
    return row ? [{kind,version:row.version,date:row.released?.isodate}] : [];
  });
}
async function daily60s() {
  const endpoints = ['https://60s.viki.moe/v2/60s', 'https://60s.b23.run/v2/60s'];
  let lastErr;
  for (const url of endpoints) {
    try {
      const res = await get(url);
      const d = res?.data;
      if (!Array.isArray(d?.news) || !d.news.length) throw Error('Empty 60s news list');
      return {
        date: d.date || '',
        week: d.day_of_week || '',
        lunar: d.lunar_date || '',
        news: d.news.slice(0, 15).map(item => String(item).trim()).filter(Boolean),
        tip: d.tip || '',
        updated: d.updated || '',
        source: url
      };
    } catch (err) { lastErr = err; }
  }
  throw lastErr || Error('60s news API unavailable');
}
async function main() {
  const previous=await get('https://dosbat.com/data/radar/briefing.json').catch(()=>fs.existsSync(seed)?read(seed):{});
  const tasks={ briefing:()=>get(api+'briefing'), lifecycle:()=>get(api+'lifecycle-news'), status:()=>get(api+'status'),
    daily60s, crypto:marketCoin, xau:()=>rate('xau'), xag:()=>rate('xag'), usd:()=>rate('usd'), sentiment:fear, kev, kernel,
    ...Object.fromEntries(Object.entries(regionalAssets).map(([id,symbol])=>[id,()=>chart(symbol)])) };
  const now=new Date().toISOString();
  const values=await Promise.all(Object.entries(tasks).map(async ([key,load])=>{
    try { return [key,{at:now,data:await load()}]; }
    catch(error) { console.warn(key,error.message); return [key,previous.feeds?.[key]?{...previous.feeds[key],stale:true}:null]; }
  }));
  const feeds=Object.fromEntries(values);
  if (feeds.briefing && !feeds.briefing.stale) feeds.briefing.data=mergeFresh(feeds.briefing.data,previous.feeds?.briefing?.data,['hn','github','v2ex','papers','engineering']);
  if (feeds.briefing?.data) delete feeds.briefing.data.solidot;
  if (feeds.lifecycle && !feeds.lifecycle.stale) feeds.lifecycle.data=mergeFresh(feeds.lifecycle.data,previous.feeds?.lifecycle?.data,['kernel','ubuntu','kubernetes']);
  const ops=read(path.join(root,'ops.json'));
  const eol=read(path.join(root,'eol.json'));
  fs.mkdirSync(path.dirname(output),{recursive:true});
  fs.writeFileSync(output,JSON.stringify({
    at:now,feeds,ops:{at:ops.at,kev:ops.kev.slice(0,5),versions:ops.versions},
    eol:{at:eol.at,items:eol.items.filter(item=>['ubuntu','debian','nginx','mysql','nodejs','docker-engine'].includes(item.id))},
    notices:read(path.join(root,'notices.json')),
    gitee:read(path.join(root,'gitee-hot.json'))
  })+'\n');
  console.log('Briefing saved with '+Object.values(feeds).filter(Boolean).length+' feeds.');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
