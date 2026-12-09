## Go 1.22+ 标准库路由增强

自 Go 1.22 起，`net/http.ServeMux` 原生支持 **HTTP Method 匹配** 与 **路径通配参数 `{id}`**，在中小规模微服务、管理后台及轻量网关中已完全可以直接使用零依赖标准库。

```go
package main

import (
	"encoding/json"
	"net/http"
)

func newMux() *http.ServeMux {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("ok"))
	})
	mux.HandleFunc("GET /api/v1/orders/{id}", getOrderHandler)
	mux.HandleFunc("POST /api/v1/orders", createOrderHandler)
	return mux
}

func getOrderHandler(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id") // 提取路径参数
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	_ = json.NewEncoder(w).Encode(map[string]string{"order_id": id})
}
```

**注意事项**：读取客户端 JSON Body 时，务必使用 `http.MaxBytesReader(w, r.Body, 1<<20)` 限制最大体积（如 1 MB），防止恶意超大请求耗尽内存。

## `http.Server` 必配超时，切勿裸用 `http.ListenAndServe`

直接调用 `http.ListenAndServe(":8080", mux)` 会使用默认零超时配置，极易遭受慢速攻击（Slowloris）或僵尸连接耗尽文件描述符。生产服务必须显式构造 `http.Server`：

```go
srv := &http.Server{
	Addr:              ":8080",
	Handler:           handler,
	ReadHeaderTimeout: 5 * time.Second,  // 防止慢速发送 Header 攻击（最核心）
	ReadTimeout:       15 * time.Second, // 读取完整请求（含 Body）的上限
	WriteTimeout:      30 * time.Second, // 从读完 Header 到写完响应的上限（SSE/流式接口需放宽或用 ResponseController）
	IdleTimeout:       60 * time.Second, // Keep-Alive 空闲连接回收时间
	MaxHeaderBytes:    1 << 20,          // 限制 Header 最大 1MB
}
```

| 超时参数 | 覆盖阶段 | 生产典型值与说明 |
| --- | --- | --- |
| `ReadHeaderTimeout` | 读取 HTTP 请求头 | `3s–5s`，防御 Slowloris 的第一道防线 |
| `ReadTimeout` | 读取整个请求（头 + 体） | `10s–30s`，文件上传接口可按路由使用 `http.ResponseController` 动态调整 |
| `WriteTimeout` | 业务处理 + 响应写出 | 需略大于接口最大处理 SLA；长连接流式推送应设为 0 并改用 `context` 控时 |
| `IdleTimeout` | Keep-Alive 连接空闲等待 | `60s–90s`，配合上游网关（如 Nginx/ALB）保持略大于上游配置以避免 502 竞态 |

## 可复用 `http.Client` 连接池与 `resp.Body` 陷阱

**切忌直接使用 `http.DefaultClient`（默认无超时）**，也不要在每次请求时都 `new(http.Client)`（会导致底层 TCP 连接池无法复用，瞬间耗尽 `TIME_WAIT` 端口）。应在进程初始化阶段创建并全局复用配置好的 `http.Client`：

```go
var apiClient = &http.Client{
	Timeout: 10 * time.Second, // 包含建连、发送与读完 Body 的总超时
	Transport: &http.Transport{
		DialContext: (&net.Dialer{
			Timeout:   3 * time.Second,
			KeepAlive: 30 * time.Second,
		}).DialContext,
		MaxIdleConns:          200, // 全局最大空闲连接数
		MaxIdleConnsPerHost:   50,  // 单目标 Host 最大空闲连接（默认仅 2，高并发必调大！）
		MaxConnsPerHost:       200, // 单 Host 最大并发连接上限
		IdleConnTimeout:       90 * time.Second,
		TLSHandshakeTimeout:   5 * time.Second,
		ResponseHeaderTimeout: 5 * time.Second,
	},
}

func fetchUser(ctx context.Context, url string) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	resp, err := apiClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer func() {
		// 必须先排空未读完的 Body 再 Close，否则该 TCP 连接无法放回 Keep-Alive 池复用
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
		_ = resp.Body.Close()
	}()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("unexpected status %d", resp.StatusCode)
	}
	return io.ReadAll(io.LimitReader(resp.Body, 2<<20))
}
```

## 洋葱模型中间件链

标准库中间件的通用签名为 `func(http.Handler) http.Handler`，通过组合函数按声明顺序包裹，实现 Recover、请求日志、鉴权、超时控制等横切关注点：

```go
type Middleware func(http.Handler) http.Handler

func Chain(h http.Handler, mws ...Middleware) http.Handler {
	for i := len(mws) - 1; i >= 0; i-- {
		h = mws[i](h)
	}
	return h
}

type statusWriter struct {
	http.ResponseWriter
	status int
}

func (sw *statusWriter) WriteHeader(code int) {
	sw.status = code
	sw.ResponseWriter.WriteHeader(code)
}

func AccessLog(logger *slog.Logger) Middleware {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			start := time.Now()
			sw := &statusWriter{ResponseWriter: w, status: http.StatusOK}
			next.ServeHTTP(sw, r)
			logger.Info("http request",
				"method", r.Method,
				"path", r.URL.Path,
				"status", sw.status,
				"latency_ms", time.Since(start).Milliseconds(),
			)
		})
	}
}
```

## `signal.NotifyContext` 与 `srv.Shutdown` 优雅停机

![Go HTTP 服务超时控制与优雅停机生命周期](/manual-assets/diagrams/go-http-graceful-shutdown.svg)

Kubernetes 滚动发布或进程重启时会先发送 `SIGTERM`。优雅停机确保服务立即停止接收新连接、等待在途请求在宽限期内处理完毕后再安全关闭数据库连接与日志缓冲：

```go
func runServer(srv *http.Server, logger *slog.Logger) error {
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	errCh := make(chan error, 1)
	go func() {
		logger.Info("http server listening", "addr", srv.Addr)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			errCh <- err
		}
	}()

	select {
	case err := <-errCh:
		return err
	case <-ctx.Done():
		logger.Info("shutdown signal received")
	}

	// 宽限期应略小于 K8s terminationGracePeriodSeconds（默认 30s）
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()

	if err := srv.Shutdown(shutdownCtx); err != nil {
		return fmt.Errorf("graceful shutdown failed: %w", err)
	}
	logger.Info("http server stopped cleanly")
	return nil
}
```
