## GMP 调度模型核心认知

![Go GMP 调度器与 Goroutine 并发模型](/manual-assets/diagrams/go-gmp-scheduler.svg)

Go 并发轻量高效的基石是用户态调度器 **GMP 模型**：

- **G（Goroutine）**：协程实例，初始栈仅约 2 KB，可按需动态扩缩容，单机轻松承载数十万并发。
- **M（Machine）**：操作系统内核线程，真正执行指令的载体。
- **P（Processor）**：逻辑处理器与本地运行队列（Local Run Queue），数量默认等于 `runtime.GOMAXPROCS(0)`（容器环境中务必注意 CPU Limit 配额，建议引入 `uber-go/automaxprocs` 或显式设置 `GOMAXPROCS`，防止宿主机 64 核下在 2 核 Pod 中引发严重上下文切换抖动）。

当某个 G 陷入网络 I/O（经由 netpoller 异步挂起）时，M 不会阻塞，P 会立即调度队列中的下一个 G；当 G 触发同步系统调用（如 CGO 或磁盘阻塞 syscall）时，P 会与该 M 解绑并迁移到其他空闲 M，从而维持高吞吐。

## Channel 语义与“由发送方关闭”原则

Channel 按缓冲区分为**无缓冲（同步交接，发送与接收必须同时就绪）**与**有缓冲（异步队列，满时阻塞写、空时阻塞读）**。清晰掌握各状态下的读写关闭行为是避免死锁与 panic 的前提：

| Channel 状态 | 发送 `ch <- v` | 接收 `v, ok := <-ch` | 关闭 `close(ch)` |
| --- | --- | --- | --- |
| `nil` | 永久阻塞 | 永久阻塞 | `panic` |
| 正常开启 | 队列满则阻塞 | 队列空则阻塞 | 正常关闭 |
| 已关闭 | **`panic`** | 读完残余元素后立即返回零值与 `ok=false` | **`panic`** |

**铁律**：**永远由发送方（Producer）关闭 Channel，绝不由接收方关闭**；如果有多个发送方，不要让它们各自去 `close`，而是通过额外的 `done` 信号通道或等待所有发送方 `wg.Wait()` 完成后由协调协程统一关闭。

## 常见 Goroutine 泄漏场景与防范

Goroutine 不会在没有引用时被 GC 自动回收——只要它卡在 Channel 发送、接收或锁等待上，就会永久滞留内存并拖垮进程。

```go
// 泄漏示范：超时后调用方直接 return，无人接收 ch，子协程永久阻塞在 ch <- res
func leakyFetch(ctx context.Context) (string, error) {
	ch := make(chan string) // 无缓冲！
	go func() {
		res := slowRPC()
		ch <- res // 若 ctx 已超时返回，此处永久卡死！
	}()
	select {
	case res := <-ch:
		return res, nil
	case <-ctx.Done():
		return "", ctx.Err()
	}
}

// 正确修复：缓冲区设为 1，或发送时同时监听 ctx.Done()
func safeFetch(ctx context.Context) (string, error) {
	ch := make(chan string, 1) // 即使接收方已离开，发送也能立即写入缓冲并退出协程
	go func() {
		res := slowRPC()
		select {
		case ch <- res:
		case <-ctx.Done():
		}
	}()
	select {
	case res := <-ch:
		return res, nil
	case <-ctx.Done():
		return "", ctx.Err()
	}
}
```

## `select` 多路复用与 `context` 级联取消

`select` 在多个就绪分支间采用**伪随机均匀选择**，防止饥饿。在循环超时控制中，注意不要在热循环里直接滥用 `time.After`（Go 1.23 前底层 Timer 不会在到期前被 GC 回收，高 QPS 下易堆积内存）；推荐复用 `time.NewTimer` 并确保 `Stop()`。

`context.Context` 是 Go 跨 API 边界传递**取消信号、截止时间与请求级元数据**的标准载体：

```go
func callDownstream(parentCtx context.Context, reqID string) error {
	// 派生 2 秒超时上下文；必须 defer cancel() 防止父上下文长期存活时泄漏定时器与子节点
	ctx, cancel := context.WithTimeoutCause(parentCtx, 2*time.Second, errors.New("downstream rpc timeout"))
	defer cancel()

	// 下游函数均应将 ctx 作为第一个参数，且严禁将 ctx 存储在结构体字段中
	return doWork(ctx, reqID)
}
```

- `context.WithCancel`：手动触发级联取消，适合主任务终止时关闭所有派生后台子任务。
- `context.WithTimeout` / `context.WithDeadline`：到期自动取消，父级提前取消时子级也会立即同步取消。
- `context.WithoutCancel`（Go 1.21+）：需要保留 `trace_id` 等 Value 但不被 HTTP 请求结束中断的异步审计场景（务必同时配合独立超时控制）。

## 实战：带上下文取消的固定规模 Worker Pool

生产环境中绝不可为每个输入元素无节制地 `go handle(item)`（流量尖峰瞬间打爆下游 DB 与内存），应使用固定规模 Worker Pool 控制并发度：

```go
package pool

import (
	"context"
	"sync"
)

type Job struct {
	ID      int64
	Payload string
}

type Result struct {
	JobID int64
	Err   error
}

// RunPool 启动固定数量的 worker 处理 jobs，支持 ctx 取消并在全部完成后关闭结果通道
func RunPool(ctx context.Context, workers int, jobs <-chan Job, fn func(context.Context, Job) error) <-chan Result {
	results := make(chan Result, workers)
	var wg sync.WaitGroup

	for range workers {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for {
				select {
				case <-ctx.Done():
					return
				case job, ok := <-jobs:
					if !ok {
						return
					}
					err := fn(ctx, job)
					select {
					case results <- Result{JobID: job.ID, Err: err}:
					case <-ctx.Done():
						return
					}
				}
			}
		}()
	}

	// 协调协程：所有 worker 退出后关闭 results，遵循发送方关闭原则
	go func() {
		wg.Wait()
		close(results)
	}()

	return results
}
```

### 并发设计自检清单

- 每启动一个 `go func()`，必须明确回答：**它什么时候退出？谁来保证它退出？**
- 禁止用 `time.Sleep` 等待并发任务完成，始终使用 `sync.WaitGroup` 或 Channel 同步。
- 压测期间定期采集 `/debug/pprof/goroutine?debug=1`，确认 Goroutine 数量在流量回落后能恢复基线。
