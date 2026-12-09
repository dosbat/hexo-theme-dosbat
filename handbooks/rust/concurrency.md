## 操作系统线程与 std::thread::scope 结构化并发

CPU 密集型计算（加密、压缩、图像处理、大规模解析）适合直接使用操作系统原生线程。传统的 `std::thread::spawn` 要求闭包满足 `'static` 生命周期，导致即使只想借用栈上的只读切片也不得不包装 `Arc` 或深拷贝。

自 Rust 1.63 引入 `std::thread::scope` 后，子线程保证在 `scope` 块结束前全部 `join` 完成，因此可以直接零拷贝借用外部栈变量：

```rust
use std::thread;

fn parallel_sum(data: &[i64], chunks: usize) -> i64 {
    if data.is_empty() {
        return 0;
    }
    let chunk_size = (data.len() / chunks.max(1)).max(1);

    thread::scope(|s| {
        let handles: Vec<_> = data
            .chunks(chunk_size)
            .map(|slice| s.spawn(move || slice.iter().sum::<i64>()))
            .collect();

        handles.into_iter().map(|h| h.join().unwrap_or(0)).sum()
    })
}
```

线程间通过消息传递解耦共享状态时，标准库提供多生产者单消费者通道 `std::sync::mpsc`。生产环境强烈推荐使用有界通道 `mpsc::sync_channel(bound)` 替代无界通道 `mpsc::channel()`，防止慢消费者导致内存无限制增长最终 OOM。

## Tokio 异步运行时与 async/await 原理

![Tokio 异步多线程调度与阻塞任务隔离架构](/manual-assets/diagrams/rust-tokio-runtime.svg)

高并发网络 I/O（数万连接网关、RPC 代理、微服务）下，为每个连接开 OS 线程会消耗大量栈内存与上下文切换开销。Rust 的 `async fn` 本质上是编译期状态机转换，返回一个实现 `Future` Trait 的惰性值——**如果不被 `.await` 或交给运行时轮询（Poll），它什么都不会执行**。

Tokio 是生态事实标准异步运行时，其多线程调度器基于工作窃取（Work-Stealing）线程池与操作系统事件通知（Linux `epoll` / macOS `kqueue` / Windows IOCP）：

```rust
use std::time::Duration;
use tokio::time::{sleep, timeout};

async fn fetch_user_profile(uid: u64) -> Result<String, &'static str> {
    sleep(Duration::from_millis(60)).await;
    Ok(format!("profile:{uid}"))
}

async fn fetch_user_quota(uid: u64) -> Result<u32, &'static str> {
    sleep(Duration::from_millis(80)).await;
    Ok((uid % 100) as u32 + 10)
}

#[tokio::main(flavor = "multi_thread", worker_threads = 4)]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    // 并发等待多个 Future，总耗时取决于最慢的那个（约 80ms 而非 140ms）
    let (profile, quota) = tokio::try_join!(
        fetch_user_profile(42),
        fetch_user_quota(42),
    )?;
    println!("loaded {profile}, quota={quota}");

    // 为外部调用设置硬超时，超时后内部 Future 被 drop 从而自动取消
    let fast_res = timeout(Duration::from_millis(30), fetch_user_quota(42)).await;
    assert!(fast_res.is_err(), "expected timeout");
    Ok(())
}
```

## tokio::select!、取消安全与任务编排

`tokio::select!` 用于并发竞速多个异步分支（例如“等待请求响应”与“监听停机信号或超时定时器”），最先完成的分支胜出，其余未完成分支会被立即 `drop` 取消：

```rust
use tokio::sync::mpsc;
use tokio::time::{self, Duration};

async fn worker_loop(mut rx: mpsc::Receiver<String>, mut shutdown: tokio::sync::watch::Receiver<bool>) {
    let mut heartbeat = time::interval(Duration::from_secs(5));
    loop {
        tokio::select! {
            biased; // 按书写顺序优先检查停机信号，避免满载时停机被饿死
            _ = shutdown.changed() => {
                println!("收到停机信号，退出 worker");
                break;
            }
            Some(job) = rx.recv() => {
                println!("处理任务: {job}");
            }
            _ = heartbeat.tick() => {
                println!("worker 心跳正常");
            }
        }
    }
}
```

> **取消安全（Cancel Safety）警示**：当 `select!` 丢弃未胜出分支时，若该分支已完成了一半状态变更（例如 `AsyncReadExt::read_exact` 读了半包数据），下次重建 Future 会丢失已读字节。在循环中使用 `select!` 时，务必确认所选方法属于取消安全（如 `mpsc::Receiver::recv`、`TcpListener::accept`），或将长寿命 Future 置于循环外部并用 `tokio::pin!` 固定。

## 严禁阻塞异步线程：spawn_blocking 与背压控制

Tokio 的工作线程数通常等于 CPU 核数。如果在 `async fn` 中直接调用阻塞操作（如 `std::thread::sleep`、大文件同步解压、重度哈希计算或同步数据库驱动），会长时间霸占工作线程，导致同线程上成百上千个协程全部假死。

| 场景类型 | 正确处理方式 | 错误写法（严禁） |
| --- | --- | --- |
| 异步等待延时 | `tokio::time::sleep(...).await` | `std::thread::sleep(...)` |
| 耗时 CPU / 同步 FFI | `tokio::task::spawn_blocking(move \|\| ...).await` | 直接在 `async fn` 中同步执行 |
| 跨 `.await` 持有锁 | `tokio::sync::Mutex`（仅确有必要时） | 跨 `.await` 持有 `std::sync::MutexGuard` |
| 高吞吐队列解耦 | 有界通道 `tokio::sync::mpsc::channel(1024)` + `Semaphore` | 无界 `unbounded_channel` 任由内存暴涨 |

```rust
async fn verify_password_hash(password: String, expected_hash: String) -> bool {
    // 将 CPU 密集的密码校验卸载到专用阻塞线程池，避免饿死 Tokio 调度器
    tokio::task::spawn_blocking(move || {
        // 模拟 Argon2 / bcrypt 重计算
        password.len() == expected_hash.len()
    })
    .await
    .unwrap_or(false)
}
```

## 并发工程排障清单

- **死锁排查优先查锁跨 `.await`**：普通纯内存更新应优先使用 `std::sync::Mutex` 并在 `.await` 前通过独立代码块释放守卫，只有真正需要异步保护资源（如独占流式写入器）时才用 `tokio::sync::Mutex`。
- **并发上限失控**：禁止对用户批量列表无限制 `tokio::spawn`；务必通过 `tokio::sync::Semaphore` 或 `futures::stream::StreamExt::buffer_unordered(concurrency)` 限制最大在途并发度。
- **忘记处理后台 `JoinHandle`**：孤立 `tokio::spawn` 内部如果 panic 或返回 `Err`，默认会被静默吞掉；至少在顶层记录 `tracing::error!` 或使用 `tokio::task::JoinSet` 统一回收子任务状态。
