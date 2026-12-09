## tracing 结构化诊断与 #[instrument] Span 嵌套

在异步多线程服务中，传统按行打印的文本日志无法区分同一时刻并发交织的数百个请求。Rust 生态事实标准 **`tracing`** 以 **Span（带开始/结束时间边界与上下文键值对的区间）** 和 **Event（时间点事件）** 为核心模型，让日志天然具备全链路关联与耗时统计能力。

在业务函数上标注 `#[tracing::instrument]` 即可自动创建并进入子 Span，甚至在 `async fn` 跨 `.await` 切换工作线程时由宏自动维护 Span 上下文，无需手动传递上下文对象：

```rust
use tracing::{info, instrument, warn};
use uuid::Uuid;

#[derive(Debug)]
pub struct PaymentRequest {
    pub order_id: Uuid,
    pub tenant_id: u64,
    pub amount_cents: u64,
    pub card_cvv: String, // 敏感字段，严禁写入日志
}

/// skip(req, pool) 避免把大对象或敏感字段自动序列化进 Span；
/// fields(...) 显式提取高价值索引键；err 选项会在返回 Err 时自动记录 ERROR 事件
#[instrument(
    name = "payment.charge",
    skip(req),
    fields(order_id = %req.order_id, tenant_id = req.tenant_id, amount = req.amount_cents),
    err(Display)
)]
pub async fn process_payment(req: &PaymentRequest) -> Result<String, anyhow::Error> {
    info!("initiating upstream gateway charge");
    if req.amount_cents == 0 {
        warn!("zero-amount payment skipped");
        return Ok("skipped".to_string());
    }
    Ok(format!("tx_{}", req.order_id))
}
```

> **异步 Span 陷阱警示**：在 `async fn` 内部**切忌**手动调用 `let _guard = span.enter();` 并跨越 `.await` 点！`Entered` 守卫不是 `Send`，即便编译期被绕过，任务在另一个工作线程恢复时也会导致 Span 串台甚至死循环。异步场景下务必使用 `#[instrument]` 或 `future.instrument(span).await`（来自 `tracing::Instrument` Trait）。

## tracing-subscriber JSON 输出、RUST_LOG 与 HTTP request_id 串联

生产容器环境（Kubernetes + Loki / ELK / OpenTelemetry）应统一输出结构化 **JSON 日志** 到 `stdout`，并通过 `EnvFilter` 读取 `RUST_LOG` 环境变量实现按 crate / 模块粒度动态调级，无需改代码重新编译：

```rust
use axum::{http::Request, routing::get, Router};
use std::time::Duration;
use tower::ServiceBuilder;
use tower_http::request_id::{MakeRequestUuid, PropagateRequestIdLayer, SetRequestIdLayer};
use tower_http::trace::TraceLayer;
use tracing::{info_span, Level};
use tracing_subscriber::{fmt, layer::SubscriberExt, util::SubscriberInitExt, EnvFilter};

pub fn init_tracing() {
    // 默认全局 INFO，压低高频底层库噪声，按需开启本服务 DEBUG
    let env_filter = EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| EnvFilter::new("info,order_service=debug,sqlx::query=warn,tower_http=info"));

    tracing_subscriber::registry()
        .with(env_filter)
        .with(
            fmt::layer()
                .json()
                .with_current_span(true)
                .with_span_list(false) // 避免深层嵌套导致单条日志体积膨胀
                .with_target(true)
                .with_file(false)
                .flatten_event(true),
        )
        .init();
}

pub fn build_traced_router() -> Router {
    let x_request_id = axum::http::HeaderName::from_static("x-request-id");

    Router::new()
        .route("/healthz", get(|| async { "ok" }))
        .layer(
            ServiceBuilder::new()
                // 1. 若上游未携带 x-request-id，则自动生成 UUID v4
                .layer(SetRequestIdLayer::new(x_request_id.clone(), MakeRequestUuid))
                // 2. 将 request_id 注入顶层 HTTP Span，该请求内所有下游日志与 SQL 自动继承
                .layer(
                    TraceLayer::new_for_http()
                        .make_span_with(|req: &Request<_>| {
                            let req_id = req
                                .headers()
                                .get("x-request-id")
                                .and_then(|v| v.to_str().ok())
                                .unwrap_or("-");
                            info_span!(
                                "http_request",
                                method = %req.method(),
                                uri = %req.uri().path(),
                                request_id = %req_id,
                            )
                        })
                        .on_response(
                            tower_http::trace::DefaultOnResponse::new()
                                .level(Level::INFO)
                                .latency_unit(tower_http::LatencyUnit::Millis),
                        ),
                )
                // 3. 把 x-request-id 回写到响应头，方便前端/调用方提供排障凭证
                .layer(PropagateRequestIdLayer::new(x_request_id)),
        )
}
```

运行时可通过环境变量精细调节不同模块的日志级别：

```bash
# 开启指定模块的 TRACE 日志排障，同时保持第三方网络栈静默
RUST_LOG="warn,order_service::payment=trace,tower_http=info" ./order-service
```

## Metrics 指标建模与 Prometheus 暴露

