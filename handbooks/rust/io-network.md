## 流式文件 I/O：BufReader 与 BufWriter

直接对 `std::fs::File` 循环调用 `read` 或 `write` 每次都会触发系统调用（syscall），在逐行解析 GB 级日志时性能会急剧恶化。使用 `BufReader` / `BufWriter` 在用户态维护缓冲区（默认 8 KiB，大文件可设为 64 KiB），并复用同一个 `String` 行缓冲区，可将系统调用和堆分配降至最低：

```rust
use std::fs::File;
use std::io::{self, BufRead, BufReader, BufWriter, Write};
use std::path::Path;

pub fn filter_error_lines(src: &Path, dst: &Path) -> io::Result<usize> {
    let mut reader = BufReader::with_capacity(64 * 1024, File::open(src)?);
    let mut writer = BufWriter::with_capacity(64 * 1024, File::create(dst)?);

    let mut line = String::with_capacity(1024);
    let mut matched = 0usize;

    loop {
        line.clear(); // 复用已分配堆内存，避免每行一次 new String
        let n = reader.read_line(&mut line)?;
        if n == 0 {
            break;
        }
        if line.contains("ERROR") {
            writer.write_all(line.as_bytes())?;
            matched += 1;
        }
    }

    // 务必显式 flush，防止 Drop 吞掉磁盘满导致的最后一块刷盘错误
    writer.flush()?;
    Ok(matched)
}
```

## Serde 序列化与零拷贝反序列化

`serde` 是 Rust 生态的序列化基石，通过编译期派生宏生成无反射开销的代码。合理组合属性标注可以精准对齐外部协议，甚至在反序列化阶段直接借用原始输入缓冲区实现零拷贝（Zero-Copy）：

```rust
use serde::{Deserialize, Serialize};
use std::borrow::Cow;

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AuditEvent<'a> {
    #[serde(borrow)]
    pub request_id: &'a str, // 直接借用原始 JSON 字符串切片，无转义时零分配
    #[serde(borrow)]
    pub message: Cow<'a, str>, // 无转义时借用，含 \n 等转义字符时自动退化为 Owned
    #[serde(default)]
    pub retry_count: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_code: Option<String>,
}
```

| 常用 `serde` 属性 | 作用说明 | 生产建议 |
| --- | --- | --- |
| `#[serde(rename_all = "camelCase")]` | 批量映射字段命名风格 | 对接前端 JSON / gRPC 网关统一使用 |
| `#[serde(default)]` | 缺失字段自动采用 `Default` 值 | 保证配置向前兼容新增字段 |
| `#[serde(deny_unknown_fields)]` | 遇到未定义字段立即报错 | **配置文件解析强烈推荐**，防拼写错误静默生效 |
| `#[serde(tag = "type")]` | 枚举内联标签表示（Internally Tagged） | 清晰建模 Webhook 与消息事件协议 |

## 使用 clap 构建生产级 CLI

`clap` 的 `derive` 模式通过结构体字段和文档注释直接生成强类型参数解析器、环境变量兜底与帮助文档：

```rust
use clap::{Parser, Subcommand};
use std::path::PathBuf;

#[derive(Debug, Parser)]
#[command(name = "logctl", version, about = "生产日志归档与巡检工具")]
struct Cli {
    /// 配置文件路径（支持通过 LOGCTL_CONFIG 环境变量覆盖）
    #[arg(short, long, env = "LOGCTL_CONFIG", default_value = "/etc/logctl.toml")]
    config: PathBuf,

    #[command(subcommand)]
    command: Commands,
}

#[derive(Debug, Subcommand)]
enum Commands {
    /// 按关键字过滤日志文件
    Filter {
        #[arg(long)]
        input: PathBuf,
        #[arg(long, default_value_t = 1000)]
        limit: usize,
    },
}
```

## reqwest 异步 HTTP 客户端与超时治理

生产环境切忌每次发请求都调用 `reqwest::get(...)`（会反复创建临时客户端与 TLS 握手）。正确做法是在应用启动期构造全局复用的 `reqwest::Client`（内部已自带 `Arc` 与连接池），并显式配置连接超时与全链路超时：

```rust
use std::time::Duration;

pub fn build_http_client() -> Result<reqwest::Client, reqwest::Error> {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(3))
        .timeout(Duration::from_secs(15))
        .pool_max_idle_per_host(32)
        .tcp_keepalive(Duration::from_secs(60))
        .user_agent("dosbat-service/1.0")
        .build()
}
```

## axum Web 服务路由与优雅停机

`axum` 基于 `hyper` 与 `tower` 构建，路由处理器利用类型提取器（`State`、`Json`、`Path`）实现零宏魔法声明。线上容器部署（Kubernetes Pod 缩容/发版）必须监听 `SIGINT` 与 `SIGTERM`，配合 `with_graceful_shutdown` 等待在途请求处理完毕再退出：

```rust
use axum::{extract::State, routing::{get, post}, Json, Router};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tokio::net::TcpListener;

#[derive(Clone)]
struct AppState {
    service_name: Arc<str>,
}

#[derive(Deserialize)]
struct EchoReq { payload: String }

#[derive(Serialize)]
struct EchoResp { service: String, echoed: String }

async fn healthz() -> &'static str { "ok" }

async fn echo(State(state): State<AppState>, Json(req): Json<EchoReq>) -> Json<EchoResp> {
    Json(EchoResp {
        service: state.service_name.to_string(),
        echoed: req.payload,
    })
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut sig) = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            sig.recv().await;
        }
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
}

pub async fn serve() -> std::io::Result<()> {
    let state = AppState { service_name: Arc::from("gateway-api") };
    let app = Router::new()
        .route("/healthz", get(healthz))
        .route("/v1/echo", post(echo))
        .with_state(state);

    let listener = TcpListener::bind("0.0.0.0:8080").await?;
    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await
}
```

## 工程避坑清单

- **未校验响应状态码**：`reqwest` 对 HTTP 4xx/5xx 不会自动返回 `Err`，必须手动调用 `resp.error_for_status()?` 再反序列化响应体。
- **忽略请求体大小限制**：在 `axum` 中对外暴露接口务必通过 `tower_http::limit::RequestBodyLimitLayer` 或 `DefaultBodyLimit::max(...)` 限制单次上传体积，防范大包 OOM 攻击。
- **忘记 `BufWriter::flush()`**：`BufWriter` 析构时的 `Drop` 会静默吞掉 I/O 错误，关键落盘逻辑（如写快照或 WAL）必须显式 `flush()` 并结合 `file.sync_all()` 确保持久化。
