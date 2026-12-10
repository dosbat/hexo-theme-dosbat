## 真实执行计划采集与解读

生产调优的首要铁律是：**永远不要只信 `EXPLAIN PLAN FOR`**。`EXPLAIN PLAN` 仅做静态预测，不经过绑定变量窥探（Bind Peeking），往往与线上真实执行的游标计划截然不同。线上必须使用 **`DBMS_XPLAN.DISPLAY_CURSOR`** 提取真实执行统计（包括 `E-Rows` 估算行与 `A-Rows` 真实行对比）：

```sql
-- 1. 排查单条 SQL 真实执行统计（加入 gather_plan_statistics Hint 运行一次）
SELECT /*+ GATHER_PLAN_STATISTICS */ o.order_id, o.amount, c.cust_name
FROM   app_orders o
JOIN   app_customers c ON o.customer_id = c.customer_id
WHERE  o.status = 'PAID'
AND    o.created_at >= SYSDATE - 1;

SELECT * FROM TABLE(DBMS_XPLAN.DISPLAY_CURSOR(NULL, NULL, 'ALLSTATS LAST +PEEKED_BINDS +OUTLINE'));

-- 2. 直接拉取线上 Shared Pool 中任意活跃慢 SQL 的当前真实执行计划
SELECT * FROM TABLE(DBMS_XPLAN.DISPLAY_CURSOR('8g7k2m4p9x1ab', NULL, 'TYPICAL +PEEKED_BINDS +PREDICATE'));

-- 3. 若游标已被挤出共享池，从 AWR 历史快照拉取其过往多个 Plan Hash Value 对比跳变
SELECT * FROM TABLE(DBMS_XPLAN.DISPLAY_AWR('8g7k2m4p9x1ab', NULL, NULL, 'ALL'));
```

### 执行计划核心列与异常诊断示例

```text
-----------------------------------------------------------------------------------------------------------
| Id  | Operation                    | Name            | Starts | E-Rows | A-Rows |   A-Time   | Buffers |
-----------------------------------------------------------------------------------------------------------
|   0 | SELECT STATEMENT             |                 |      1 |        |  18420 |00:00:08.42 |  412890 |
|   1 |  NESTED LOOPS                |                 |      1 |     12 |  18420 |00:00:08.42 |  412890 |
|   2 |   NESTED LOOPS               |                 |      1 |     12 |  18420 |00:00:02.15 |   55320 |
|*  3 |    TABLE ACCESS FULL         | APP_ORDERS      |      1 |     12 |  18420 |00:00:01.08 |   28400 |
|*  4 |    INDEX UNIQUE SCAN         | PK_CUSTOMERS    |  18420 |      1 |  18420 |00:00:01.07 |   26920 |
|   5 |   TABLE ACCESS BY INDEX ROWID| APP_CUSTOMERS   |  18420 |      1 |  18420 |00:00:06.27 |  357570 |
-----------------------------------------------------------------------------------------------------------
Predicate Information (identified by operation id):
---------------------------------------------------
   3 - filter(("O"."STATUS"='PAID' AND "O"."CREATED_AT">=SYSDATE@!-1))
   4 - access("O"."CUSTOMER_ID"="C"."CUSTOMER_ID")
```

解读执行计划应遵循 **"自顶向下看缩进，最右最深先执行，重点抓三差"**：

1. **看 `E-Rows` vs `A-Rows`（基数偏差）**：上例第 3 步 CBO 预估仅返回 `12` 行，实际返回 `18420` 行（偏差 1500 倍！），导致优化器错选 `NESTED LOOPS`，迫使内表被反复探测 `Starts = 18420` 次，消耗 `412,890` 个逻辑读（Buffers）。补建 `(status, created_at)` 索引或刷新直方图后即可修正为 `HASH JOIN` 或高效索引范围扫描。
2. **看 `Predicate Information` 中的 `access` vs `filter`**：`access` 表示精准定位索引条目，成本极低；`filter` 表示读出大量行后再逐行过滤——若索引扫描出现大量 `filter` 且 `A-Rows` 骤降，说明组合索引列顺序不当或存在隐式转换。
3. **看三种表连接算法是否错配**：