日志擅长定位“单次请求发生了什么”，而 **Metrics（指标）** 负责以极低开销回答“整体系统是否健康、P99 延迟是否在恶化”。生产服务应围绕 RED 黄金指标（Rate 请求率、Errors 错误率、Duration 延迟分布）使用 `metrics` 门面 + `metrics-exporter-prometheus` 暴露标准 `/metrics` 端点：

| 指标类型 | 语义 | 典型业务指标 |
| --- | --- | --- |
| `counter!` | 单调递增计数器（重启归零） | `http_requests_total`、`payment_failures_total` |
| `gauge!` | 可增可减瞬时水位 | `http_inflight_requests`、`db_pool_idle_connections` |
| `histogram!` | 分布分桶（计算 P50/P95/P99） | `http_request_duration_seconds`、`sql_query_duration_seconds` |

```rust
use axum::{routing::get, Router};
use metrics::{counter, gauge, histogram};
use metrics_exporter_prometheus::{Matcher, PrometheusBuilder, PrometheusHandle};
use std::time::Instant;

pub fn init_prometheus_recorder() -> PrometheusHandle {
    const LATENCY_BUCKETS: &[f64] = &[0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1.0, 2.5, 5.0];

    PrometheusBuilder::new()
        .set_buckets_for_metric(
            Matcher::Suffix("_duration_seconds".to_string()),
            LATENCY_BUCKETS,
        )
        .expect("valid histogram buckets")
        .install_recorder()
        .expect("install prometheus recorder")
}

pub fn metrics_router(handle: PrometheusHandle) -> Router {
    Router::new().route("/metrics", get(move || std::future::ready(handle.render())))
}

pub async fn record_order_op<F, Fut, T, E>(route: &'static str, op: F) -> Result<T, E>
where
    F: FnOnce() -> Fut,
    Fut: std::future::Future<Output = Result<T, E>>,
{
    gauge!("http_inflight_requests", "route" => route).increment(1.0);
    let start = Instant::now();
    let res = op().await;
    let status = if res.is_ok() { "ok" } else { "err" };

    counter!("http_requests_total", "route" => route, "status" => status).increment(1);
    histogram!("http_request_duration_seconds", "route" => route)
        .record(start.elapsed().as_secs_f64());
    gauge!("http_inflight_requests", "route" => route).decrement(1.0);
    res
}
```

> **高基数标签（High-Cardinality）红线**：绝对不要把 `user_id`、`order_id`、`request_id` 或未归一化的完整 URL（如 `/orders/982314`）作为 Prometheus Label！否则时间序列数会随请求量指数爆炸，迅速打爆本进程内存与 Prometheus TSDB。路径标签必须使用路由模板（如 `/orders/:id`）。同时建议把 `/metrics` 监听在独立内网管理端口（如 `:9091`），避免暴露到公网入口。

## Kubernetes SIGTERM/SIGINT 优雅停机与在途请求排空

滚动发布或缩容时，Kubernetes 会先将 Pod 从 Service Endpoints 摘除并向主进程发送 `SIGTERM`，等待 `terminationGracePeriodSeconds`（默认 30s）后强杀 `SIGKILL`。若服务直接退出，会导致在途 HTTP 请求 `502`、事务半途中断或异步消费者丢失消息。

标准工程解法是结合 `tokio::signal`、`tokio_util::sync::CancellationToken` 与 `axum::serve(...).with_graceful_shutdown(...)`，按固定顺序完成“停止接收新流量 -> 排空在途请求与后台任务 -> 关闭连接池与刷盘日志”：

```rust
use axum::Router;
use std::time::Duration;
use tokio::net::TcpListener;
use tokio::signal;
use tokio_util::sync::CancellationToken;
use tracing::{info, warn};

pub async fn run_server_with_graceful_shutdown(
    listener: TcpListener,
    app: Router,
    shutdown_token: CancellationToken,
) -> Result<(), std::io::Error> {
    let signal_token = shutdown_token.clone();
    tokio::spawn(async move {
        wait_for_os_signal().await;
        info!("shutdown signal received, broadcasting cancellation token");
        signal_token.cancel();
    });

    // 1. 启动 HTTP 服务，在 token 取消时停止 accept 新连接并等待在途请求完成
    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_token.cancelled_owned())
        .await?;

    // 2. 等待后台 worker（如 Kafka/队列消费者）在超时上限内排空
    info!("http server drained, flushing telemetry and closing resources");
    tokio::time::sleep(Duration::from_millis(200)).await;
    Ok(())
}

async fn wait_for_os_signal() {
    let ctrl_c = async {
        signal::ctrl_c().await.expect("install Ctrl+C handler");
    };

    #[cfg(unix)]
    let terminate = async {
        signal::unix::signal(signal::unix::SignalKind::terminate())
            .expect("install SIGTERM handler")
            .recv()
            .await;
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => warn!("received SIGINT"),
        _ = terminate => warn!("received SIGTERM"),
    }
}
```

> **Kubernetes 零丢包联动要点**：由于 `kube-proxy` / Ingress 摘除 Endpoint 与向容器发送 `SIGTERM` 是**并发异步**进行的，容器刚收到 `SIGTERM` 后的 1~3 秒内仍可能有新流量打入。在 Pod Spec 中配置 `lifecycle.preStop.exec`（或 `sleep` 3~5 秒）配合合理的 `terminationGracePeriodSeconds: 45`，可实现滚动发布期间真正的零 `502` 切换。
