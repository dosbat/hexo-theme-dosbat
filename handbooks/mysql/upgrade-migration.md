## MySQL 5.7 升级 8.0 兼容性检查与破坏性变更

MySQL 5.7 已于 2023 年 10 月正式结束官方生命周期（EOL），向 MySQL 8.0 升级是生产运维的必经之路。但 8.0 引入了**原生的 InnoDB 事务型数据字典（Data Dictionary）**，一旦完成就地升级便**彻底无法降级回退到 5.7**，同时包含多项极易引发应用报错的破坏性变更：

| 变更维度 | MySQL 5.7 默认行为 | MySQL 8.0 默认行为 | 生产常见踩坑与兼容处理 |
| :--- | :--- | :--- | :--- |
| **认证插件** | `mysql_native_password` | `caching_sha2_password` | 老旧 JDBC/PHP/Go 驱动连接报错；过渡期可在 8.0 显式指定 `default_authentication_plugin=mysql_native_password` |
| **默认字符集校对** | `latin1` / `utf8mb4_general_ci` | `utf8mb4_0900_ai_ci` | 新旧表 `JOIN` 报 `Illegal mix of collations`；过渡期保持 `collation_server=utf8mb4_general_ci` |
| **新增保留关键字** | 无 | `RANK`、`GROUPS`、`WINDOW`、`SYSTEM`、`LEAD`、`LAG`、`CUBE` 等 | 未加反引号的字段名/表名（如 `groups`、`rank`）直接报语法错误 |
| **隐式排序移除** | `GROUP BY col ASC/DESC` 可执行 | **语法报错移除** | 必须改写为显式 `GROUP BY col ORDER BY col DESC` |
| **已移除参数与特性** | 支持 `Query Cache`、`NO_AUTO_CREATE_USER`、`tx_isolation` | **启动直接报错退出** | 升级前务必清理 `my.cnf` 中废弃项，用 `transaction_isolation` 替代 `tx_isolation` |

### 升级前必跑：MySQL Shell 官方兼容性扫描

严禁凭经验肉眼排查兼容性，升级前必须在源 5.7 实例上运行 **MySQL Shell（`mysqlsh`）内置的 `util.checkForServerUpgrade()`** 工具，自动扫描全部 25+ 项不兼容点：

```bash
# 使用 MySQL Shell 8.0 对线上 5.7 从库执行只读全量升级预检（导出 JSON 报告便于逐项销项）
mysqlsh --uri root@10.0.10.11:3306 -e \
  "util.checkForServerUpgrade('root@10.0.10.11:3306', { \
    targetVersion: '8.0.36', \
    configPath: '/etc/my.cnf', \
    outputFormat: 'JSON' \
  })" > upgrade_check_report.json

# 重点筛查所有 Error（必须清零才能升级）与 Warning（逐项确认是否影响业务 SQL）
jq '.checksPerformed[] | select(.detectedProblems | length > 0) | {id, title, problems: .detectedProblems}' \
  upgrade_check_report.json
```

> 关键要求：报告中 `Errors` 必须全部修复清零（如移除 `NO_AUTO_CREATE_USER`、清理 8.0 移除的废弃系统变量、修复非法日期 `0000-00-00`、处理分区表使用非 InnoDB 引擎遗留问题），并同步扫描应用代码仓库中的 `GROUP BY ... DESC` 与新增保留字。

## 升级与跨机房迁移架构选型对比

| 迁移/升级方式 | 业务停机时间 | 回滚能力 | 适用场景与生产推荐度 |
| :--- | :--- | :--- | :--- |
| **原地升级（In-Place）** | 较长（数十分钟~数小时，取决于表数量） | **不可直接回滚**，仅能靠全量备份重建 | 仅适合测试环境或可接受长停机的非核心小库，**核心生产强烈不推荐** |
| **逻辑导出导入（`mydumper`）** | 中等（随数据量线性增长） | 源库完整保留，可快速回切 | `< 100GB` 中小库跨大版本、跨云厂商或清洗表碎片迁移 |
| **GTID 级联从库蓝绿切换** | **秒级 ~ 1 分钟** | 保留老集群 + 反向同步/快照兜底 | **生产核心大库 5.7→8.0 升级与跨机房迁移的黄金标准** |
| **双写 + CDC 增量割接** | **接近零停机** | 业务开关随时切回旧库 | 伴随表结构大改、单库拆分为分库分表或异构数据库迁移 |