| 连接方式 | 核心算法与代价特征 | 最佳实践与避坑 |
| :--- | :--- | :--- |
| `Nested Loops (NL)` | 驱动表每输出 1 行，去内表索引探测 1 次；首行响应极快（OLTP 首选） | 驱动表结果集必须小（通常 `< 5000` 行）且内表连接列**必须有索引**；否则演变为灾难级 $O(N \times M)$ |
| `Hash Join (HJ)` | 小结果集在 PGA 构建内存 Hash 表，大表流式探测；仅支持等值连接（`=`） | 中大数据集关联与数仓分析首选；若 PGA 不足落盘到 `TEMP`（Onepass/Multipass），表现为 `direct path read/write temp` |
| `Sort Merge Join (SMJ)` | 两表按连接键各自排序后再归并；适合非等值连接（`>`/`<`/`BETWEEN`）或两表天然有序 | 排序消耗大量 CPU 与 `TEMP` 空间，常规等值大表连接性能弱于 `Hash Join` |

## AWR / ASH / ADDM 性能剖析实战

Oracle 内置企业级可观测性套件（注：AWR/ASH/ADDM 需 Diagnostic Pack 许可，无许可环境可使用免费的 **Statspack**）：

- **AWR（Automatic Workload Repository）**：默认每 `60` 分钟自动拍一次全库性能快照（保留 8 天，建议生产调为 **30 分钟间隔、保留 30 天**），擅长宏观分析时段级瓶颈。
- **ASH（Active Session History）**：每 **1 秒** 采样一次所有活跃会话状态（`V$ACTIVE_SESSION_HISTORY`，内存保留约 1 小时，1/10 样本持久化至 `DBA_HIST_ACTIVE_SESS_HISTORY`），专治 **"30 秒瞬时卡顿但 AWR 1 小时平均值看不出来"** 的微突发毛刺。
- **ADDM（Automatic Database Diagnostic Monitor）**：每次 AWR 快照后自动运行专家规则，直接给出 Top 瓶颈的根因与量化收益预测。

```bash
# 1. 生成单节点 / RAC 全局 AWR 与 ASH 报告（交互式选择快照 ID）
sqlplus / as sysdba @?/rdbms/admin/awrrpt.sql     # 单实例 AWR
sqlplus / as sysdba @?/rdbms/admin/awrgrpt.sql    # RAC 全局汇总 AWR
sqlplus / as sysdba @?/rdbms/admin/awrddrpt.sql   # 两时段 AWR 对比报告（好时段 vs 故障时段）
sqlplus / as sysdba @?/rdbms/admin/ashrpt.sql     # 秒级 ASH 微突发剖析报告
sqlplus / as sysdba @?/rdbms/admin/addmrpt.sql    # 自动诊断专家建议报告
```

### AWR 报告黄金五步阅读法

打开 AWR HTML 报告切勿从头逐行死磕，按以下五段快速锁定元凶：

1. **Load Profile（负载画像）**：重点看 `DB Time / Elapsed Time`（即 **AAS，平均活跃会话数**）。若 `AAS > CPU 核数`，说明系统已进入饱和排队状态；同时看 `Hard parses/s`（应 `< 10`）、`Executes/s` 与 `User commits/s`。
2. **Instance Efficiency Percentages**：`Soft Parse %` 应 `> 95%`，`Execute to Parse %` 越高代表游标复用越好。
3. **Top 10 Foreground Events by Total Wait Time**：这是整个报告的核心！直接看排名前三的等待事件占 `DB Time` 的百分比（`% DB time`）及平均单次等待时长（`Avg wait`），据此区分是 CPU 瓶颈、磁盘 I/O 瓶颈、日志提交瓶颈还是应用行锁争用。
4. **SQL Statistics**：结合 `SQL ordered by Elapsed Time`、`SQL ordered by CPU Time`、`SQL ordered by Gets`（逻辑读）与 `SQL ordered by User I/O Wait Time`，直接锁定占比超过 `10%` 的 Top 3 慢 SQL 的 `SQL_ID`。
5. **Advisory Statistics**：核查 `Buffer Pool Advisory`、`Shared Pool Advisory` 与 `PGA Memory Advisory` 边际收益曲线，判断是否真的需要扩容内存。

