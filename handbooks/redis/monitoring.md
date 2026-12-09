## `INFO` 全模块核心指标解读

Redis 内置的 `INFO` 命令是最全面、低开销的可观测性数据源（单次执行仅微秒级）。生产排查与监控采集重点围绕 `server`、`clients`、`memory`、`persistence`、`stats`、`replication`、`cpu`、`keyspace` 八大分区展开。

```bash
# 按需快速巡检指定模块（避免全量刷屏）
redis-cli INFO clients
redis-cli INFO memory
redis-cli INFO stats
redis-cli INFO replication
redis-cli INFO persistence
redis-cli INFO keyspace
```

### 生产必看八大黄金指标计算与含义

1. **缓存命中率（Cache Hit Ratio）**：
   $$\text{Hit Ratio} = \frac{\Delta \text{keyspace\_hits}}{\Delta \text{keyspace\_hits} + \Delta \text{keyspace\_misses}}$$
   注意：必须基于时间窗口增量（`rate()`）计算，不要直接用启动至今的累计值！缓存类业务健康基线通常 **> 90%~95%**；骤降说明出现缓存穿透、刚重启冷启动或内存淘汰过猛。
2. **内存使用率与碎片率**：
   - 内存使用率 = `used_memory / maxmemory`（必须配置 `maxmemory` 才有效）。
   - 内存碎片率 = `mem_fragmentation_ratio`（`used_memory_rss / used_memory`），正常 `1.0~1.5`，`< 1.0` 说明已发生 Swap。
3. **瞬时吞吐（QPS）与网络带宽**：`instantaneous_ops_per_sec` 与 `instantaneous_input_kbps` / `instantaneous_output_kbps`。千兆网卡出口接近 80MB/s 时往往先于 CPU 成为延迟瓶颈。
4. **连接数与拒绝连接**：`connected_clients`、`blocked_clients`（`BLPOP`/`BRPOP`/`XREAD BLOCK` 阻塞数）以及 **`rejected_connections`**（一旦增量 > 0 说明已触及 `maxclients` 上限，客户端正在建连报错）。
5. **驱逐键数（`evicted_keys`）**：反映内存不足触发淘汰的速率。非纯缓存实例出现 `evicted_keys > 0` 属于严重异常。
6. **主从复制偏移量差与状态**：
   - 主库侧：`master_repl_offset - slaveN_offset`（单位：字节）与 `lag`（秒）。
   - 从库侧：`master_link_status:up`（为 `down` 则主从断连）。
7. **Fork 耗时与持久化状态**：`latest_fork_usec`（微秒）、`rdb_last_bgsave_status`、`aof_last_bgrewrite_status` 与 `aof_delayed_fsync`（增量 > 0 说明磁盘 I/O 阻塞了主线程）。
8. **主线程 CPU 饱和度**：`used_cpu_sys` + `used_cpu_user` 的每秒变化率。由于命令执行核心是单线程，**单核利用率接近 0.8（80%）即逼近延迟拐点**。

---

## `redis_exporter` 采集部署与 Prometheus 抓取配置

生产标准方案是使用社区官方维护的 `oliver006/redis_exporter` 作为 Sidecar 或独立采集器，定时拉取 Redis `INFO`、慢查询与命令统计并暴露 `/metrics` 给 Prometheus。

```yaml
# docker-compose / K8s 部署 redis_exporter 关键环境变量示例
services:
  redis-exporter:
    image: oliver006/redis_exporter:v1.66.0
    ports:
      - "9121:9121"
    environment:
      REDIS_ADDR: "redis://10.0.0.11:6379"
      REDIS_PASSWORD: "${REDIS_AUTH}"
      # 采集各命令耗时分布（redis_commands_duration_seconds_total），便于分析 P99 慢命令
      REDIS_EXPORTER_INCL_SYSTEM_METRICS: "true"
      # 若需监控指定热点前缀 Key 数量可用 CHECK_KEYS，但严禁在千万 Key 库用 KEYS * 扫描
```

```yaml
# prometheus.yml 多实例统一抓取配置（通过 relabel 复用同一个 exporter 实例监控整套集群）
scrape_configs:
  - job_name: "redis_exporter_targets"
    scrape_interval: 15s
    static_configs:
      - targets:
          - redis://10.0.0.11:6379
          - redis://10.0.0.12:6379
          - redis://10.0.0.13:6379
    metrics_path: /scrape
    relabel_configs:
      - source_labels: [__address__]
        target_label: __param_target
      - source_labels: [__param_target]
        target_label: instance
      - target_label: __address__
        replacement: 10.0.0.50:9121
```