## 基于 GTID 级联从库的分钟级停机蓝绿迁移实战

标准蓝绿拓扑为：**老 5.7 主库（IDC-A） → 新 8.0 候选主库（IDC-B） → 新 8.0 集群从库（IDC-B）**。整个过程先用 XtraBackup 或 `mydumper` 初始化新 8.0 集群，挂载为 5.7 主库的异步/半同步从库追平数据，再在低峰窗口执行分钟级割接：

```ini
# 新建 8.0 候选主库过渡期兼容参数（待全链路稳定后再按计划演进）
[mysqld]
server_id                              = 2010
gtid_mode                              = ON
enforce_gtid_consistency               = ON
log_bin                                = /data/mysql/binlog/mysql-bin
binlog_format                          = ROW
binlog_row_image                       = FULL
# 兼容老客户端认证与字符集校对，防止切流瞬间报错
default_authentication_plugin          = mysql_native_password
character_set_server                   = utf8mb4
collation_server                       = utf8mb4_general_ci
# 8.0 强制要求从库开启并行复制与提交顺序保持，加速跨机房追平
replica_parallel_workers               = 8
binlog_transaction_dependency_tracking = WRITESET
replica_preserve_commit_order          = ON
# 切换前新库严格保持只读，杜绝误写入污染 GTID
super_read_only                        = ON
```

### 割接窗口标准原子切换步骤

```sql
-- ==================== 步骤 1：在老 5.7 主库执行止写 ====================
SET GLOBAL read_only = ON;
SET GLOBAL super_read_only = ON;
-- 核验当前已提交的最终 GTID 集合与活跃写入会话是否清零
SHOW MASTER STATUS;
SHOW PROCESSLIST;

-- ==================== 步骤 2：在新 8.0 候选主库等待完全追平 ====================
-- 使用 WAIT_FOR_EXECUTED_GTID_SET 精确阻塞直至老主库最后一笔事务回放完成（返回 0 表示成功）
SELECT WAIT_FOR_EXECUTED_GTID_SET('aaaaaaaa-1111-2222-3333-bbbbbbbbbbbb:1-9854210', 30);

-- 再次核对 SHOW REPLICA STATUS 中 Seconds_Behind_Source = 0 且 Executed_Gtid_Set 完全一致
SHOW REPLICA STATUS\G

-- ==================== 步骤 3：解除复制关系并开放新 8.0 主库写入 ====================
STOP REPLICA;
RESET REPLICA ALL;
SET GLOBAL super_read_only = OFF;
SET GLOBAL read_only = OFF;

-- ==================== 步骤 4：切换应用 VIP / DNS / ProxySQL 流量至新 8.0 主库 ====================
-- 切流后立即观察新库 QPS、慢日志、错误日志及应用核心下单/支付链路监控！
```

> 关于 8.0 切回 5.7 的反向回滚注意：由于 8.0 默认 Binlog 格式与字符集特性高于 5.7，**原则上不支持将 8.0 主库直接反向同步给 5.7 从库**。因此 5.7→8.0 升级前务必在仿真环境完成全量回归与流量回放（如 GoReplay / 影子流量），将**“切流后新库短时故障应急”**控制在前 10 分钟内通过保留只读的老 5.7 兜底只读，或事先准备同版本 8.0 备库接管；对于同版本 8.0 跨机房迁移，则可在切换前提前建好反向同步链路实现无损秒级回切。

## 数据一致性校验与差异修复：`pt-table-checksum` 与 `pt-table-sync`

