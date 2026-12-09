## Pipeline 批量打包：突破网络 RTT 吞吐瓶颈

Redis 单条内存命令执行耗时通常仅 1~10 微秒，但在跨机房或同城内网下，一次网络往返时间（RTT）往往高达 **0.3ms ~ 2ms**。如果串行发送 1,000 条 `GET` 命令，99% 的时间都浪费在网络等待上（总耗时 ~500ms）。

**Pipeline（管道）**允许客户端一次性把多条无依赖命令写入 TCP 缓冲区发送给服务端，服务端按顺序执行后将所有响应打包一次性写回，将 1,000 次 RTT 压缩为 **1 次 RTT**，吞吐可暴涨 10~30 倍。

```go
// Go go-redis 使用 Pipeline 批量写入与读取（控制单批 200~500 条）
pipe := rdb.Pipeline()
cmds := make([]*redis.StringCmd, 0, len(ids))
for _, id := range ids {
    cmds = append(cmds, pipe.Get(ctx, "user:profile:"+id))
}
_, err := pipe.Exec(ctx)
if err != nil && err != redis.Nil {
    return err
}
for i, cmd := range cmds {
    val, _ := cmd.Result()
    _ = val // 按顺序读取对应结果
    _ = i
}
```

### Pipeline 生产三大铁律

1. **严禁单批塞入过大命令数**：单次 Pipeline 建议控制在 **100 ~ 500 条命令**（总字节不超过 1MB）。若一次性塞 10 万条命令，不仅会在服务端撑爆 `client-output-buffer-limit`，还会持续霸占单线程数百毫秒造成其他请求超时。
2. **Pipeline 不保证原子性**：服务端执行管道内命令期间，仍会穿插执行其他客户端发来的命令；如需原子性必须使用 Lua 脚本。
3. **Cluster 模式注意按槽位分组**：原生 `Pipeline` 跨多个分片节点时，现代 SDK（如 Go `go-redis` / Java Lettuce）会自动按槽位把命令拆分到对应主节点并发发送，但仍要注意避免大批量跨节点请求打爆某一个热点分片。

---

## Redis 事务：`MULTI` / `EXEC` / `WATCH` 与非回滚本质

Redis 事务通过 `MULTI` 开启、命令排队入队、`EXEC` 一次性连续执行，期间不会被其他客户端命令打断。配合 `WATCH` 可实现 **CAS 乐观锁**（在 `EXEC` 执行前，若被监视的 Key 被任何其他客户端修改，则整个事务直接放弃执行并返回 `nil`）。

```bash
# 经典库存扣减乐观锁流程
WATCH sku:stock:1001
val=$(GET sku:stock:1001)
# 客户端校验 val >= 1 后开启事务
MULTI
DECR sku:stock:1001
RPUSH order:queue "uid:42:sku:1001"
EXEC
# 若期间 sku:stock:1001 被他人修改，EXEC 返回 (nil)，业务层捕获后重试
```

### 必须厘清的常见误区：Redis 事务不支持关系型回滚（Rollback）

Redis 官方刻意不实现类似 MySQL Undo Log 的回滚机制（为了保持核心极简与高性能），两种错误场景表现截然不同：

| 错误类型 | 典型示例 | Redis 行为 |
| :--- | :--- | :--- |
| **入队期语法错误** | 命令名拼错、参数个数不合法（`SET k`） | 整个事务被标记失败，`EXEC` 时**所有命令均不执行** |
| **执行期运行时错误** | 对 `String` 类型 Key 执行 `INCR`（值为非数字）或 `LPUSH` | 仅该条报错命令失败，**事务内其余合法命令全部继续成功执行，不会回滚** |

因此，在现代高并发生产系统中，涉及“先读后算再写”的复杂原子逻辑，**几乎全部用 Lua 脚本替代 `WATCH + MULTI/EXEC`**（既少一次网络往返，又避免了高竞争下 `WATCH` 频繁重试失效）。

---

