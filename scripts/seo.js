'use strict';

const { array, effectiveDate } = require('../lib/content');

function pageUrl(context, route) {
  const url = new URL(context.url_for(route), context.config.url);
  url.pathname = url.pathname.replace(/\/index\.html$/, '/');
  return url.href;
}

function imageUrl(context, value) {
  if (typeof value !== 'string' || !value.trim()) return;
  try {
    const url = new URL(context.url_for(value.trim()), context.config.url);
    if (url.protocol === 'http:' || url.protocol === 'https:') return url.href;
  } catch {
    return;
  }
}

hexo.extend.helper.register('ds_archive_title', function (page) {
  if (!page.year) return '文章归档';
  const month = page.month ? ' ' + String(page.month).padStart(2, '0') + ' 月' : '';
  const day = page.day ? ' ' + String(page.day).padStart(2, '0') + ' 日' : '';
  return page.year + ' 年' + month + day + '归档';
});

hexo.extend.helper.register('ds_canonical', function (page) {
  return pageUrl(this, page.redirect_to || page.canonical_path || page.path || '').split('#')[0];
});

hexo.extend.helper.register('ds_seo', function (page) {
  const siteName = this.config.title || this.theme.brand || 'dosbat';
  const canonical = this.ds_canonical(page);
  const technical = page.doc === true || Boolean(page.handbook_title);
  const article = this.is_post() || technical;
  const label = page.archive ? this.ds_archive_title(page) :
    page.title || (page.category && '分类：' + page.category) || (page.tag && '标签：' + page.tag);
  const pagination = page.current > 1 ? '第 ' + page.current + ' 页' : '';
  const title = [label || (pagination && '首页'), pagination, siteName].filter(Boolean).join(' · ');
  const description = this.ds_text(page.description || (article && this.ds_summary(page)) ||
    this.config.description || this.theme.intro).slice(0, 160);
  const image = imageUrl(this, page.cover) || imageUrl(this, this.theme.social_image);
  const structured = [];

  if (this.is_home() && (!page.current || page.current === 1)) {
    const searchUrl = pageUrl(this, '/') + '?q={search_term_string}';
    structured.push({
      '@type': 'WebSite',
      name: siteName,
      url: canonical,
      description,
      inLanguage: this.config.language,
      potentialAction: {
        '@type': 'SearchAction',
        target: {
          '@type': 'EntryPoint',
          urlTemplate: searchUrl
        },
        'query-input': 'required name=search_term_string'
      }
    });
  }

  if (article) {
    const author = page.author || this.config.author;
    structured.push({
      '@type': technical ? 'TechArticle' : 'BlogPosting',
      headline: page.title,
      description,
      image,
      author: author ? { '@type': 'Person', name: author } : undefined,
      datePublished: page.date ? this.date_xml(page.date) : undefined,
      dateModified: effectiveDate(page) ? this.date_xml(effectiveDate(page)) : undefined,
      articleSection: array(page.categories)[0]?.name || page.handbook_title || page.doc_group,
      inLanguage: this.config.language,
      mainEntityOfPage: canonical
    });
    const crumbs = page.handbook_title ?
      [['手册', 'manuals/'], [page.handbook_title, 'manuals/' + page.handbook + '/']] :
      [['首页', '/'], page.doc ? ['手册', 'manuals/'] : ['文章', 'articles/']];
    structured.push({
      '@type': 'BreadcrumbList',
      itemListElement: [...crumbs.map(([name, route]) => [name, pageUrl(this, route)]), [page.title, canonical]]
        .map(([name, item], index) => ({ '@type': 'ListItem', position: index + 1, name, item }))
    });
  }

  const json = structured.length ? JSON.stringify({ '@context': 'https://schema.org', '@graph': structured })
    .replace(/</g, '\\u003c') : '';
  return { title, canonical, description, siteName, image, article, json };
});
