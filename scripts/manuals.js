'use strict';

const handbookCatalog = {
  huawei: {
    id: 'huawei', title: '华为网络手册', logo: 'huawei.svg', tone: 'danger', path: 'manuals/huawei/',
    description: 'VRP 路由交换、OSPF/BGP、M-LAG/CSS、USG 防火墙与排错。', icon: 'network', menuTone: 'rose'
  },
  h3c: {
    id: 'h3c', title: '华三网络手册', logo: 'h3c.svg', tone: 'info', path: 'manuals/h3c/',
    description: 'Comware V7/V9 路由交换、IRF/MAD、SecPath 防火墙与排错。', icon: 'network', menuTone: 'blue'
  },
  ruijie: {
    id: 'ruijie', title: '锐捷网络手册', logo: 'ruijie.svg', tone: 'warning', path: 'manuals/ruijie/',
    description: 'RGOS 路由交换、VSU/RLDP、NFPP/RG-WALL 防火墙与排错。', icon: 'network', menuTone: 'orange'
  },
  cisco: {
    id: 'cisco', title: '思科网络手册', logo: 'cisco.svg', tone: 'info', path: 'manuals/cisco/',
    description: 'IOS-XE/NX-OS 路由交换、vPC/SVL、ASA/FTD 防火墙与排错。', icon: 'network', menuTone: 'cyan'
  },
  docker: {
    id: 'docker', title: 'Docker 手册', logo: 'docker.svg', tone: 'info', path: 'manuals/docker/',
    description: '镜像构建、容器运行、网络与 Compose。', size: require('../handbooks/docker-official.json').length + ' 篇', icon: 'box', menuTone: 'blue'
  },
  linux: {
    id: 'linux', title: 'Linux 手册', logo: 'linux/favicon.ico', tone: 'success', path: 'manuals/linux/',
    description: '按用途查找命令、参数和示例。', size: require('../handbooks/linux.json').length + ' 个命令', icon: 'terminal', menuTone: 'emerald'
  },
  kubernetes: {
    id: 'kubernetes', title: 'Kubernetes手册', logo: 'kubernetes.svg', tone: 'info', path: 'manuals/kubernetes/',
    description: '从练习集群、应用部署到节点维护与排障。', size: require('../handbooks/kubernetes/index.json').length + ' 章', icon: 'hexagon', menuTone: 'indigo'
  },
  nginx: {
    id: 'nginx', title: 'Nginx 手册', logo: 'nginx.svg', tone: 'success', path: 'manuals/nginx/',
    description: '反向代理、负载均衡、TLS 1.3/QUIC、限流缓存、高可用与 502/504 排障。', icon: 'server', menuTone: 'emerald'
  },
  ansible: {
    id: 'ansible', title: 'Ansible 手册', logo: 'ansible.svg', tone: 'danger', path: 'manuals/ansible/',
    description: '无代理自动化运维、Inventory、Playbook、Roles、Vault 加密与批量部署。', icon: 'terminal', menuTone: 'rose'
  },
  jenkins: {
    id: 'jenkins', title: 'Jenkins 手册', logo: 'jenkins.svg', tone: 'warning', path: 'manuals/jenkins/',
    description: 'Controller/Agent 架构、Declarative Pipeline、K8s 动态构建与 CI/CD 实战。', icon: 'wrench', menuTone: 'orange'
  },
  kafka: {
    id: 'kafka', title: 'Kafka 手册', logo: 'kafka.svg', tone: 'info', path: 'manuals/kafka/',
    description: 'KRaft 集群部署、分区副本 ISR、生产消费调优、积压治理与容灾排障。', icon: 'layers', menuTone: 'indigo'
  },
  python: {
    id: 'python', title: 'Python 手册', logo: 'python.svg', tone: 'info', path: 'manuals/python/',
    description: '语法、虚拟环境、数据处理与命令行脚本。', icon: 'file-code', menuTone: 'blue'
  },
  shell: {
    id: 'shell', title: 'Shell 手册', logo: 'bash.svg', tone: 'success', path: 'manuals/shell/',
    description: 'Bash 引号、管道、日志处理与定时任务。', icon: 'scroll', menuTone: 'teal'
  },
  go: {
    id: 'go', title: 'Go 手册', logo: 'golang.svg', tone: 'info', path: 'manuals/go/',
    description: 'Go Modules、Goroutine 并发、HTTP 服务与 pprof 排障。', icon: 'code', menuTone: 'cyan'
  },
  rust: {
    id: 'rust', title: 'Rust 手册', logo: 'rust.svg', tone: 'warning', path: 'manuals/rust/',
    description: '所有权与借用、Trait、错误处理、Tokio 异步与性能剖析。', icon: 'wrench', menuTone: 'orange'
  },
  mysql: {
    id: 'mysql', title: 'MySQL 手册', logo: 'mysql.svg', tone: 'info', path: 'manuals/mysql/',
    description: '索引与锁、慢查询调优、监控告警、主从 MGR 高可用与备份。', icon: 'database', menuTone: 'blue'
  },
  redis: {
    id: 'redis', title: 'Redis 手册', logo: 'redis.svg', tone: 'danger', path: 'manuals/redis/',
    description: '持久化备份、缓存雪崩防护、哨兵模式、Cluster 集群与慢查监控。', icon: 'bolt', menuTone: 'rose'
  },
  mongodb: {
    id: 'mongodb', title: 'MongoDB 手册', logo: 'mongodb.svg', tone: 'success', path: 'manuals/mongodb/',
    description: 'WiredTiger 监控、慢查询剖析、副本集、分片集群与 Oplog 恢复。', icon: 'layers', menuTone: 'emerald'
  },
  postgresql: {
    id: 'postgresql', title: 'PostgreSQL 手册', logo: 'postgresql.svg', tone: 'info', path: 'manuals/postgresql/',
    description: 'MVCC 与 Vacuum 防膨胀、GIN/BRIN 索引、Patroni 高可用与 PITR 恢复。', icon: 'database', menuTone: 'blue'
  },
  oracle: {
    id: 'oracle', title: 'Oracle 手册', logo: 'oracle.svg', tone: 'danger', path: 'manuals/oracle/',
    description: 'SGA/PGA、CDB/PDB、AWR 调优、ADG/RAC 高可用与 RMAN 恢复。', icon: 'database', menuTone: 'rose'
  },
  sqlserver: {
    id: 'sqlserver', title: 'SQL Server 手册', logo: 'sqlserver.svg', tone: 'warning', path: 'manuals/sqlserver/',
    description: '聚集索引、RCSI 锁诊断、Query Store、Always On AG 与日志备份链。', icon: 'database', menuTone: 'orange'
  },
  technical: {
    id: 'technical', title: '技术速查', logo: 'quickreference.svg', tone: 'secondary', path: 'manuals/technical/',
    description: '开发工具、常见配置与快捷键。', size: require('../handbooks/technical.json').length + ' 份速查', icon: 'tag', menuTone: 'purple'
  }
};

