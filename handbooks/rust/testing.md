## Rust 四层测试体系与目录约定

Cargo 原生集成完整的测试执行器，无需额外引入复杂测试框架即可覆盖单元测试、集成测试与文档测试：

| 测试类型 | 存放位置 | 访问权限 | 运行命令 |
| --- | --- | --- | --- |
| 单元测试 | 源码同文件 `#[cfg(test)] mod tests` | 可直接访问当前模块私有函数与私有字段 | `cargo test --lib` |
| 集成测试 | 仓库根目录 `tests/*.rs` | 只能以“外部调用者”视角调用 `pub` API | `cargo test --test '*'` |
| 文档测试（Doc-test） | `///` 文档注释中的 Rust 代码块 | 只能调用 `pub` API，确保示例永不过期 | `cargo test --doc` |
| 基准测试（Benchmark） | `benches/*.rs`（配合 `criterion`） | 统计学微基准测量延迟与吞吐回归 | `cargo bench` |

> 在开发纯二进制项目时，建议将核心逻辑放在 `src/lib.rs`，让 `src/main.rs` 仅做参数解析和入口编排，这样 `tests/` 集成测试与 Doc-test 才能直接导入你的核心模块。

## 单元测试、#[should_panic] 与 Doc-test 实战

利用 `#[cfg(test)]` 条件编译，测试代码及 `dev-dependencies` 不会打入生产二进制。对于应当在违背前置不变量时触发 panic 的边界函数，使用 `#[should_panic(expected = "...")]` 精确匹配错误消息，防止因其他无关 panic 造成“假通过”：

```rust
/// 将百分比权重归一化到 `[0, 100]` 区间。
///
/// # Examples
///
/// ```
/// use my_crate::clamp_weight;
/// assert_eq!(clamp_weight(120), 100);
/// assert_eq!(clamp_weight(42), 42);
/// ```
pub fn clamp_weight(raw: u32) -> u32 {
    raw.min(100)
}

pub fn divide_strict(numerator: u64, denominator: u64) -> u64 {
    assert!(denominator != 0, "denominator must be non-zero");
    numerator / denominator
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clamp_weight_respects_bounds() {
        assert_eq!(clamp_weight(0), 0);
        assert_eq!(clamp_weight(99), 99);
        assert_eq!(clamp_weight(500), 100);
    }

    #[test]
    #[should_panic(expected = "denominator must be non-zero")]
    fn divide_strict_panics_on_zero() {
        let _ = divide_strict(10, 0);
    }

    #[test]
    fn parse_flow_returns_result() -> Result<(), Box<dyn std::error::Error>> {
        let port: u16 = "8080".parse()?;
        assert_eq!(port, 8080);
        Ok(())
    }
}
```

## 集成测试与并发测试加速

`tests/` 目录下的每个 `.rs` 文件都会编译为独立的测试二进制。若需要多个集成测试共享夹具（Fixture，如启动测试数据库或临时目录），应放在 `tests/common/mod.rs` 而非 `tests/common.rs`，否则 Cargo 会把 `common.rs` 当成独立测试套件去跑。

常用测试排查与提速命令：

```bash
# 运行指定名称测试并直接打印标准输出（默认成功测试会捕获 stdout）
cargo test clamp_weight -- --nocapture

# 排查共享外部资源竞争时，强制单线程顺序执行测试
cargo test -- --test-threads=1

# 运行标记了 #[ignore] 的慢速集成测试（如依赖真实数据库）
cargo test -- --ignored

# 生产团队推荐使用 cargo-nextest 替代默认 runner，进程级隔离且大幅提速
cargo nextest run --workspace
```

## 使用 Criterion 进行统计学基准测试

Rust 稳定版不开放内建 `#[bench]`，业界标准是使用 `criterion` 测量热路径吞吐与尾延迟变化，并在对比基线出现显著退化时自动告警。在 `Cargo.toml` 中关闭默认测试框架挂载：

```toml
[dev-dependencies]
criterion = { version = "0.5", features = ["html_reports"] }

[[bench]]
name = "parser_bench"
harness = false
```

```rust
use criterion::{black_box, criterion_group, criterion_main, Criterion};

fn parse_csv_line(line: &str) -> usize {
    line.split(',').count()
}

fn bench_parser(c: &mut Criterion) {
    let sample = "2026-12-09T10:00:00Z,api-gw,200,14.2,ok,cn-east-1";
    c.bench_function("parse_csv_line", |b| {
        // black_box 防止编译器常量折叠直接优化掉待测函数
        b.iter(|| parse_csv_line(black_box(sample)))
    });
}

criterion_group!(benches, bench_parser);
criterion_main!(benches);
```

## Release 编译优化与二进制瘦身

默认的 `cargo build --release` 虽然开启了 `opt-level = 3`，但为了兼顾编译速度仍保留了 16 个并行代码生成单元且未启用跨 crate LTO。面向生产发版与容器镜像瘦身，可按目标权衡配置：

| 配置项 | 推荐值 | 性能 / 体积影响 | 编译时间代价 |
| --- | --- | --- | --- |
| `opt-level` | `3`（极致性能）或 `"z"`（极致体积） | `3` 吞吐最高；`"z"` 适合嵌入式/Wasm | 中 |
| `lto` | `"thin"`（推荐）或 `"fat"` | 跨 crate 内联并裁剪死代码，常提速 5%～15% | `"thin"` 增量开销小；`"fat"` 显著变慢 |
| `codegen-units` | `1` | 释放 LLVM 全局优化空间，减小产物体积 | 降低单 crate 编译并行度 |
| `strip` | `"symbols"` 或 `true` | 移除调试符号表，二进制通常缩小 30%～60% | 几乎无 |
| `panic` | `"abort"` | 去掉栈展开（Unwind）表，缩小体积并略提速 | 几乎无（注意会失去 `catch_unwind` 能力） |

```toml
[profile.release]
opt-level = 3
lto = "thin"
codegen-units = 1
strip = "symbols"
panic = "abort"
```

> 线上容器若开启 `strip = "symbols"`，建议在 CI 同时保留一份未剥离符号表的产物（或使用 `split-debuginfo`），否则出现核心转储（coredump）或需要 `perf` 分析时无法还原函数名。结合 `cargo-bloat --release --crates` 还能直观定位是哪个依赖推高了二进制体积。
