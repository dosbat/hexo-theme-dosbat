## unsafe 的五大超能力与最小安全抽象原则

`unsafe` **不会关闭借用检查器**，它只是告诉编译器：“以下五类编译器无法静态验证的内存不变量，由我来人工证明并承担责任”：

1. 解引用裸指针（`*const T` 与 `*mut T`）。
2. 调用 `unsafe fn` 或外部 FFI 函数（如 C 动态库函数）。
3. 访问或修改可变静态全局变量（`static mut`）。
4. 实现不安全 Trait（如 `unsafe impl Send` / `Sync`）。
5. 访问 `union` 联合体字段。

生产代码使用 `unsafe` 必须遵守**最小安全抽象原则**：
- 将 `unsafe` 代码块压到最小粒度，封装在私有模块内部，对外暴露**完全安全的 Safe Rust API**。
- 每个 `unsafe` 块上方**强制写明 `// SAFETY: ...` 注释**，逐条论证为何满足对齐（alignment）、非空（non-null）、有效性（validity）及无别名冲突（aliasing）。
- 凡是依赖内部不变量的安全抽象，其审查边界是**整个定义该类型的模块**，而不仅仅是 `unsafe { ... }` 那几行。

```rust
/// 将连续可变切片按位置拆分为两个互不重叠的可变切片（演示最小安全抽象）
pub fn split_at_mut_checked<T>(slice: &mut [T], mid: usize) -> Option<(&mut [T], &mut [T])> {
    let len = slice.len();
    if mid > len {
        return None;
    }
    let ptr = slice.as_mut_ptr();
    // SAFETY:
    // 1. 已校验 mid <= len，两段区间 [0, mid) 与 [mid, len) 均位于同一有效分配对象内。
    // 2. 两段区间严格不相交，不存在可变引用别名冲突，且生命周期绑定到输入 `slice`。
    unsafe {
        let left = std::slice::from_raw_parts_mut(ptr, mid);
        let right = std::slice::from_raw_parts_mut(ptr.add(mid), len - mid);
        Some((left, right))
    }
}
```

## 裸指针与 C FFI：extern "C" 与 #[repr(C)]

Rust 默认会对结构体字段重新排序以压缩填充字节（padding），因此与 C/C++ 交互的结构体必须标注 `#[repr(C)]` 固定内存布局，导出或导入函数须标注 `extern "C"` 对齐调用约定，并严禁让 Rust `panic!` 跨越 FFI 边界（跨边界展开属于未定义行为 UB）：

```rust
use std::ffi::{c_char, CStr};

#[repr(C)]
pub struct PacketHeader {
    pub version: u16,
    pub flags: u16,
    pub payload_len: u32,
}

/// 供 C 调用的导出函数：入口校验空指针，并用 catch_unwind 阻止 panic 穿透 FFI
#[no_mangle]
pub extern "C" fn inspect_c_label(ptr: *const c_char) -> i32 {
    if ptr.is_null() {
        return -1;
    }
    let result = std::panic::catch_unwind(|| {
        // SAFETY: 调用方保证 ptr 为合法的以 '\0' 结尾的 C 字符串且在本次调用期间只读有效
        let c_str = unsafe { CStr::from_ptr(ptr) };
        match c_str.to_str() {
            Ok(s) => s.len() as i32,
            Err(_) => -2,
        }
    });
    result.unwrap_or(-99)
}
```

> 生产中手动翻译大型 C 头文件极易引入类型宽度错误（如 `c_long` 在 Linux x86_64 与 Windows x64 下宽度不同），应使用 `bindgen` 从 `.h` 自动生成 Rust 绑定，反向导出给 C 使用则用 `cbindgen`。

## 使用 cargo miri 检测未定义行为（UB）

编译器无法发现 `unsafe` 块里的悬垂指针、越界偏移、未初始化内存读取或 Stacked Borrows 别名违规。`Miri` 是 Rust 官方的中间表示解释器，能在测试执行期精确捕获几乎所有内存未定义行为：

```bash
# 安装 nightly 工具链与 miri 组件
rustup +nightly component add miri

# 在 Miri 下运行全部单元测试与文档测试
cargo +nightly miri test

# 开启更严格的树借用模型与多随机种子检测数据竞争
MIRIFLAGS="-Zmiri-tree-borrows -Zmiri-strict-provenance" cargo +nightly miri test
```

凡是包含 `unsafe` 的 crate，都应将 `cargo +nightly miri test` 纳入 CI 必跑流水线（注意 Miri 不支持调用外部 C FFI 符号，纯 Rust `unsafe` 抽象可直接验证）。

## 性能剖析：perf 与 cargo flamegraph

盲目“凭感觉优化”往往南辕北辙。生产定位 CPU 热点应使用带有调试符号的发布配置（前文 `[profile.profiling]`：`release` + `debug = true` + `strip = "none"`），通过 Linux `perf` 生成火焰图：

```bash
# 安装火焰图生成插件（Linux 需安装 perf 并合理设置 perf_event_paranoid）
cargo install flamegraph

# 使用 profiling profile 构建并采样热点，生成交互式 flamegraph.svg
cargo flamegraph --profile profiling --bin api-server -- --port 8080

# 仅对指定基准测试或测试函数采样，隔离业务初始化噪声
cargo flamegraph --bench parser_bench -- --bench
```

阅读火焰图时优先关注**顶部平顶最宽的栈帧**（自耗时热点），常见 Rust 服务热点集中在：无缓冲小块 I/O、高频 `String` / `Vec` 反复分配、JSON 反序列化深拷贝以及高竞争全局锁。

## tracing 结构化诊断日志

在异步多线程服务中，传统 `log` 宏难以将同一请求跨越多个 `.await` 与 `tokio::spawn` 的日志串联起来。`tracing` 原生引入了 **Span（带开始/结束时间区间与上下文键值）** 概念，是 Rust 后端可观测性的事实标准：

```rust
use tracing::{info, instrument, warn};
use tracing_subscriber::{fmt, EnvFilter};

pub fn init_tracing() {
    // 通过 RUST_LOG=info,api_server=debug,sqlx=warn 动态控制各模块日志级别
    let filter = EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info"));
    fmt()
        .with_env_filter(filter)
        .json() // 生产容器环境输出结构化 JSON，便于 Loki / ELK 检索
        .with_target(true)
        .with_current_span(true)
        .init();
}

#[instrument(skip(raw_token), fields(tenant = %tenant_id))]
pub async fn handle_charge(tenant_id: &str, order_id: u64, raw_token: &str) {
    info!(order_id, "开始处理扣款请求");
    if raw_token.is_empty() {
        warn!(order_id, "缺少鉴权凭证，拒绝请求");
    }
}
```

## 生产排障检查清单

- **敏感字段必须 `skip`**：在 `#[instrument]` 中对密码、Token、大块二进制载荷一律加上 `skip(...)`，避免日志泄漏凭证或撑爆磁盘 I/O。
- **对齐 Miri 与 Sanitizers**：涉及 C FFI 无法运行 Miri 时，在 Linux nightly 下结合 `-Z sanitizer=address`（ASan）和 `-Z sanitizer=thread`（TSan）补充检测越界与数据竞争。
- **保留符号与帧指针**：线上排查 CPU 火焰图若出现大量 `[unknown]` 栈帧，检查编译参数是否添加了 `RUSTFLAGS="-C force-frame-pointers=yes"` 及保留了对应构建版本的 debuginfo 符号文件。
