## Prometheus RED 黄金指标与低基数标签原则

面向微服务接口的可观测性，首选 **RED 方法论**（Rate 请求速率、Errors 错误率、Duration 延迟分布），在 Prometheus 中对应三类核心指标类型：

| 指标类型 | 语义特征 | 典型用途 | PromQL 常见函数 |
| --- | --- | --- | --- |
| `Counter` | 单调递增（仅进程重启归零） | 请求总数、错误数、消息消费数 | `rate()`、`increase()` |
| `Gauge` | 可增可减的瞬时值 | 在途请求数、连接池占用、队列积压 | `avg_over_time()`、`max()` |
| `Histogram` | 按预定义桶（Buckets）统计分布 | 接口耗时分位数（P50/P95/P99）、包体大小 | `histogram_quantile()` |

**致命红线：严禁高基数标签（High-Cardinality Labels）**。Prometheus 为每一组唯一的 `(metric_name, label_k=v...)` 组合创建一条独立时间序列（Time Series）。绝不能把 `user_id`、`order_id`、`trace_id`、`client_ip` 或未经路由模板化的原始 URL（如 `/api/v1/orders/982341`）写入 Label，否则几分钟内就会打爆 Prometheus 内存与 TSDB 索引。

```go
package metrics

import (
	"net/http"
	"strconv"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/promhttp"
)

type HTTPMetrics struct {
	reqTotal   *prometheus.CounterVec
	reqLatency *prometheus.HistogramVec
	inFlight   prometheus.Gauge
}

func NewHTTPMetrics(reg prometheus.Registerer) *HTTPMetrics {
	m := &HTTPMetrics{
		reqTotal: prometheus.NewCounterVec(prometheus.CounterOpts{
			Namespace: "order_svc",
			Name:      "http_requests_total",
			Help:      "Total number of HTTP requests partitioned by method, route pattern, and status code.",
		}, []string{"method", "route", "status"}),
		reqLatency: prometheus.NewHistogramVec(prometheus.HistogramOpts{
			Namespace: "order_svc",
			Name:      "http_request_duration_seconds",
			Help:      "HTTP request latency distribution in seconds.",
			// 根据业务 SLA 定制桶边界，而非盲用默认桶，确保 P95/P99 插值精度
			Buckets: []float64{0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1.0, 2.5, 5.0},
		}, []string{"method", "route"}),
		inFlight: prometheus.NewGauge(prometheus.GaugeOpts{
			Namespace: "order_svc",
			Name:      "http_requests_in_flight",
			Help:      "Current number of HTTP requests being served.",
		}),
	}
	reg.MustRegister(m.reqTotal, m.reqLatency, m.inFlight)
	return m
}

func (m *HTTPMetrics) Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		m.inFlight.Inc()
		defer m.inFlight.Dec()

		start := time.Now()
		sw := &statusWriter{ResponseWriter: w, status: http.StatusOK}
		next.ServeHTTP(sw, r)

		// Go 1.23+ 可直接通过 r.Pattern 获取路由模板（如 "GET /api/v1/orders/{id}"），避免高基数爆炸
		route := r.Pattern
		if route == "" {
			route = "unmatched"
		}
		m.reqTotal.WithLabelValues(r.Method, route, strconv.Itoa(sw.status)).Inc()
		m.reqLatency.WithLabelValues(r.Method, route).Observe(time.Since(start).Seconds())
	})
}

func RegisterMetricsHandler(mux *http.ServeMux, reg *prometheus.Registry) {
	mux.Handle("/metrics", promhttp.HandlerFor(reg, promhttp.HandlerOpts{
		MaxRequestsInFlight: 5,
		Timeout:             10 * time.Second,
	}))
}
```

## OpenTelemetry SDK 初始化与 `traceparent` 跨服务透传

分布式追踪依赖统一上下文传播规范 **W3C Trace Context**（HTTP Header 为 `traceparent` 与 `tracestate`）。服务启动时必须同时初始化全局 `TracerProvider`（使用 `BatchSpanProcessor` 异步批量上报，严禁线上使用同步导出）和 `TextMapPropagator`，并在优雅停机时显式调用 `tp.Shutdown(ctx)` 刷出内存队列中的最后一批 Span：

