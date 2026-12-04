'use strict';

const { documents } = require('../lib/content');
const linux = require('../handbooks/linux.json');
const technical = require('../handbooks/technical.json');
const docker = require('../handbooks/docker-official.json');
const missingLinuxSource = new Set(['bmodinfo', 'telint']);

hexo.extend.helper.register('ds_edit_source', function (page) {
  const slug = encodeURIComponent(page.slug || '');
  if (page.handbook === 'technical') {
    return {
      url: 'https://github.com/jaywcjlove/reference/edit/main/docs/' + slug + '.md',
      label: '在 GitHub 编辑上游 Markdown'
    };
  }
  if (page.handbook === 'linux' && !missingLinuxSource.has(page.slug)) {
    return {
      url: 'https://github.com/jaywcjlove/linux-command/edit/master/command/' + slug + '.md',
      label: '在 GitHub 编辑上游 Markdown'
    };
  }

  if (!this.theme.edit_repository) return;
  const source = page.doc && page.source ? 'site/source/' + page.source :
    page.handbook === 'docker' ? 'handbooks/docker/' + page.slug + '.md' :
    page.handbook === 'linux' ? 'handbooks/linux.json' : '';
  if (!source) return;
  return {
    url: this.theme.edit_repository.replace(/\/$/, '') + '/' + source.split('/').map(encodeURIComponent).join('/'),
    label: page.handbook === 'linux' ? '在 GitHub 编辑本站收录数据' : '在 GitHub 上编辑此页'
  };
});

hexo.extend.helper.register('ds_footer_status', function () {
  const posts = this.site.posts.toArray();
  const latest = [...posts, ...documents(this.site.pages)].reduce((time, item) => {
    const updated = Number(item.updated || item.date);
    return Number.isFinite(updated) ? Math.max(time, updated) : time;
  }, 0);
  return { posts: posts.length, manuals: linux.length + technical.length + docker.length, latest };
});
