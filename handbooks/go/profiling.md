## 安全暴露 `net/http/pprof` 诊断端点

`import _ "net/http/pprof"` 会自动将性能采样路由注册到 `http.DefaultServeMux`。**线上严禁把 `/debug/pprof/` 直接挂在公网业务端口上**（会暴露内存堆栈、环境变量甚至诱发 CPU 采样 DoS），正确做法是绑定到仅监听 `127.0.0.1` 或内网独立管理端口的专用 `ServeMux`：

```go
package main

import (
	"log/slog"
	"net/http"
	"net/http/pprof"
	"runtime"
	"time"
)

func startAdminServer(logger *slog.Logger) {
	// 按需开启阻塞与互斥锁竞争采样（默认 0 关闭；生产建议设置合理采样率以控制开销）
	runtime.SetBlockProfileRate(10000)     // 约每阻塞 10us 采样一次
	runtime.SetMutexProfileFraction(100)   // 约每 100 次锁竞争采样一次

	mux := http.NewServeMux()
	mux.HandleFunc("/debug/pprof/", pprof.Index)
	mux.HandleFunc("/debug/pprof/cmdline", pprof.Cmdline)
	mux.HandleFunc("/debug/pprof/profile", pprof.Profile)
	mux.HandleFunc("/debug/pprof/symbol", pprof.Symbol)
	mux.HandleFunc("/debug/pprof/trace", pprof.Trace)

	adminSrv := &http.Server{
		Addr:              "127.0.0.1:6060", // 仅本机/Sidecar/kubectl port-forward 访问
		Handler:           mux,
		ReadHeaderTimeout: 5 * time.Second,
	}
	go func() {
		if err := adminSrv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			logger.Error("admin pprof server exited", "err", err)
		}
	}()
}
```

## 常用 `pprof` 与 `trace` 线上采样命令

通过 `kubectl port-forward pod/order-api-xxx 6060:6060` 映射到本地后，即可无侵入抓取各类运行态画像：

```bash
# 1. CPU 采样（默认 30 秒，定位热点函数）
go tool pprof -http=:8081 "http://127.0.0.1:6060/debug/pprof/profile?seconds=30"

# 2. 堆内存常驻占用（inuse_space，定位内存泄漏）与累计分配（alloc_space，定位 GC 压力源）
go tool pprof -inuse_space -http=:8081 http://127.0.0.1:6060/debug/pprof/heap
go tool pprof -alloc_space -http=:8081 http://127.0.0.1:6060/debug/pprof/allocs

# 3. Goroutine 数量与堆栈聚合（debug=1 快速排查协程泄漏）
curl -s "http://127.0.0.1:6060/debug/pprof/goroutine?debug=1" | head -n 60

# 4. 锁竞争与阻塞分析
go tool pprof -http=:8081 http://127.0.0.1:6060/debug/pprof/mutex
go tool pprof -http=:8081 http://127.0.0.1:6060/debug/pprof/block

# 5. 对比两个时间点的堆快照（diff_base 是定位缓慢内存泄漏的利器）
curl -s http://127.0.0.1:6060/debug/pprof/heap > heap_t1.pb.gz
# 间隔 10 分钟后再次抓取
curl -s http://127.0.0.1:6060/debug/pprof/heap > heap_t2.pb.gz
go tool pprof -http=:8081 -diff_base=heap_t1.pb.gz heap_t2.pb.gz

# 6. 抓取 5 秒执行跟踪（Trace），定位调度延迟、STW 与 syscall 卡顿
curl -s "http://127.0.0.1:6060/debug/pprof/trace?seconds=5" > trace.out
go tool trace trace.out
```

### 火焰图（Flame Graph）与 `top` 指标解读

在 `go tool pprof -http` 的 Web 界面切换到 `VIEW -> Flame Graph` 时：

- **纵轴**表示调用栈深度，**横轴宽度**表示该函数及其子调用占总采样的时间/内存比例（与时间先后无关）。
- **平顶宽柱（Wide Plateau）**通常是真正的性能瓶颈——函数自身消耗大且没有继续展开给子调用。
- `flat` 代表函数**自身**耗时/分配，`cum` 代表函数**及其所有下游调用**的累计耗时/分配；优化时优先关注 `flat` 高且属于业务代码或序列化/正则/反射的热点。

## 逃逸分析（Escape Analysis）

对象若能分配在 Goroutine 栈上，函数返回即自动回收、完全零 GC 负担；一旦发生“逃逸”分配到堆上，就会增加 GC 扫描与回收成本。编译期可通过 `-gcflags="-m"` 查看逃逸决策：

```bash
# 查看逃逸分析与内联决策（-m -m 可输出更详细原因）
go build -gcflags="-m" ./internal/service/...
```

常见导致意外堆逃逸的写法：

1. **返回局部变量指针**：`return &User{...}`。
2. **装箱为 `any` / 接口类型**：例如频繁调用 `fmt.Sprintf`、`slog.Info("msg", "k", v)`（高热路径改用 `strconv` 与 `slog.LogAttrs`）。
3. **切片动态扩容或大小未知**：`make([]byte, n)` 中 `n` 在编译期不可知或超出栈帧阈值。
4. **闭包捕获并修改外层变量**，或将指针写入 Channel / Map / 全局变量。

## GC 调优：`GOGC` 与容器必配 `GOMEMLIMIT`

Go 使用并发三色标记-清除垃圾回收器，STW（Stop-The-World）通常在亚毫秒级，真正影响服务尾延迟的往往是高分配速率引发的 **GC Assist 并发标记 CPU 抢占**。

| 环境变量 | 默认值 | 作用与生产调优策略 |
| --- | --- | --- |
| `GOGC` | `100` | 当新分配堆内存达到上次 GC 存活堆的 `100%` 时触发下次 GC；调大可降 CPU 但增内存 |
| `GOMEMLIMIT` | 无限制（Go 1.19+） | 为 Go 运行时设定**软内存上限**，防止容器 OOM Kill；建议设为容器 Memory Limit 的 **80%–85%** |

```yaml
# Kubernetes Deployment 生产推荐环境变量配置（假设容器内存限额为 2GiB）
env:
  - name: GOMEMLIMIT
    value: "1700MiB"
  - name: GOGC
    value: "100"
  - name: GOMAXPROCS
    value: "2"
```

### 线上性能排障四步法

1. **先看监控定方向**：区分是 CPU 飙高、RSS 持续增长（OOM）、还是尾延迟毛刺（P99 抖动）。
2. **对症抓取采样**：CPU 高抓 `profile`，内存涨用 `diff_base` 比对两次 `heap`，延迟抖动抓 `trace` + `mutex`/`block`。
3. **压低分配频率优先于调 GC 参数**：把热路径 `allocs/op` 降下来（预分配切片、复用 `sync.Pool`、减少 JSON/反射拷贝）往往比盲目调 `GOGC` 收益高一个数量级。
4. **注意 `GOMEMLIMIT` 抖动陷阱**：若常驻存活内存本身已接近 `GOMEMLIMIT`，GC 会高频连续触发导致 CPU 飙升（Death Spiral），此时必须先扩容内存或排查泄漏，而非继续压低 `GOMEMLIMIT`。
