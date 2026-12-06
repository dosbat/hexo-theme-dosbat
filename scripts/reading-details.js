'use strict';

hexo.extend.helper.register('ds_edit_source', function (page) {
  if (!this.theme.edit_repository) return;
  const source = page.doc && page.source ? 'site/source/' + page.source : page.sourcePath;
  if (!source) return;
  return {
    url: this.theme.edit_repository.replace(/\/$/, '') + '/' + source.split('/').map(encodeURIComponent).join('/'),
    label: '在 GitHub 上编辑此页'
  };
});
