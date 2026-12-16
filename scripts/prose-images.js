'use strict';

function enhanceProseImages(html) {
  if (typeof html !== 'string' || !html.includes('<img')) return html;
  const start = html.indexOf('<div class="prose"');
  if (start < 0) return html;
  const end = html.indexOf('</article>', start);
  if (end < 0) return html;
  const before = html.slice(0, start);
  const middle = html.slice(start, end).replace(/<img\b([^>]*)>/gi, (match, attrs) => {
    let next = attrs;
    if (!/\bloading\s*=/i.test(next)) next += ' loading="lazy"';
    if (!/\bdecoding\s*=/i.test(next)) next += ' decoding="async"';
    return `<img${next}>`;
  });
  return before + middle + html.slice(end);
}

hexo.extend.filter.register('after_render:html', enhanceProseImages);
