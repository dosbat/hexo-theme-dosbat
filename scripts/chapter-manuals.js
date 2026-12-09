'use strict';

const path = require('node:path');

const manuals = [
  {
    id: 'docker',
    title: 'Docker 手册',
    summary: '根据 Docker 官方资料整理的中文手册。',
    intro: '从引擎架构与安装开始，逐步查阅容器运行、镜像、网络、存储和 Compose。左侧目录可直接跳到任意章节。',
    docsUrl: 'https://docs.docker.com/',
    sourceName: 'Docker 官方文档',
    licensePath: 'manual-assets/docker-docs-LICENSE.txt',
    attribution: '2026-12-03 整理。中文内容由 Dosbat 编写，完整指令和平台差异请参阅官方原文。',
    entries: require('../handbooks/docker-official.json')
  },
  {
    id: 'kubernetes',
    title: 'Kubernetes手册',
    summary: '以练习集群里的 Web 服务为例，查阅 Kubernetes 的部署、配置与排障。',
    intro: '从搭建本地集群和使用 kubectl 开始，逐步练习应用发布、网络、权限、存储、弹性伸缩和节点维护。',
    docsUrl: 'https://kubernetes.io/docs/',
    sourceName: 'Kubernetes 官方文档',
    entries: require('../handbooks/kubernetes/index.json')
  },
  {
    id: 'python',
    title: 'Python 手册',
    summary: '从 Python 3 基础到可测试的运维脚本。',
    intro: '搭建独立环境，练习数据处理、文件读写、错误诊断与命令行工具开发。',
    docsUrl: 'https://docs.python.org/3/',
    sourceName: 'Python 官方文档',
    entries: require('../handbooks/python/index.json')
  },
  {
    id: 'shell',
    title: 'Shell 手册',
    summary: '面向 Linux 和 macOS 的 Bash 脚本实战。',
    intro: '从引号与参数开始，学习管道、文件遍历、错误处理和定时运行。章节中标注 Bash 与 POSIX sh 的区别。',
    docsUrl: 'https://www.gnu.org/software/bash/manual/',
    sourceName: 'GNU Bash 官方手册',
    entries: require('../handbooks/shell/index.json')
  },
  {
    id: 'go',
    title: 'Go 手册',
    summary: '从 Go Modules、并发原语到标准库服务与 pprof 线上排障。',
    intro: '系统梳理切片/接口陷阱、Goroutine 与 Context 并发治理、net/http 优雅停机、database/sql 连接池以及 pprof/GC 调优。',
    docsUrl: 'https://go.dev/doc/',
    sourceName: 'Go 官方文档',
    entries: require('../handbooks/go/index.json')
  },
  {
    id: 'rust',
    title: 'Rust 手册',
    summary: '所有权、生命周期、异步并发与生产级安全抽象实战。',
    intro: '深入理解借用检查、Trait 与错误链、智能指针、Tokio 异步服务、Serde/CLI 实战、Release 体积优化及 unsafe/FFI 边界。',
    docsUrl: 'https://doc.rust-lang.org/',
    sourceName: 'Rust 官方文档',
    entries: require('../handbooks/rust/index.json')
  },
  {
    id: 'mysql',
    title: 'MySQL 手册',
    summary: 'InnoDB 索引与锁、慢查询调优、监控告警、主从高可用与 PITR 备份。',
    intro: '面向生产 DBA 与运维场景，覆盖执行计划 EXPLAIN、核心监控阈值、GTID 半同步与 MGR 多节点架构图、XtraBackup 热备与高频排障。',
    docsUrl: 'https://dev.mysql.com/doc/refman/8.0/en/',
    sourceName: 'MySQL 8.0 官方文档',
    entries: require('../handbooks/mysql/index.json')
  },
  {
    id: 'redis',
    title: 'Redis 手册',
    summary: '持久化备份、缓存雪崩防护、哨兵模式、Cluster 分片、慢查询与监控。',
    intro: '涵盖数据结构内存编码、RDB/AOF 混合持久化、雪崩/穿透/击穿纵深防御、主从与 Sentinel 防脑裂、16384 槽位集群架构图与 SLOWLOG 诊断。',
    docsUrl: 'https://redis.io/docs/latest/',
    sourceName: 'Redis 官方文档',
    entries: require('../handbooks/redis/index.json')
  },
  {
    id: 'mongodb',
    title: 'MongoDB 手册',
    summary: 'WiredTiger 监控、ESR 索引、慢查询剖析、副本集、分片集群与 Oplog 备份。',
    intro: '深入 WiredTiger 脏页与 Tickets 监控、Profiler 与 explain 慢查治理、多节点副本集选举与分片集群架构图、Oplog PITR 恢复及雪崩防护。',
    docsUrl: 'https://www.mongodb.com/docs/manual/',
    sourceName: 'MongoDB 官方文档',
    entries: require('../handbooks/mongodb/index.json')
  }
];

hexo.extend.generator.register('dosbat-chapter-manuals', async function (locals) {
  const routes = [];
  const pages = new Set(locals.pages.toArray().map(page => page.path));
  const root = hexo.config.root || '/';
  for (const { entries, ...manual } of manuals) {
    manual.path = 'manuals/' + manual.id + '/';
    if (pages.has(manual.path + 'index.html')) continue;
    const chapters = entries.map(({ content, ...entry }, index) => ({
      ...entry, order: index + 1, url: root + manual.path + entry.slug + '/'
    }));
    routes.push({ path: manual.path + 'index.html', layout: 'chapter-manual', data: { title: manual.title, manual, chapters } });

    for (const [index, entry] of entries.entries()) {
      const sourcePath = 'handbooks/' + manual.id + '/' + entry.slug + '.md';
      const rawContent = entry.content === undefined
        ? (await hexo.post.render(path.join(hexo.theme_dir, sourcePath), { disableNunjucks: true })).content
        : entry.content;
      const content = rawContent.replace(/(href|src)="\/(manuals|manual-assets)\//g, (_, attr, section) => attr + '="' + root + section + '/');
      routes.push({
        path: manual.path + entry.slug + '/index.html',
        layout: 'chapter-reading',
        data: {
          ...entry, content, manual, chapters, sourcePath,
          handbook: manual.id, handbook_title: manual.title,
          previous: chapters[index - 1], following: chapters[index + 1]
        }
      });
    }
  }
  return routes;
});
