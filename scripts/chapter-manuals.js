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
      const content = entry.content === undefined
        ? (await hexo.post.render(path.join(hexo.theme_dir, sourcePath), { disableNunjucks: true })).content
        : entry.content.replace(/(href|src)="\/(manuals|manual-assets)\//g, (_, attr, section) => attr + '="' + root + section + '/');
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
