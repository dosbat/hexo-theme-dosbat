'use strict';

const handbookCatalog = {
  docker: {
    title: 'Docker 手册', logo: 'docker.svg', tone: 'info', path: 'manuals/docker/',
    description: '镜像构建、容器运行、网络与 Compose。', size: require('../handbooks/docker-official.json').length + ' 篇'
  },
  linux: {
    title: 'Linux 手册', logo: 'linux/favicon.ico', tone: 'success', path: 'manuals/linux/',
    description: '按用途查找命令、参数和示例。', size: require('../handbooks/linux.json').length + ' 个命令'
  },
  kubernetes: {
    title: 'Kubernetes手册', logo: 'kubernetes.svg', tone: 'info', path: 'manuals/kubernetes/',
    description: '从练习集群、应用部署到节点维护与排障。', size: require('../handbooks/kubernetes/index.json').length + ' 章'
  },
  python: {
    title: 'Python 手册', logo: 'python.svg', tone: 'info', path: 'manuals/python/',
    description: '语法、虚拟环境、数据处理与命令行脚本。'
  },
  shell: {
    title: 'Shell 手册', logo: 'bash.svg', tone: 'success', path: 'manuals/shell/',
    description: 'Bash 引号、管道、日志处理与定时任务。'
  },
  technical: {
    title: '技术速查', logo: 'quickreference.svg', tone: 'secondary', path: 'manuals/technical/',
    description: '开发工具、常见配置与快捷键。', size: require('../handbooks/technical.json').length + ' 份速查'
  }
};

hexo.extend.helper.register('ds_handbook_catalog', (keys = ['linux','technical','docker','kubernetes','python','shell']) =>
  keys.map(key => handbookCatalog[key]));

hexo.extend.generator.register('dosbat-manuals',function(locals){
  if(locals.pages.toArray().some(p=>p.path==='manuals/index.html'))return [];
  const manuals=locals.posts.sort('date',-1).toArray().filter(p=>p.manual!==false&&(p.manual===true||/手册|指南|清单|速查/.test(p.title||'')));
  return [{path:'manuals/index.html',layout:'manuals',data:{title:'手册',manual_items:manuals}}];
});