## Lua 脚本原子化最佳实践：`SCRIPT LOAD` + `EVALSHA`

Redis 内嵌 Lua 解释器，整个脚本作为一个不可分割的整体在主线程中执行，天然满足**强原子性、零并发交错、减少多轮 RTT**。

### 生产拒绝直接高频调用 `EVAL`

每次调用 `EVAL "<完整脚本文本>" ...` 都会在网络上重复传输大段脚本源码并消耗带宽。生产最佳实践是启动时通过 `SCRIPT LOAD` 预加载脚本，获取其 40 位 SHA1 摘要，之后所有请求只发送 40 字节的 **`EVALSHA`**（现代客户端 SDK 如 go-redis `redis.NewScript` 会自动封装 `EVALSHA` + `NOSCRIPT` 自动回退 `EVAL` 逻辑）：

```bash
# 1. 预加载库存原子扣减脚本（防超卖）
SHA=$(redis-cli SCRIPT LOAD '
local stock = tonumber(redis.call("GET", KEYS[1]) or "0")
local need = tonumber(ARGV[1])
if stock < need then
    return -1
end
return redis.call("DECRBY", KEYS[1], need)
')
echo "Script SHA1: ${SHA}"

# 2. 业务高频调用（仅传 40 字节 SHA1 + Key + 参数）
redis-cli EVALSHA "${SHA}" 1 sku:stock:1001 2
```

### Redis 7.0+ 新特性：Redis Functions

`SCRIPT LOAD` 的脚本仅保存在内存脚本缓存中，重启或主从切换后会丢失。Redis 7.0 引入了 **`FUNCTION LOAD` / `FCALL`**，将脚本作为一等公民持久化到 RDB/AOF 并自动同步给所有从库，大幅简化多语言微服务的脚本版本治理。

---

## 防范长耗时 Lua 脚本卡死单线程

由于 Lua 脚本执行期间会**完全独占 Redis 主线程**，写坏的死循环或超大 `for` 循环脚本会瞬间把整个实例拖死。

```conf
# Lua 脚本最大执行超时阈值（默认 5000 毫秒，生产建议收紧至 1000~2000ms）
lua-time-limit 2000
```

### 当 Lua 脚本超过 `lua-time-limit` 会发生什么？

Redis **并不会**自动强杀脚本（防止破坏写操作的原子性），而是开始对其他所有客户端返回 `BUSY Redis is busy running a script...` 报错，并仅放行 `SCRIPT KILL` 和 `SHUTDOWN NOSAVE` 两条救援命令：

```bash
# 1. 如果卡死的脚本尚未执行过任何写命令（纯读脚本），可立即安全终止
redis-cli SCRIPT KILL

# 2. 如果卡死的脚本已经执行了写命令，SCRIPT KILL 会被拒绝报错 UNKILLABLE
# 此时唯一止血方式是强制下线实例（触发哨兵/集群切换），并修完脚本再恢复
redis-cli SHUTDOWN NOSAVE
```

### Lua 脚本编写五大生产禁令

1. **所有操作的 Key 必须通过 `KEYS[]` 数组显式传入**：禁止在脚本内部动态拼接未声明的 Key 名，否则在 **Redis Cluster** 下会直接违反槽位校验或绕过路由导致数据错乱。
2. **严禁使用随机或非确定性逻辑写数据**（如依赖宿主机时间 `os.time()`）：所有时间戳或随机 ID 必须由调用方通过 `ARGV[]` 传入，保证主从复制与 AOF 重放严格幂等。
3. **严禁在 Lua 内部循环调用 `KEYS *` 或遍历无界大集合**，所有循环必须设置明确上界。
4. **提前把常用局部变量用 `local` 声明**，禁止声明 Lua 全局变量（Redis 沙箱会直接报错拒绝）。
5. **Redis Cluster 下所有 `KEYS[]` 必须命中同一槽位**：跨键脚本请统一使用 `{HashTag}` 绑定同一分片。
