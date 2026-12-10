'use strict';

function minifyCss(css) {
  if (typeof css !== 'string' || !css) return css;
  const strings = [];
  // Single linear pass: strip /* ... */ comments while preserving quoted strings
  let out = css.replace(/\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'/g, match => {
    if (match.startsWith('/*')) return '';
    strings.push(match);
    return '__CSS_STR_' + (strings.length - 1) + '__';
  });
  out = out
    .replace(/\s+/g, ' ')
    .replace(/\s*([{}:;,>~])\s*/g, '$1')
    .replace(/;}/g, '}')
    .replace(/\s*!\s*important/gi, '!important')
    .trim();
  return out.replace(/__CSS_STR_(\d+)__/g, (_, index) => strings[Number(index)]);
}

hexo.extend.filter.register('after_render:css', minifyCss);
