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
  go: {
    title: 'Go 手册', logo: 'golang.svg', tone: 'info', path: 'manuals/go/',
    description: 'Go Modules、Goroutine 并发、HTTP 服务与 pprof 排障。'
  },
  rust: {
    title: 'Rust 手册', logo: 'rust.svg', tone: 'warning', path: 'manuals/rust/',
    description: '所有权与借用、Trait、错误处理、Tokio 异步与性能剖析。'
  },
  mysql: {
    title: 'MySQL 手册', logo: 'mysql.svg', tone: 'info', path: 'manuals/mysql/',
    description: '索引与锁、慢查询调优、监控告警、主从 MGR 高可用与备份。'
  },
  redis: {
    title: 'Redis 手册', logo: 'redis.svg', tone: 'danger', path: 'manuals/redis/',
    description: '持久化备份、缓存雪崩防护、哨兵模式、Cluster 集群与慢查监控。'
  },
  mongodb: {
    title: 'MongoDB 手册', logo: 'mongodb.svg', tone: 'success', path: 'manuals/mongodb/',
    description: 'WiredTiger 监控、慢查询剖析、副本集、分片集群与 Oplog 恢复。'
  },
  technical: {
    title: '技术速查', logo: 'quickreference.svg', tone: 'secondary', path: 'manuals/technical/',
    description: '开发工具、常见配置与快捷键。', size: require('../handbooks/technical.json').length + ' 份速查'
  }
};

hexo.extend.helper.register('ds_handbook_catalog', (keys = ['linux','technical','docker','kubernetes','python','shell','go','rust','mysql','redis','mongodb']) =>
  keys.map(key => handbookCatalog[key]));

hexo.extend.generator.register('dosbat-manuals',function(locals){
  if(locals.pages.toArray().some(p=>p.path==='manuals/index.html'))return [];
  const manuals=locals.posts.sort('date',-1).toArray().filter(p=>p.manual!==false&&(p.manual===true||/手册|指南|清单|速查/.test(p.title||'')));
  return [{path:'manuals/index.html',layout:'manuals',data:{title:'手册',manual_items:manuals}}];
});