```go
package telemetry

import (
	"context"
	"fmt"
	"time"

	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/exporters/otlp/otlptrace/otlptracegrpc"
	"go.opentelemetry.io/otel/propagation"
	"go.opentelemetry.io/otel/sdk/resource"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	semconv "go.opentelemetry.io/otel/semconv/v1.26.0"
)

func InitTracer(ctx context.Context, serviceName, version, otlpEndpoint string) (func(context.Context) error, error) {
	exporter, err := otlptracegrpc.New(ctx,
		otlptracegrpc.WithEndpoint(otlpEndpoint),
		otlptracegrpc.WithInsecure(), // 内网 Sidecar Collector；跨机房请启用 TLS
	)
	if err != nil {
		return nil, fmt.Errorf("create otlp exporter: %w", err)
	}

	res, err := resource.New(ctx,
		resource.WithAttributes(
			semconv.ServiceName(serviceName),
			semconv.ServiceVersion(version),
		),
	)
	if err != nil {
		return nil, fmt.Errorf("build otel resource: %w", err)
	}

	tp := sdktrace.NewTracerProvider(
		// 生产高 QPS 服务按比例采样（ParentBased 确保上游已采样的整条链路完整保留）
		sdktrace.WithSampler(sdktrace.ParentBased(sdktrace.TraceIDRatioBased(0.1))),
		sdktrace.WithResource(res),
		sdktrace.WithBatcher(exporter, sdktrace.WithBatchTimeout(5*time.Second)),
	)

	otel.SetTracerProvider(tp)
	otel.SetTextMapPropagator(propagation.NewCompositeTextMapPropagator(
		propagation.TraceContext{}, // 负责透传 traceparent / tracestate
		propagation.Baggage{},
	))
	return tp.Shutdown, nil
}
```

跨服务发起 HTTP 请求时，将 `http.Client.Transport` 包裹 `otelhttp.NewTransport(baseTransport)`，即可自动把当前 `ctx` 中的 Span 注入到 `traceparent` 请求头；gRPC 客户端与服务端则通过 `otelgrpc.NewClientHandler()` 与 `otelgrpc.NewServerHandler()` 无侵入完成元数据透传。

## 将 `trace_id` 自动关联到 `log/slog` 结构化日志

可观测性的终极效率在于 **Metrics -> Traces -> Logs 三信号联动**。通过封装一层轻量级 `slog.Handler`，只要业务代码统一调用 `logger.InfoContext(ctx, ...)` 或 `logger.ErrorContext(ctx, ...)`，所有 JSON 日志都会自动注入 `trace_id` 与 `span_id`：

```go
type TraceLogHandler struct {
	slog.Handler
}

func (h *TraceLogHandler) Handle(ctx context.Context, r slog.Record) error {
	spanCtx := trace.SpanContextFromContext(ctx)
	if spanCtx.IsValid() {
		r.AddAttrs(
			slog.String("trace_id", spanCtx.TraceID().String()),
			slog.String("span_id", spanCtx.SpanID().String()),
		)
	}
	return h.Handler.Handle(ctx, r)
}

func (h *TraceLogHandler) WithAttrs(attrs []slog.Attr) slog.Handler {
	return &TraceLogHandler{Handler: h.Handler.WithAttrs(attrs)}
}

func (h *TraceLogHandler) WithGroup(name string) slog.Handler {
	return &TraceLogHandler{Handler: h.Handler.WithGroup(name)}
}
```

## Kubernetes `/healthz` 存活与 `/readyz` 就绪探针分离设计

新手最容易犯的线上架构错误是**把数据库连接检查放进 Liveness Probe（`/healthz`）**——当 DB 出现 5 秒网络抖动时，K8s 会同时杀死所有业务 Pod 并触发 CrashLoopBackOff，反而制造全站级联雪崩。正确做法是严格分离探针职责：

| 探针端点 | K8s 探针类型 | 探测目标 | 失败后果 | 是否应探测下游 DB/Redis |
| --- | --- | --- | --- | --- |
| `/healthz` | `livenessProbe` | 进程是否死锁或无响应 | Kubelet 直接杀掉并重启容器 | **严禁**（仅检查进程自身活性） |
| `/readyz` | `readinessProbe` | 实例是否可安全承接流量 | 从 Service Endpoints 摘除流量，不重启 | **可以**（带短超时检查核心依赖与停机标志位） |

```go
type HealthChecker struct {
	ready atomic.Bool
	db    *sql.DB
}

func (h *HealthChecker) SetReady(v bool) { h.ready.Store(v) }

func (h *HealthChecker) Register(mux *http.ServeMux) {
	// Liveness：零外部依赖，确认事件循环与 HTTP 调度仍活着即可
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("ok"))
	})

	// Readiness：停机前先 SetReady(false) 让 Ingress/Service 摘流；对关键依赖做 500ms 限时探测
	mux.HandleFunc("GET /readyz", func(w http.ResponseWriter, r *http.Request) {
		if !h.ready.Load() {
			http.Error(w, "draining", http.StatusServiceUnavailable)
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 500*time.Millisecond)
		defer cancel()
		if err := h.db.PingContext(ctx); err != nil {
			http.Error(w, "db unavailable", http.StatusServiceUnavailable)
			return
		}
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("ready"))
	})
}
```
