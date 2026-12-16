'use strict';
const data = require('../lib/content');
const description = require('../lib/description');
const catalog = require('../lib/tool-catalog');

function xmlEsc(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function normalizeBase(config) {
  const rawUrl = String(config.url || 'https://example.com').replace(/\/+$/, '');
  const rawRoot = String(config.root || '/');
  const cleanRoot = '/' + rawRoot.replace(/^\/+|\/+$/g, '');
  if (cleanRoot === '/') return rawUrl + '/';
  if (rawUrl.endsWith(cleanRoot)) return rawUrl + '/';
  return rawUrl + cleanRoot + '/';
}

function fullUrl(base, relPath) {
  const clean = String(relPath || '').replace(/^\/+/, '').replace(/index\.html$/, '');
  return base + encodeURI(clean);
}

function toIso(d) {
  const dt = d ? new Date(d) : new Date();
  return Number.isFinite(dt.getTime()) ? dt.toISOString() : new Date().toISOString();
}

hexo.extend.generator.register('dosbat-feeds', function (locals) {
  const cfg = data.config(hexo.theme.config || {});
  const config = hexo.config || {};
  const base = normalizeBase(config);
  const title = config.title || cfg.brand || 'dosbat';
  const subtitle = config.subtitle || config.description || cfg.intro || '';
  const author = config.author || cfg.brand || 'dosbat';
  const posts = locals.posts.sort('date', -1).toArray();
  const pages = locals.pages.toArray();
  const existingPaths = new Set(pages.map(p => String(p.path || '').replace(/^\/+/, '')));
  const routes = [];

  // 1. Atom 1.0 RSS Feed (/atom.xml)
  if (cfg.feed && cfg.feed.enable !== false && !existingPaths.has('atom.xml')) {
    const feedPosts = posts.slice(0, cfg.feed.limit || 40);
    const latestUpdate = feedPosts.length
      ? toIso(data.effectiveDate(feedPosts[0]))
      : new Date().toISOString();
    const entries = feedPosts.map(post => {
      const link = fullUrl(base, post.canonical_path || post.path);
      const summary = data.plain(description.text(post.description) || post.excerpt || post.content).slice(0, 280);
      const cats = data.array(post.categories).map(c => c.name);
      const tags = data.array(post.tags).map(t => t.name);
      const terms = [...new Set([...cats, ...tags])];
      const catXml = terms.map(name => `    <category term="${xmlEsc(name)}"/>`).join('\n');
      return [
        '  <entry>',
        `    <title>${xmlEsc(post.title || '未命名')}</title>`,
        `    <id>${xmlEsc(link)}</id>`,
        `    <link href="${xmlEsc(link)}"/>`,
        `    <published>${xmlEsc(toIso(post.date))}</published>`,
        `    <updated>${xmlEsc(toIso(data.effectiveDate(post)))}</updated>`,
        catXml,
        `    <summary type="text">${xmlEsc(summary)}</summary>`,
        '  </entry>'
      ].filter(Boolean).join('\n');
    }).join('\n');

    const xml = [
      '<?xml version="1.0" encoding="utf-8"?>',
      '<feed xmlns="http://www.w3.org/2005/Atom">',
      `  <title>${xmlEsc(title)}</title>`,
      subtitle ? `  <subtitle>${xmlEsc(subtitle)}</subtitle>` : '',
      `  <link href="${xmlEsc(base + 'atom.xml')}" rel="self" type="application/atom+xml"/>`,
      `  <link href="${xmlEsc(base)}" rel="alternate" type="text/html"/>`,
      `  <id>${xmlEsc(base)}</id>`,
      `  <updated>${xmlEsc(latestUpdate)}</updated>`,
      `  <author><name>${xmlEsc(author)}</name></author>`,
      entries,
      '</feed>',
      ''
    ].filter(Boolean).join('\n');

    routes.push({ path: 'atom.xml', data: xml });
  }

  // 2. LLM Discovery Index (/llms.txt)
  if (cfg.llms && cfg.llms.enable !== false && !existingPaths.has('llms.txt')) {
    const lines = [
      `# ${title}`,
      '',
      `> ${data.plain(subtitle || '工程师知识库：收录编程开发、网络技术、系统运维与弱电工程实践。')}`,
      '',
      '## 核心入口',
      '',
      `- [首页](${base}): 站点总览与最近更新`,
      `- [全部文章](${fullUrl(base, 'articles/')}): 共 ${posts.length} 篇技术文章`,
      `- [技术手册](${fullUrl(base, 'manuals/')}): Linux 命令、技术速查与专题工程手册`,
      `- [文章归档](${fullUrl(base, 'archives/')}): 按发布时间归档浏览`,
      `- [关于本站](${fullUrl(base, 'about/')}): 站点简介、开源许可与联系方式`
    ];
    if (cfg.feed && cfg.feed.enable !== false) {
      lines.push(`- [RSS / Atom 订阅](${base}atom.xml): 最新文章订阅源`);
    }

    // Online tools index (from tool-catalog if enabled on site)
    const availTools = catalog.available(pages);
    if (availTools.length) {
      lines.push('', `## 在线工具（共 ${availTools.length} 款）`, '');
      for (const group of catalog.groups) {
        const items = availTools.filter(t => t.group === group.id);
        if (!items.length) continue;
        lines.push(`### ${group.name}`);
        for (const t of items.slice(0, 18)) {
          lines.push(`- [${t.name}](${fullUrl(base, t.path)}): ${data.plain(t.summary || t.desc || '')}`);
        }
        lines.push('');
      }
    }

    // Technical articles grouped by category
    const byCategory = new Map();
    for (const post of posts) {
      const cat = data.array(post.categories)[0]?.name || '其他';
      if (!byCategory.has(cat)) byCategory.set(cat, []);
      byCategory.get(cat).push(post);
    }
    lines.push(`## 技术文章（共 ${posts.length} 篇）`, '');
    for (const [cat, items] of byCategory) {
      lines.push(`### ${cat}（${items.length} 篇）`);
      for (const post of items) {
        const link = fullUrl(base, post.canonical_path || post.path);
        const desc = data.plain(description.text(post.description) || post.excerpt || '').slice(0, 120);
        const dt = toIso(post.date).slice(0, 10);
        lines.push(`- [${post.title || '未命名'}](${link}) (${dt})${desc ? ': ' + desc : ''}`);
      }
      lines.push('');
    }

    routes.push({ path: 'llms.txt', data: lines.join('\n') });
  }

  return routes;
});