切流前绝不能仅凭 `Seconds_Behind_Source = 0` 就假定新旧库 100% 一致——历史人工操作、非确定性语句或主从跳过错误都可能埋下静默数据偏差。必须在正式割接前 `24~48` 小时使用 Percona Toolkit 执行逐块 CRC32 一致性校验：

```bash
# 1. 在源主库发起在线一致性校验（自动限速、避开主从延迟、分块计算所有表校验和）
pt-table-checksum \
  --user=pt_check --password='CheckPass#2026' \
  --host=10.0.10.10 --port=3306 \
  --databases=app_core,app_order \
  --replicate=percona.checksums \
  --nocheck-replication-filters \
  --no-check-binlog-format \
  --max-load="Threads_running=25" \
  --max-lag=2 \
  --check-interval=1

# 2. 在目标新库查询是否存在不一致的 Chunk（正常应返回 0 行）
mysql -h 10.0.20.10 -u pt_check -p'CheckPass#2026' -e "
  SELECT db, tbl, chunk, this_cnt, master_cnt, this_crc, master_crc
  FROM percona.checksums
  WHERE (master_cnt <> this_cnt OR master_crc <> this_crc OR ISNULL(master_crc) <> ISNULL(this_crc));
"

# 3. 若发现极少量差异行，先 --print 审计修复 SQL，确认无误后再 --execute 安全修复
pt-table-sync \
  --replicate=percona.checksums \
  --sync-to-master h=10.0.20.10,u=pt_check,p='CheckPass#2026' \
  --databases=app_core \
  --print
```

## 异构/跨机房双写割接四阶段演练流程

若迁移同时涉及**跨云厂商、分库分表重构或表结构不兼容变更**，无法直接挂载原生主从复制时，应采用四阶段双写割接法：

1. **阶段一（全量 + 增量追平）**：业务仍单写旧库；通过 DTS / Canal / Debezium 完成全量快照迁移并持续将旧库增量 Binlog 实时同步至新库。
2. **阶段二（对账校验 + 影子读切流）**：运行全量与增量比对程序消除差异；按 `1% -> 10% -> 50% -> 100%` 将只读流量切到新库（或双读比对返回结果），验证索引执行计划与 P99 RT 达标。
3. **阶段三（写切流与反向兜底）**：应用开启配置中心开关将写主链路切往新库，同时开启**新库 → 旧库反向增量同步**，确保若新库触发严重缺陷可随时把写开关切回旧库且零丢单。
4. **阶段四（观察下线）**：新库连续平稳运行 `7` 天后，停止反向同步，对旧库做一次最终冷备归档并摘除只读实例，完成资源回收。

## 割接窗口执行与回滚应急 Checklist

- [ ] **T-7 天兼容性清零**：`util.checkForServerUpgrade()` 报告 `Errors=0`，压测环境已用真实线上 SQL 样本完成 8.0 回归测试（特别关注 `EXPLAIN` 索引选择变化）。
- [ ] **T-2 天数据一致性验收**：`pt-table-checksum` 校验差异为 `0`；新集群慢日志、Prometheus 监控、备份定时任务与告警通道均已验证就绪。
- [ ] **T-1 天参数与权限对齐**：已核对新旧库账号权限（`pt-show-grants` 导出比对）、白名单安全组、防火墙端口与连接池超时配置。
- [ ] **T-0 割接前备份兜底**：正式止写前对老主库/从库留存最新一致性快照与完整 Binlog 位点，明确 **Go / No-Go 回滚红线**（如切流后 5 分钟内错误率 `> 0.5%` 或核心 RT 暴涨 3 倍立即按预案回滚）。
- [ ] **割接后 72 小时重点巡检**：密切跟踪新 8.0 实例的 `Buffer Pool` 预热进度、优化器执行计划突变（必要时用 `Optimizer Hints` 或 `INDEX HINT` 锁定）、慢查询增量与错误日志告警。
