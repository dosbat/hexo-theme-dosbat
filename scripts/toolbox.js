'use strict';

hexo.extend.generator.register('dosbat-toolbox', function (locals) {
  if (hexo.theme.config.toolbox?.enable !== true) return [];
  const path = 'tools/index.html';
  if (locals.pages.toArray().some(page => page.path === path)) return [];
  return [{
    path,
    layout: 'radar',
    data: {
      title: '运维工具箱',
      description: '解析计划任务、计算磁盘阵列容量、划分 IPv4 子网和查询常用端口。',
      canonical_path: path,
      radar_section: 'toolbox'
    }
  }];
});

hexo.extend.generator.register('dosbat-saved-tools', function (locals) {
  const tools = require('../lib/tool-catalog').available(locals.pages.toArray());
  const url = hexo.extend.helper.get('url_for');
  const rows = tools.map(({id,title,path})=>({id,title,path:url.call(hexo,path)}));
  return {path:'saved-tools.json', data:JSON.stringify(rows)};
});
