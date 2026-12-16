'use strict';
const crypto = require('node:crypto');
const description = require('./description');
const { deduplicate } = require('../source/js/search-index');
const array = value => value && typeof value.toArray === 'function' ? value.toArray() : Array.isArray(value) ? value : [];
const order = value => value !== '' && value !== null && value !== undefined && Number.isFinite(Number(value)) ? Number(value) : 999;
const plain = value => String(value || '').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '').replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
function effectiveDate(page) {
  const raw = String(page && page.raw || '');
  const frontMatter = /^---\s*\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(raw);
  const hasExplicitUpdate = !frontMatter || /^updated\s*:/mi.test(frontMatter[1]);
  return hasExplicitUpdate && page.updated ? page.updated : page.date;
}
function documents(pages) {
  return array(pages).filter(p => p.doc === true).sort((a, b) => order(a.doc_order) - order(b.doc_order) || Number(effectiveDate(b)) - Number(effectiveDate(a)) || String(a.path).localeCompare(String(b.path)));
}
function series(posts) {
  const groups = new Map();
  for (const post of array(posts)) {
    if (typeof post.series !== 'string' || !post.series.trim()) continue;
    const name = post.series.trim();
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(post);
  }
  return [...groups].map(([name, items]) => ({ name, items: items.sort((a, b) => order(a.series_order) - order(b.series_order) || Number(a.date) - Number(b.date) || String(a.path).localeCompare(String(b.path))) })).sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
}
const key = page => String(page.path || '').replace(/index\.html$/, '').replace(/\.html$/, '').replace(/^\/+|\/+$/g, '');
function docTree(pages) {
  const docs = documents(pages);
  const nodes = docs.map(page => ({ page, id: String(page.doc_id || key(page)), parent: null, children: [] }));
  const ids = new Map();
  for (const node of nodes) {
    if (ids.has(node.id)) throw new Error('Duplicate doc_id: ' + node.id);
    ids.set(node.id, node);
  }
  for (const node of nodes) {
    const target = node.page.doc_parent;
    if (target === undefined || target === null || target === '') continue;
    const parent = ids.get(String(target));
    if (!parent) throw new Error('Unknown doc_parent ' + target + ' in ' + node.page.path);
    node.parent = parent;
  }
  for (const node of nodes) {
    const visited = new Set([node]);
    let parent = node.parent;
    while (parent) { if (visited.has(parent)) throw new Error('Document hierarchy cycle: ' + node.id); visited.add(parent); parent = parent.parent; }
    if (node.parent) node.parent.children.push(node);
  }
  return nodes.filter(node => !node.parent);
}
function related(current, entries, limit = 3) {
  const explicit = Array.isArray(current.related) ? current.related.map(String) : [];
  const names = array(current.tags).map(t => t.name);
  const candidates = array(entries).filter(p => p.path !== current.path);
  return candidates.map(p => {
    const at = explicit.findIndex(value => [p.slug, p.path, p.doc_id, key(p)].includes(value));
    const shared = array(p.tags).filter(t => names.includes(t.name)).length;
    return { p, score: at >= 0 ? 10000 - at : shared, date: Number(effectiveDate(p)) || 0 };
  }).filter(item => item.score > 0).sort((a, b) => b.score - a.score || b.date - a.date || String(a.p.path).localeCompare(String(b.p.path))).slice(0, limit).map(item => item.p);
}
function searchItems(posts, pages, urlFor) {
  return deduplicate([...array(posts), ...documents(pages)].filter(p => p.search !== false).map(p => ({ title: p.title || '未命名', url: urlFor(p.canonical_path || p.path), type: p.doc ? '文档' : '文章', category: array(p.categories).map(c => c.name).join(' / ') || p.doc_group || (p.doc ? '文档' : '笔记'), tags: array(p.tags).map(t => t.name), desc: plain(description.text(p.description) || p.excerpt || p.content).slice(0, 160), content: plain(p.content).slice(0, 280) })));
}
const version = items => crypto.createHash('sha256').update(JSON.stringify(items)).digest('hex').slice(0, 20);
function seriesPages(posts, pages) {
  return series(posts).map(group => {
    const existing = array(pages).find(p => p.series === group.name);
    return { ...group, path: existing ? existing.path : 'series/' + crypto.createHash('sha256').update(group.name).digest('hex').slice(0, 12) + '/index.html' };
  });
}
function config(raw) {
  const result = { ...raw };
  for (const [field, fallback, max] of [['recent_posts', 9, 100], ['featured_docs', 5, 5], ['tag_cloud_limit', 30, 300]]) {
    const value = Number(result[field]);
    result[field] = Number.isInteger(value) && value >= 0 && value <= max ? value : fallback;
  }
  result.hero = { enable: true, search: true, hot_tags: 3, ...result.hero };
  result.motd = { enable: true, host: '', command: 'CAT DOSBAT.STATUS', welcome: 'Welcome to', latest: true, author: true, category: true, fields: ['posts', 'tags', 'uptime', 'latest'], login: true, tail: true, ...result.motd };
  result.search = { enable: true, timeout_ms: 10000, max_results: 50, cache: true, cache_hours: 24, cache_max_bytes: 2000000, ...result.search };
  for (const [name, fallback, min, max] of [['timeout_ms', 10000, 100, 60000], ['max_results', 50, 1, 500], ['cache_hours', 24, 0, 168], ['cache_max_bytes', 2000000, 0, 5000000]]) {
    const value = Number(result.search[name]);
    result.search[name] = Number.isFinite(value) && value >= min && value <= max ? value : fallback;
  }
  result.motd.fields = Array.isArray(result.motd.fields) ? result.motd.fields.filter(value => ['posts', 'tags', 'uptime', 'latest'].includes(value)) : ['posts', 'tags', 'uptime', 'latest'];
  result.toc = { enable: true, max_depth: 3, ...result.toc };
  result.toc.max_depth = Math.max(1, Math.min(6, Number(result.toc.max_depth) || 3));
  result.outdated_notice = { enable: true, days: 730, ...result.outdated_notice };
  const outdatedDays = Number(result.outdated_notice.days);
  result.outdated_notice.days = Number.isInteger(outdatedDays) && outdatedDays >= 1 && outdatedDays <= 36500 ? outdatedDays : 730;
  result.feed = { enable: true, limit: 40, ...result.feed };
  const feedLimit = Number(result.feed.limit);
  result.feed.limit = Number.isInteger(feedLimit) && feedLimit >= 1 && feedLimit <= 500 ? feedLimit : 40;
  result.llms = { enable: true, ...result.llms };
  if (result.since && !Number.isFinite(new Date(result.since).getTime())) throw new Error('dosbat: since must be a valid year or ISO date');
  if (typeof result.since === 'number') result.since = result.since + '-01-01';
  return result;
}
module.exports = { array, order, plain, effectiveDate, documents, series, seriesPages, docTree, related, searchItems, version, config, key };
