## 故障一：线上 OOM（`OOM command not allowed when used memory > 'maxmemory'`）

### 典型症状
业务写入大面积报错 `OOM command not allowed`，监控显示 `used_memory >= maxmemory`，常见于 `maxmemory-policy` 为 `noeviction`（或配置了 `volatile-*` 但大量 Key 没设 TTL）。

### 应急止血 SOP（按优先顺序执行）

```bash
# 1. 立即确认内存构成、淘汰策略与 Key 过期分布
redis-cli INFO memory | grep -E "used_memory_human|maxmemory_human|mem_fragmentation_ratio|maxmemory_policy"
redis-cli INFO keyspace

# 2. 若宿主机物理内存仍有充足富余（留足 30% 给 COW），先临时在线调大 maxmemory 止血
redis-cli CONFIG SET maxmemory 14gb

# 3. 若实例定位是纯缓存且误配了 noeviction，立即在线切换为 allkeys-lfu / allkeys-lru
redis-cli CONFIG SET maxmemory-policy allkeys-lfu

# 4. 排查是否被客户端输出缓冲区（Pub/Sub、MONITOR 或异常慢读大 Key）吃满内存
redis-cli CLIENT LIST | awk '{for(i=1;i<=NF;i++) if($i~/^(addr|omem|cmd)=/) printf "%s ", $i; print ""}' \
  | sort -t= -k3 -nr | head -n 10
```

**事后根治**：对从库 RDB 做离线 BigKey 分析（`rdbtools` / `rdr`），排查近期上线版本是否遗漏 TTL，强制在研发规范中要求所有缓存 Key 必须带 TTL，并将单实例大库拆分为 Cluster 多分片。

---

## 故障二：Redis CPU 飙至 100% 且全站响应超时

### 典型症状
`top -H` 看到 `redis-server` 主线程 CPU 持续 99%~100%，监控 QPS 反而暴跌，业务全面超时。

### 3 分钟快速定位与止血流程

```bash
# 1. 第一时间看慢查询（抓 KEYS * / HGETALL / SMEMBERS / 大 Lua 脚本）
redis-cli SLOWLOG GET 20

# 2. 查看正在执行及异常高频命令分布，计算每秒增量
redis-cli INFO commandstats | sort -t= -k4 -nr | head -n 15

# 3. 排查当前连接来源，是否被异常客户端或死循环 Lua 卡住
redis-cli CLIENT LIST | head -n 30
# 若发现单个异常应用节点打死集群，可临时踢掉其连接或封禁来源 IP
# redis-cli CLIENT KILL ADDR 10.0.2.35:51422

# 4. 怀疑热 Key 打爆单核（LFU 策略下可用 --hotkeys，否则在从库短时采样或看 Proxy 监控）
redis-cli --hotkeys -i 0.1
```

**紧急止血手段**：
- 慢命令所致 → 通知业务回滚/开关降级，ACL 禁用高危命令。
- 死循环 Lua 所致 → 立刻执行 `SCRIPT KILL`（见上一章）。
- 突发 HotKey 所致 → 应用紧急开启本地内存缓存（Caffeine/内存 Map）或网关层对该热点接口限流，再上线 Key 分片副本打散。
- 内存碎片整理打满 CPU → 临时关闭 `CONFIG SET activedefrag no`。

---

## 故障三：连接数打满（`ERR max number of clients reached`）

### 典型症状
应用日志狂刷 `max number of clients reached`，监控 `connected_clients` 紧贴 `maxclients`（默认 10000，且受宿主机 `ulimit -n` 限制），`rejected_connections` 飙升。

### 根因与治理命令

```bash
# 1. 统计各来源 IP 占用连接数 Top 15，秒级锁定连接泄漏的应用服务
redis-cli CLIENT LIST | grep -oE 'addr=[0-9.]+' | sort | uniq -c | sort -nr | head -n 15

# 2. 统计空闲时间超过 300 秒的僵尸连接占比
redis-cli CLIENT LIST | awk -F'idle=' '{print $2}' | awk '$1 > 300 {cnt++} END {print "idle>300s:", cnt}'

# 3. 应急扩容 maxclients（前提：进程文件描述符上限 /proc/<pid>/limits 足够大）
redis-cli CONFIG SET maxclients 20000

# 4. 开启服务端空闲连接自动回收（默认 0 永不关闭，生产建议设 300~600 秒）与 TCP 探活
redis-cli CONFIG SET timeout 300
redis-cli CONFIG SET tcp-keepalive 60
```

