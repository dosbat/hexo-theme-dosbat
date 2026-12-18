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
    attribution: '中文工程内容由 Dosbat 整理维护；部分集群架构与路由示意图引自 Kubernetes 官方文档（CC BY 4.0），经本地压缩后引用。',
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
  },
  {
    id: 'huawei',
    title: '华为网络手册',
    summary: '华为 VRP / CloudEngine 路由交换、OSPF/BGP/VRF、M-LAG/CSS、USG 防火墙与高频报错排错。',
    intro: '面向企业网与数据中心网工实战，系统梳理 VRP 命令行、Eth-Trunk/MSTP、OSPF/BGP 选路、CSS/M-LAG 架构图、USG 安全策略/NAT/IPsec VPN、无线 AC/AP 及典型 Syslog 排错 SOP。',
    docsUrl: 'https://support.huawei.com/enterprise/zh/doc/index.html',
    sourceName: '华为企业产品文档中心',
    entries: require('../handbooks/huawei/index.json')
  },
  {
    id: 'h3c',
    title: '华三网络手册',
    summary: '华三 Comware V7/V9 路由交换、IRF/MAD/DRNI、SecPath 防火墙、VPN 与高频报错排错。',
    intro: '覆盖 Comware V7/V9 RBAC 与配置回滚、Bridge-Aggregation/Smart-Link、OSPF/BGP/EVPN、IRF 多主分裂检测架构图、SecPath 转发流水线与 Comware 典型 Syslog 诊断流程。',
    docsUrl: 'https://www.h3c.com/cn/Service/Document_Software/Document_Center/',
    sourceName: '新华三文档中心',
    entries: require('../handbooks/h3c/index.json')
  },
  {
    id: 'ruijie',
    title: '锐捷网络手册',
    summary: '锐捷 RGOS 路由交换、VSU/BFD 双主检测、RLDP 防环、NFPP、RG-WALL 防火墙与排错。',
    intro: '聚焦园区网与数据中心常见部署，详述 RGOS 类 Cisco CLI、AP 聚合、RLDP 环路检测、OSPF/BGP/VRF、VSU 双机虚拟化架构图、RG-WALL 源进源出策略、NFPP 防护及高频故障定位 SOP。',
    docsUrl: 'https://www.ruijie.com.cn/fw/wd/',
    sourceName: '锐捷网络文档中心',
    entries: require('../handbooks/ruijie/index.json')
  },
  {
    id: 'cisco',
    title: '思科网络手册',
    summary: '思科 IOS-XE / NX-OS 路由交换、EIGRP/OSPF/BGP、vPC/SVL、ASA/FTD 防火墙与高频排错。',
    intro: '面向企业园区与数据中心实战，详述 IOS-XE 与 NX-OS CLI 基线、EtherChannel/Rapid-PVST+、IP SLA/EIGRP/OSPF/BGP/VRF、StackWise Virtual 与 Nexus vPC 架构图、ASA/FTD packet-tracer 与高频 Syslog 排障 SOP。',
    docsUrl: 'https://www.cisco.com/c/en/us/support/index.html',
    sourceName: 'Cisco 官方技术文档',
    entries: require('../handbooks/cisco/index.json')
  },
  {
    id: 'postgresql',
    title: 'PostgreSQL 手册',
    summary: 'PostgreSQL 15/16/17 架构、MVCC/Vacuum 治理、GIN/BRIN 索引、Patroni 高可用与 pgBackRest PITR。',
    intro: '面向生产 DBA 与后端工程实战，系统拆解 Shared Buffers/WAL/Checkpoint、MVCC 表膨胀与防 XID 回卷、EXPLAIN BUFFERS 慢查调优、Patroni + etcd + PgBouncer 高可用架构图与高频排障 SOP。',
    docsUrl: 'https://www.postgresql.org/docs/current/',
    sourceName: 'PostgreSQL 官方文档',
    entries: require('../handbooks/postgresql/index.json')
  },
  {
    id: 'oracle',
    title: 'Oracle 手册',
    summary: 'Oracle 19c/21c/23ai SGA/PGA 架构、CDB/PDB、AWR/ASH 调优、ADG/RAC 高可用与 RMAN 备份恢复。',
    intro: '深入企业级 Oracle 生产运维，涵盖内存与后台进程架构图、Undo 读一致性与 ORA-00060 死锁剖析、AWR/ASH 等待事件治理、Active Data Guard 与 RAC 集群、RMAN PITR 及高频 ORA 报错排障 SOP。',
    docsUrl: 'https://docs.oracle.com/en/database/oracle/oracle-database/19/',
    sourceName: 'Oracle 官方文档',
    entries: require('../handbooks/oracle/index.json')
  },
  {
    id: 'sqlserver',
    title: 'SQL Server 手册',
    summary: 'SQL Server 2019/2022 存储引擎、TempDB、聚集索引、RCSI 锁机制、Always On AG 与日志备份链。',
    intro: '聚焦生产 SQL Server DBA 实战，系统覆盖 Buffer Pool/WAL/TempDB 架构图、参数嗅探与 Query Store、DMV/Wait Stats 监控、Always On 可用性组架构、全量/差异/日志备份链 PITR 及 Error 9002/1205/823 排障 SOP。',
    docsUrl: 'https://learn.microsoft.com/en-us/sql/sql-server/',
    sourceName: 'Microsoft SQL Server 文档',
    entries: require('../handbooks/sqlserver/index.json')
  },
  {
    id: 'nginx',
    title: 'Nginx 手册',
    summary: 'Nginx 1.24/1.26 生产实战：Master/Worker 架构、反向代理、负载均衡、TLS 1.3/HTTP3、限流缓存与高频排障。',
    intro: '面向高并发运维与架构实战，系统拆解 epoll 与零拷贝原理、location 匹配与反代长连接、四七层负载均衡、TLS 1.3/QUIC、漏桶限流与边缘缓存防雪崩、Keepalived 高可用、K8s Ingress 及 502/504/499 应急排障 SOP。',
    docsUrl: 'https://nginx.org/en/docs/',
    sourceName: 'Nginx 官方文档',
    entries: require('../handbooks/nginx/index.json')
  },
  {
    id: 'ansible',
    title: 'Ansible 手册',
    summary: 'Ansible 自动化运维实战：无代理架构、Inventory、Ad-Hoc、Playbook、Roles、Vault 加密与批量部署排错。',
    intro: '面向大规模主机与混合云运维实战，系统覆盖控制节点部署、动态 Inventory、Playbook 幂等编排、Jinja2 模板、Roles/Collections 工程化、Ansible Vault 密钥管理、SSH ControlPersist/Mitogen 加速与生产排障 SOP。',
    docsUrl: 'https://docs.ansible.com/',
    sourceName: 'Ansible 官方文档',
    entries: require('../handbooks/ansible/index.json')
  },
  {
    id: 'jenkins',
    title: 'Jenkins 手册',
    summary: 'Jenkins CI/CD 生产实战：Controller-Agent 架构、Docker/K8s 动态构建、Declarative Pipeline、蓝绿发布与排错。',
    intro: '面向企业级持续集成与持续交付实战，详述 LTS 高可用部署、K8s Pod 动态 Agent、Declarative Pipeline 语法与 Shared Library、凭据隔离、Java/Node/Docker/K8s 端到端流水线、Webhook 触发及构建排错 SOP。',
    docsUrl: 'https://www.jenkins.io/doc/',
    sourceName: 'Jenkins 官方文档',
    entries: require('../handbooks/jenkins/index.json')
  },
  {
    id: 'kafka',
    title: 'Kafka 手册',
    summary: 'Apache Kafka 3.x/4.x 生产实战：KRaft 集群部署、分区副本 ISR、零拷贝存储、生产消费调优、监控与排障。',
    intro: '面向高吞吐消息队列与事件流架构，深入解析 KRaft 去 ZooKeeper 集群部署、Topic/Partition/ISR 与端到端不丢不重（EOS）、Broker/OS 调优、Kafka Connect/MirrorMaker 容灾、JMX/Prometheus 监控及积压/Rebalance 排障 SOP。',
    docsUrl: 'https://kafka.apache.org/documentation/',
    sourceName: 'Apache Kafka 官方文档',
    entries: require('../handbooks/kafka/index.json')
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
      chapters[index].minutes = Math.max(1, Math.ceil(content.replace(/<[^>]*>/g,'').replace(/\s+/g,'').length / 450));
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
