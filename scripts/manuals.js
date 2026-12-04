'use strict';

const handbookCatalog = {
  docker: {
    title: 'Docker 手册', icon: 'server', tone: 'info', path: 'manuals/docker/',
    description: '镜像构建、容器运行、网络与 Compose。', size: require('../handbooks/docker-official.json').length + ' 篇'
  },
  linux: {
    title: 'Linux 手册', icon: 'terminal', tone: 'success', path: 'manuals/linux/',
    description: '按用途查找命令、参数和示例。', size: require('../handbooks/linux.json').length + ' 个命令'
  },
  kubernetes: {
    title: 'Kubernetes手册', icon: 'layers', tone: 'info', path: 'manuals/kubernetes/',
    description: '从练习集群、应用部署到节点维护与排障。', size: require('../handbooks/kubernetes/index.json').length + ' 章'
  },
  technical: {
    title: '技术速查', icon: 'code', tone: 'secondary', path: 'manuals/technical/',
    description: '开发工具、常见配置与快捷键。', size: require('../handbooks/technical.json').length + ' 份速查'
  }
};

hexo.extend.helper.register('ds_handbook_catalog', (keys) => keys.map(key => handbookCatalog[key]));

hexo.extend.generator.register('dosbat-manuals',function(locals){
  if(locals.pages.toArray().some(p=>p.path==='manuals/index.html'))return [];
  const manuals=locals.posts.sort('date',-1).toArray().filter(p=>p.manual!==false&&(p.manual===true||/手册|指南|清单|速查/.test(p.title||'')));
  return [{path:'manuals/index.html',layout:'manuals',data:{title:'手册',manual_items:manuals}}];
});
