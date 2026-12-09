## 并发同步原语选型全景

Go 虽提倡“不要通过共享内存来通信，而要通过通信来共享内存”，但在保护内部缓存、统计计数器、连接池状态等局部临界区时，`sync` 与 `sync/atomic` 往往比 Channel 更直观、开销更低。

| 原语 | 适用场景 | 常见误用与注意事项 |
| --- | --- | --- |
| `sync.Mutex` | 通用临界区保护，读写比例相近或写多读少 | **不可重入**（同一协程二次加锁立即死锁）；不可按值拷贝 |
| `sync.RWMutex` | 显著**读多写少**（如本地配置缓存、路由表） | 写锁会阻塞后续读锁防止写饥饿；严禁在持读锁时递归重入读锁 |
| `sync.WaitGroup` | 等待一组 Goroutine 全部结束 | 传参必须传 `*sync.WaitGroup`；`Add(1)` 必须在 `go` 之前调用 |
| `sync.Once` | 进程生命周期内仅初始化一次（如单例客户端） | 回调内发生 panic 也算“已执行”；可用 `sync.OnceValue` 简化取值 |
| `sync.Map` | 键集合相对稳定且**读远大于写**，或多核操作不相交键 | 普通 CRUD 并发 map 用 `RWMutex + map` 通常更快且类型安全 |
| `sync.Pool` | 高频分配/释放的临时对象复用（如 `bytes.Buffer`） | GC 时可能随时清空缓存，**绝不可用于存放数据库连接等长生命周期资源** |
| `sync/atomic` | 单个整型/布尔/指针的无锁原子更新（指标、开关） | Go 1.19+ 优先使用 `atomic.Int64`、`atomic.Bool`、`atomic.Pointer[T]` |

## `Mutex`、`WaitGroup` 与 `Once` 实战规范

临界区应尽量短小，切忌在持有锁期间执行网络 RPC 或慢 I/O，否则会引发全局排队雪崩。

```go
package cache

import (
	"sync"
	"sync/atomic"
)

type SafeStore struct {
	mu    sync.RWMutex
	items map[string]string
	hits  atomic.Int64 // 高频计数用原子操作，避免竞争写锁
}

func NewSafeStore() *SafeStore {
	return &SafeStore{items: make(map[string]string)}
}

func (s *SafeStore) Get(key string) (string, bool) {
	s.mu.RLock()
	val, ok := s.items[key]
	s.mu.RUnlock() // 极短临界区可手动解锁，复杂分支则用 defer s.mu.RUnlock()
	if ok {
		s.hits.Add(1)
	}
	return val, ok
}

func (s *SafeStore) Set(key, val string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.items[key] = val
}
```

### `sync.Pool` 降低 GC 压力的正确姿势

使用 `sync.Pool` 复用字节缓冲区时，**归还前必须 `Reset()`**，并限制最大容量阈值，防止某次超大请求产生的 64 MB 缓冲区长期滞留在 Pool 中拉高常驻内存。

```go
var bufPool = sync.Pool{
	New: func() any {
		return new(bytes.Buffer)
	},
}

func formatPayload(msg string) []byte {
	buf := bufPool.Get().(*bytes.Buffer)
	buf.Reset()
	defer func() {
		if buf.Cap() <= 64*1024 { // 超过 64KB 直接丢弃交由 GC 回收
			bufPool.Put(buf)
		}
	}()

	buf.WriteString("prefix:")
	buf.WriteString(msg)
	// 返回拷贝，绝不能直接返回 buf.Bytes()（底层数组即将被下次 Get 覆写）
	return bytes.Clone(buf.Bytes())
}
```

## `errgroup.Group` 并发聚合与快速失败

在接口聚合（BFF）场景中，经常需要并发拉取用户资料、订单列表、权益信息，并在任一核心依赖失败时立即取消其余下游请求。使用官方扩展库 `golang.org/x/sync/errgroup` 是最干净的工程解法：

```go
package bff

import (
	"context"

	"golang.org/x/sync/errgroup"
)

type Dashboard struct {
	Profile string
	Orders  []string
	Points  int64
}

func LoadDashboard(ctx context.Context, uid int64) (*Dashboard, error) {
	// WithContext 返回派生 ctx：任一子任务返回非 nil error 时，ctx 会立即取消
	g, gCtx := errgroup.WithContext(ctx)
	g.SetLimit(4) // 限制最大并发协程数，保护下游

	var res Dashboard
	// 各协程写入独立字段，无共享写入冲突
	g.Go(func() error {
		p, err := fetchProfile(gCtx, uid)
		if err != nil {
			return err
		}
		res.Profile = p
		return nil
	})

	g.Go(func() error {
		orders, err := fetchOrders(gCtx, uid)
		if err != nil {
			return err
		}
		res.Orders = orders
		return nil
	})

	g.Go(func() error {
		pts, err := fetchPoints(gCtx, uid)
		if err != nil {
			return err
		}
		res.Points = pts
		return nil
	})

	// Wait 会等待所有已启动协程退出，并返回首个非 nil 错误
	if err := g.Wait(); err != nil {
		return nil, err
	}
	return &res, nil
}
```

## 竞态检测器 `go test -race` 线上级防线

数据竞争（Data Race）指两个及以上 Goroutine 并发访问同一内存地址、至少有一个为写操作且缺少同步机制。Go 内置基于 ThreadSanitizer 的竞态检测器，应在 **CI 流水线中强制开启**：

```bash
# 运行全部单测并开启竞态检测（Windows/Linux/macOS 需启用 CGO_ENABLED=1）
go test -race -count=1 ./...

# 也可编译带竞态检测的二进制用于预发环境灰度回归（注意会有约 2-5x 内存与 CPU 开销）
go build -race -o bin/api-race ./cmd/api
```

### 排查竞态报告的实用要点

- `WARNING: DATA RACE` 输出会精准给出**冲突写入堆栈**与**先前并发读/写堆栈**以及对应 Goroutine 创建点，顺藤摸瓜即可定位未加锁的共享变量。
- 注意 `-race` 是**动态检测工具**，只能捕获实际被测试路径执行到的并发交错；编写并发单测时应构造多协程并发调用并搭配 `t.Parallel()` 提高覆盖概率。
- 使用 `go vet ./...` 可静态拦截值拷贝 `sync.Mutex` / `sync.WaitGroup`（`copylocks`）等常见低级错误。