**排查重点**：短连接风暴（每次请求新建 Redis 连接未走连接池）、业务扩容数百个 Pod 后连接池 `MaxActive × Pod数` 撑破上限、或者 `BLPOP`/PubSub 阻塞连接未正确释放。

---

## 故障四：主从频繁全量同步与复制死循环风暴

### 典型症状
主库日志反复打印 `Synchronization with replica ... succeeded` 后几分钟又 `Client closed connection / Client reached output buffer limit`，主库 CPU、磁盘 I/O 与网卡周期性尖峰。

### 四大核心诱因与排查修复

| 诱因 | 日志特征 | 根治配置 |
| :--- | :--- | :--- |
| **`client-output-buffer-limit replica` 偏小** | `scheduled to be closed ASAP for overcoming of output buffer limits` | 调大至 `512mb 256mb 120`（大写入库可设 `1gb 512mb 180`） |
| **`repl-backlog-size` 偏小** | 每次闪断后均提示 `Partial resynchronization not accepted` | 调大至 `256mb ~ 512mb`，防止偏移量被迅速覆盖 |
| **`repl-timeout` 超时** | `Timeout receiving bulk data from MASTER` | 调大至 `120` 秒，并关闭主库 THP 降低 Fork 阻塞 |
| **高写入下从库负载过高** | 从库慢查询/大 RDB 持久化导致消费主库流太慢 | 拆分只读流量、主库开启无盘复制 `repl-diskless-sync yes` |

```bash
# 在线热调防复制风暴关键参数（无需重启，记得 CONFIG REWRITE）
redis-cli CONFIG SET repl-backlog-size 268435456
redis-cli CONFIG SET client-output-buffer-limit "replica 536870912 268435456 120"
redis-cli CONFIG SET repl-timeout 120
redis-cli CONFIG REWRITE
```

---

## 故障五：哨兵误切换与脑裂后的数据核对与恢复流程

### 常见误切换诱因
- `down-after-milliseconds` 设置过小（如 1000ms），主库一次 1.5 秒的 Fork/大 Key 阻塞即触发主从切换。
- 宿主机网络瞬时丢包或云盘挂起导致哨兵心跳超时。

### 脑裂事故发生后的黄金恢复 SOP

一旦确认发生了**旧主在隔离期间仍接收了写入、随后被降级并清空**的脑裂事件，切勿慌乱直接覆盖旧主持久化文件，应立即按以下四步抢救数据：

1. **立刻冻结现场备份**：第一时间检查旧主节点在被重新全量同步**之前**是否还留有旧 AOF/RDB 快照或磁盘副本（若配置了 `min-replicas-to-write 1`，脑裂窗口内写入已被拒绝，可先查业务报错日志确认是否有实际成功写入）。
2. **拉起离线隔离实例还原旧主快照**：在独立测试机启动一个临时 Redis 实例加载旧主分离前的 AOF/RDB，严禁直接覆盖线上新主。
3. **差异比对与定向回补**：使用开源比对工具（如 `redis-full-check` / `RedisShake`）对比“旧主隔离快照”与“当前新主”的差异 Key 集合，结合业务时间戳（`update_time`）或源头 MySQL 数据库判定最终真值，仅把确认丢失且有效的数据回补到线上新主。
4. **永久加固防复发**：
   - 全集群统一补齐防脑裂双参数 `min-replicas-to-write 1` 与 `min-replicas-max-lag 10`（配套 1 主 2 从）；
   - 将 `sentinel down-after-milliseconds` 合理设为 `5000~10000`；
   - 核查所有业务客户端均已升级为 Sentinel 感知模式，并在上线前演练 `SENTINEL failover`。