const handbookGroups = [
  {
    id: 'network',
    name: '网络设备与安全',
    description: '华为 VRP、华三 Comware、锐捷 RGOS 与思科 IOS-XE/NX-OS 路由交换、高可用、防火墙及故障排错。',
    icon: 'network',
    tone: 'rose',
    keys: ['huawei', 'h3c', 'ruijie', 'cisco']
  },
  {
    id: 'ops',
    name: '系统运维与云原生',
    description: 'Linux 命令、Nginx 反向代理、Docker 容器、Kubernetes 编排、Ansible 自动化、Jenkins CI/CD 与技术速查。',
    icon: 'server',
    tone: 'blue',
    keys: ['linux', 'nginx', 'docker', 'kubernetes', 'ansible', 'jenkins', 'technical']
  },
  {
    id: 'database',
    name: '数据库与中间件',
    description: 'MySQL、PostgreSQL、Oracle、SQL Server、Redis、MongoDB 与 Kafka 集群部署、调优与容灾。',
    icon: 'layers',
    tone: 'emerald',
    keys: ['mysql', 'postgresql', 'oracle', 'sqlserver', 'redis', 'mongodb', 'kafka']
  },
  {
    id: 'languages',
    name: '编程语言与脚本',
    description: 'Shell、Python、Go 与 Rust 工程规范、并发模型与性能排障。',
    icon: 'code',
    tone: 'orange',
    keys: ['shell', 'python', 'go', 'rust']
  }
];

const allKeys = handbookGroups.flatMap(group => group.keys);

const singleFiles = {docker: 'docker-official.json', linux: 'linux.json', technical: 'technical.json'};
const entryTotal = allKeys.reduce((total, key) => {
  const file = singleFiles[key] || key + '/index.json';
  return total + require('../handbooks/' + file).length;
}, 0);
hexo.extend.helper.register('ds_handbook_entry_count', () => entryTotal);

hexo.extend.helper.register('ds_handbook_catalog', (keys = allKeys) =>
  keys.map(key => handbookCatalog[key]).filter(Boolean));

hexo.extend.helper.register('ds_handbook_groups', () =>
  handbookGroups.map(group => ({
    ...group,
    items: group.keys.map(key => handbookCatalog[key]).filter(Boolean)
  })));

hexo.extend.generator.register('dosbat-manuals',function(locals){
  if(locals.pages.toArray().some(p=>p.path==='manuals/index.html'))return [];
  const manuals=locals.posts.sort('date',-1).toArray().filter(p=>p.manual!==false&&(p.manual===true||/手册|指南|清单|速查/.test(p.title||'')));
  return [{path:'manuals/index.html',layout:'manuals',data:{title:'技术手册',manual_items:manuals}}];
});
