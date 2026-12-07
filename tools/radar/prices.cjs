const { request, previous, save, exchange, run } = require('./shared.cjs');

const apps = {
  chatgpt: ['chatgpt', '6448311069', 'ChatGPT Plus'],
  claude: ['claude-by-anthropic', '6473753684', 'Claude Pro'],
  perplexity: ['perplexity-ai-agent-search', '1668000334', 'Perplexity Pro']
};
const markets = require('../../source/data/radar/storefronts.json');
const entities = { nbsp:' ', amp:'&', apos:"'", quot:'"', yen:'¥', pound:'£', euro:'€', lrm:'', rlm:'' };
function clean(text) {
  return text.replace(/<!--[^]*?-->|<[^>]+>/g, ' ')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity) => {
      if (entity[0] !== '#') return entities[entity] ?? match;
      const number = entity[1].toLowerCase() === 'x' ? Number.parseInt(entity.slice(2),16) : Number(entity.slice(1));
      return number <= 0x10ffff ? String.fromCodePoint(number) : '';
    })
    .normalize('NFKC').replace(/[٠-٩۰-۹]/g, digit => String(digit.charCodeAt(0) & 15)).replace(/[\s\u200e\u200f]+/g, ' ').trim();
}
function localAmount(raw, currency) {
  const value = raw.replace(/[\s'’]/g,'').replace(/٫/g,'.').replace(/٬/g,',');
  const fractions = new Intl.NumberFormat('en', { style:'currency', currency }).resolvedOptions().maximumFractionDigits;
  const separator = Math.max(value.lastIndexOf('.'),value.lastIndexOf(','));
  const tail = value.length - separator - 1;
  if (separator >= 0 && tail > 0 && tail <= fractions &&
      (tail !== 3 || value.split(/[.,]/).length === 2 || /[.,].*[.,]/.test(value) && new Set(value.match(/[.,]/g)).size > 1)) {
    return Number(value.slice(0,separator).replace(/[.,]/g,'') + '.' + value.slice(separator+1));
  }
  return Number(value.replace(/[.,]/g,''));
}
function parsePrice(html, plan, market) {
  const good = [];
  const annual = /\b(?:annual(?:ly)?|year(?:ly)?|12 months?|1 year)\b|年間|每年|全年|年額|yıllık|anual|jährlich/i;
  const monthly = /\b(?:monthly|per month|1 month)\b|\/\s*mo\b|月額|每月|月付|aylık|mensal|monatlich/i;
  const planPattern = new RegExp('^' + plan.replace(/[.*+?^$\x7B\x7D()|[\]\\]/g, '\\$&') + '\\b', 'i');
  const currency = markets[market];
  if (!currency) throw Error('Unknown storefront');
  for (const match of html.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)) {
    const text = clean(match[1]);
    if (!planPattern.test(text) || annual.test(text) || /\b(?:weekly|trial|lifetime)\b/i.test(text) || text.length > 125) continue;
    const tail = text.replace(planPattern,'');
    const explicitCode = tail.match(/(?:^|[^A-Za-z])([A-Z]{3})(?=\s*[\d\p{Sc}]|\s*$)/u)?.[1];
    if (explicitCode && explicitCode !== currency) continue;
    if (!/\p{Sc}|TL\b|[円元]|د\.|ر\.|zł|Kč|\b(?:kr|Ft|Rp|RM|lei|грн|руб)\b/iu.test(tail) && !explicitCode) continue;
    const compact = currency === 'IDR' && tail.match(/(?:Rp\s*|IDR\s*)(\d+(?:,\d+)?)\s*(ribu|juta)\s*$/iu);
    if (compact) {
      const amount = Number(compact[1].replace(',','.')) * (compact[2].toLowerCase()==='ribu'?1e3:1e6);
      if (Number.isFinite(amount) && amount > 0) good.push({price:amount,explicit:monthly.test(text)});
      continue;
    }
    const number = tail.match(/\d(?:[\d.,'’\s٫٬]*\d)?(?=\s*[^\d]*$)/u)?.[0];
    if (!number) continue;
    const price = localAmount(number,currency);
    if (Number.isFinite(price) && price > 0) good.push({ price, explicit: monthly.test(text) });
  }
  const candidates = [...new Set((good.some(item => item.explicit) ? good.filter(item => item.explicit) : good).map(item => item.price))];
  if (candidates.length === 1) return candidates[0];
  // A few storefronts publish the same label for monthly and annual billing.
  candidates.sort((a,b) => a - b);
  if (!good.some(item => item.explicit) && candidates.length === 2) {
    const ratio = candidates[1] / candidates[0];
    if (ratio >= 9 && ratio <= 12.5) return candidates[0];
  }
  throw Error('No unambiguous monthly price');
}
async function main() {
  const fx = await exchange();
  const last = await previous('prices.json');
  const at = new Date().toISOString();
  const entries = Object.entries(apps).flatMap(([app, [slug, id, plan]]) =>
    Object.keys(markets).map(market => ({ app, slug, id, plan, market })));
  const items = [];
  const missing = [];
  const cutoff = Date.now() + 8 * 60_000;
  let throttled = false;
  const oldQuotes = new Map((last.items || []).map(item => [item.app + ':' + item.market,item]));
  const ordered = entries.filter(item => item.market === 'us');
  const rest = entries.filter(item => item.market !== 'us');
  const rotate = Math.floor(Date.now() / 86400000) * 37 % rest.length;
  ordered.push(...rest.slice(rotate),...rest.slice(0,rotate));
  let fresh = 0;
  for (let offset = 0; offset < ordered.length; offset += 6) {
    if (offset && !throttled && Date.now() < cutoff) await new Promise(resolve => setTimeout(resolve,250));
    await Promise.all(ordered.slice(offset, offset + 6).map(async ({ app, slug, id, plan, market }) => {
      const currency = markets[market];
      const url = 'https://apps.apple.com/' + market + '/app/' + slug + '/id' + id;
      let local, checkedAt = at;
      try {
        if (throttled || Date.now() >= cutoff) throw Error('Deferred to the next update');
        const response = await request(url, { headers: { 'Accept-Language': 'en-US,en;q=0.8' } });
        const actual = new URL(response.url);
        if (actual.hostname !== 'apps.apple.com' || actual.pathname.split('/')[1] !== market ||
            !actual.pathname.endsWith('/id' + id)) throw Error('Storefront redirected');
        local = parsePrice(await response.text(), plan, market);
        if (!(fx.rates[currency] > 0)) throw Error('FX currency unavailable');
        fresh++;
      } catch (error) {
        missing.push(app + ':' + market);
        if (error.message.startsWith('HTTP 429')) throttled = true;
        if (error.message !== 'Deferred to the next update') console.warn(app + '/' + market + ': ' + error.message);
        const old = oldQuotes.get(app + ':' + market);
        if (!old || !(fx.rates[currency] > 0)) return;
        ({ local, checkedAt } = old);
      }
      const usd = local / fx.rates[currency];
      const review = currency === 'IDR' && local <= 1000 ? '印尼区原币金额缺少有效数量级，待核价' : undefined;
      items.push({ app, plan, market, currency, local, usd, cny: usd * fx.rates.CNY, checkedAt, url, review });
    }));
  }
  if (!fresh) throw Error('No storefront prices verified; keeping the previous snapshot');
  const us = new Map(items.filter(item => item.market === 'us' && !item.review).map(item => [item.app, item]));
  for (const item of items) {
    const base = us.get(item.app);
    item.delta = !item.review && base && base.checkedAt === item.checkedAt
      ? Math.round((item.usd / base.usd - 1) * 1000) / 10 : null;
  }
  items.sort((a,b) => a.app.localeCompare(b.app) || a.cny - b.cny || a.market.localeCompare(b.market));
  await save('prices.json', { at, fxAt: fx.at, missing: missing.sort(), items });
}
if (require.main === module) run(main);
module.exports = { parsePrice };