## 慢 SQL 线上无侵入止血：SQL Patch 与 SQL Tuning Advisor

面对第三方封装代码或无法立即发版修改的线上突发慢 SQL，DBA 可通过 `SQL Tuning Advisor` 与 `SQL Patch` 在数据库层秒级止血（**无需重启、无需改业务代码**）：

```sql
-- 1. 利用 ASH 实时定位过去 15 分钟消耗 DB Time 最高的 Top SQL 及等待事件
SELECT sql_id,
       sql_plan_hash_value AS phv,
       NVL(event, 'ON CPU') AS wait_event,
       COUNT(*) AS ash_samples,
       ROUND(COUNT(*) * 100 / SUM(COUNT(*)) OVER (), 1) AS pct_load
FROM   v$active_session_history
WHERE  sample_time >= SYSDATE - 15 / 1440
AND    sql_id IS NOT NULL
GROUP  BY sql_id, sql_plan_hash_value, NVL(event, 'ON CPU')
ORDER  BY ash_samples DESC
FETCH  FIRST 10 ROWS ONLY;

-- 2. 使用 DBMS_SQLDIAG 创建 SQL Patch 为特定 SQL_ID 透明注入 Hint（12.2+ 免费无需 Tuning Pack）
DECLARE
  v_patch VARCHAR2(64);
BEGIN
  v_patch := SYS.DBMS_SQLDIAG.CREATE_SQL_PATCH(
    sql_id    => '8g7k2m4p9x1ab',
    hint_text => 'INDEX(o IDX_ORD_STATUS_DT) OPT_PARAM(''_optimizer_use_feedback'' ''false'')',
    name      => 'PATCH_ORD_HOTFIX_2026'
  );
  DBMS_OUTPUT.PUT_LINE('Created SQL Patch: ' || v_patch);
END;
/

-- 3. 查看已生效的 SQL Patch 与历史执行计划跳变（快速识别 Plan Flip）
SELECT name, status, sql_text FROM dba_sql_patches;

SELECT s.snap_id, TO_CHAR(sn.begin_interval_time, 'MM-DD HH24:MI') AS snap_time,
       s.plan_hash_value AS phv,
       s.executions_delta AS execs,
       ROUND(s.elapsed_time_delta / GREATEST(s.executions_delta, 1) / 1000, 2) AS avg_ms,
       ROUND(s.buffer_gets_delta  / GREATEST(s.executions_delta, 1)) AS avg_gets
FROM   dba_hist_sqlstat s
JOIN   dba_hist_snapshot sn ON s.snap_id = sn.snap_id AND s.instance_number = sn.instance_number
WHERE  s.sql_id = '8g7k2m4p9x1ab'
AND    sn.begin_interval_time >= SYSDATE - 3
ORDER  BY s.snap_id DESC;
```

## 常见误区与调优原则

1. **只盯 `Elapsed Time` 而忽略高并发“小快 SQL”**：单次仅耗时 `15ms`、逻辑读 `3000` 块的 SQL 若每秒执行 `2000` 次，瞬间打满 32 核 CPU；必须按 **总逻辑读（`Buffer Gets`）× 执行次数** 排名治理。
2. **用 `AWR` 8 小时大跨度区间排查 5 分钟抖动**：大跨度快照会把短暂的剧烈锁阻塞或 I/O 尖刺彻底摊平；排查故障时 AWR 快照跨度应严格控制在 **15~60 分钟**，且同时生成故障前正常时段的 `awrddrpt` 做同比对照。
3. **调优后忘记验证实时监控 `V$SQL_MONITOR`**：对于运行超过 5 秒或并行执行的重型 SQL，Oracle 会自动记录实时执行进度，可直接执行 `SELECT DBMS_SQLTUNE.REPORT_SQL_MONITOR(sql_id => '...', type => 'TEXT') FROM dual;` 逐行看到当前卡在执行计划哪一步、消耗多少 I/O 与 TEMP。