---

## 面向 SRE 的生产级 Prometheus 告警阈值基线

告警设计应严格区分 **Warning（需工作日介入优化）** 与 **Critical（P1 立刻电话/钉钉/PagerDuty 响应）**，避免告警疲劳：

| 监控维度 | 核心指标 / PromQL 表达式 | Warning 阈值 | Critical 阈值 | 根因排查方向 |
| :--- | :--- | :--- | :--- | :--- |
| **实例存活** | `redis_up == 0` | — | 持续 30s | 进程 OOM 被杀、网络中断、机器宕机 |
| **内存水位** | `redis_memory_used_bytes / redis_memory_max_bytes` | > 80% 持续 5m | > 90% 持续 2m | BigKey 暴增、无 TTL 泄漏、需扩容分片 |
| **内存碎片** | `redis_mem_fragmentation_ratio` | > 1.8 且 RSS > 2GB | < 1.0（触发 Swap） | 开启 `activedefrag` 或扩容降 Swap |
| **主线程 CPU** | `rate(redis_cpu_user_seconds_total[1m]) + rate(redis_cpu_sys_seconds_total[1m])` | > 0.70 持续 3m | > 0.85 持续 1m | 慢命令、HotKey、Lua 死循环、连接风暴 |
| **连接数压力** | `redis_connected_clients / redis_config_maxclients` | > 75% | > 90% 或 `increase(redis_rejected_connections_total[1m]) > 0` | 客户端连接泄漏、未复用连接池 |
| **缓存命中率** | `rate(redis_keyspace_hits_total[5m]) / (rate(redis_keyspace_hits_total[5m]) + rate(redis_keyspace_misses_total[5m]))` | < 85% 持续 5m | < 70% 持续 5m | 缓存穿透攻击、大面积过期、频繁驱逐 |
| **主从断连/延迟** | `redis_master_link_up == 0` 或 `redis_master_repl_offset - redis_connected_slave_offset_bytes` | 偏移差 > 50MB 持续 2m | 断连 > 30s 或偏移差 > 200MB | 网络抖动、从库慢查询/持久化卡顿 |
| **Fork 阻塞** | `redis_latest_fork_usec / 1000` | > 50ms | > 200ms | 关闭 THP、拆分大实例、从库持久化 |
| **持久化失败** | `redis_rdb_last_bgsave_status == 0` 或 `redis_aof_last_bgrewrite_status == 0` | — | 立即触发 | 磁盘写满、`overcommit_memory` 未开 |

### 关键 Prometheus Alerting Rules 示例

```yaml
groups:
  - name: redis-production-alerts
    rules:
      - alert: RedisInstanceDown
        expr: redis_up == 0
        for: 30s
        labels:
          severity: critical
        annotations:
          summary: "Redis 实例失联: {{ $labels.instance }}"
          description: "实例连续 30 秒无法采集，请立即检查进程状态与 Sentinel 切换日志。"

      - alert: RedisMemoryUsageCritical
        expr: (redis_memory_used_bytes / redis_memory_max_bytes) > 0.90 and redis_memory_max_bytes > 0
        for: 2m
        labels:
          severity: critical
        annotations:
          summary: "Redis 内存使用率超 90%: {{ $labels.instance }}"
          description: "当前内存水位 {{ $value | humanizePercentage }}，存在 OOM 或大规模驱逐风险。"

      - alert: RedisRejectedConnections
        expr: increase(redis_rejected_connections_total[1m]) > 0
        for: 0m
        labels:
          severity: critical
        annotations:
          summary: "Redis 出现拒绝连接: {{ $labels.instance }}"
          description: "最近 1 分钟拒绝了 {{ $value }} 次建连请求，连接数已达 maxclients 上限。"

      - alert: RedisSlowlogSpike
        expr: increase(redis_slowlog_last_id[5m]) > 50
        for: 1m
        labels:
          severity: warning
        annotations:
          summary: "Redis 慢查询突增: {{ $labels.instance }}"
          description: "最近 5 分钟新增 {{ $value }} 条慢查询，请执行 SLOWLOG GET 20 排查。"
```
