## Option 与 Result：把失败写进类型系统

Rust 没有 `null` 指针，也没有隐式抛出的异常（Exception）。可能缺失的值必须显式表示为 `Option<T>`，可能失败的操作必须显式返回 `Result<T, E>`。调用方无法忽略错误分支，编译器会强制处理或显式向上传播。

```rust
use std::collections::HashMap;

fn parse_port(env_map: &HashMap<String, String>) -> Result<u16, String> {
    let raw = env_map
        .get("APP_PORT")
        .ok_or_else(|| "缺少环境变量 APP_PORT".to_string())?;

    let port: u16 = raw
        .parse()
        .map_err(|e| format!("APP_PORT='{raw}' 解析失败: {e}"))?;

    if port < 1024 {
        return Err(format!("禁止绑定特权端口: {port}"));
    }
    Ok(port)
}
```

## 常用组合子与 ? 运算符自动转换

合理使用组合子可以避免冗长的嵌套 `match`，同时要注意**惰性求值**与**立即求值**的性能差异：

| 组合子 | 语义 | 工程注意点 |
| --- | --- | --- |
| `map(f)` | 仅对 `Some`/`Ok` 内部值做变换 | 不改变外层容器形态，纯函数转换首选 |
| `and_then(f)` | 串联返回 `Option`/`Result` 的下一步操作 | 又称 flatMap，避免产生 `Result<Result<T, E>, E>` |
| `unwrap_or(val)` | 失败时返回已有默认值 | `val` **总是立即求值**，禁止传入带堆分配或 I/O 的表达式 |
| `unwrap_or_else(f)` | 失败时才调用闭包计算默认值 | 惰性求值，构造 `String`/`Vec` 或日志回调必须用它 |
| `ok_or_else(f)` | 将 `Option<T>` 转为 `Result<T, E>` | 配合 `?` 实现缺失值转领域错误 |

`?` 运算符在遇到 `Err(e)` 时，会自动调用 `From::from(e)` 将底层错误转换为当前函数的返回错误类型，并提前返回。

## 库代码规范：用 thiserror 定义精确枚举错误

编写可供他人复用的 Library crate 或核心领域模块时，调用方需要根据不同错误类型做分支重试或降级（例如区分“网络超时”与“参数非法”）。此时应使用 `thiserror` 派生结构化错误枚举：

```rust
use thiserror::Error;

#[derive(Debug, Error)]
pub enum StorageError {
    #[error("配置读取失败: {path}")]
    Io {
        path: String,
        #[source]
        source: std::io::Error,
    },

    #[error("序列化数据损坏: {0}")]
    InvalidJson(#[from] serde_json::Error),

    #[error("记录不存在: key={key}")]
    NotFound { key: String },

    #[error("乐观锁冲突: expected={expected}, actual={actual}")]
    VersionConflict { expected: u64, actual: u64 },
}

pub fn load_config(path: &str) -> Result<serde_json::Value, StorageError> {
    let text = std::fs::read_to_string(path).map_err(|source| StorageError::Io {
        path: path.to_owned(),
        source,
    })?;
    // 通过 #[from] 自动将 serde_json::Error 转为 StorageError::InvalidJson
    let value = serde_json::from_str(&text)?;
    Ok(value)
}
```

> 使用 `#[source]` 或 `#[from]` 保留底层错误链后，排障工具或日志系统便能通过 `Error::source()` 逐层打印根因。

## 应用层规范：用 anyhow 附带上下文错误链

在二进制服务、CLI 工具或运维脚本的顶层，通常不需要对几十种底层错误做精细枚举匹配，而是关心“哪一步业务操作在什么参数下失败了”。此时应使用 `anyhow::Result<T>` 配合 `.context()` / `.with_context()` 构建高可读性的诊断链：

```rust
use anyhow::{bail, Context, Result};
use std::path::Path;

pub fn bootstrap_service(config_path: &Path) -> Result<()> {
    let content = std::fs::read_to_string(config_path)
        .with_context(|| format!("读取服务配置文件失败: {}", config_path.display()))?;

    let cfg: serde_json::Value = serde_json::from_str(&content)
        .context("解析 JSON 配置语法失败")?;

    let listen_addr = cfg["listen"]
        .as_str()
        .context("配置缺少字符串字段 `listen`")?;

    if listen_addr.is_empty() {
        bail!("配置字段 `listen` 不能为空");
    }

    println!("service listening on {listen_addr}");
    Ok(())
}

fn main() {
    if let Err(err) = bootstrap_service(Path::new("/etc/app/config.json")) {
        // 使用 {:#} 打印单行完整因果链，使用 {:?} 打印多行带 Backtrace 详情
        eprintln!("启动终止: {err:#}");
        std::process::exit(1);
    }
}
```

> 性能细节：纯静态字符串上下文用 `.context("...")`，需要 `format!` 拼接动态路径或 ID 时**务必**使用 `.with_context(|| format!(...))`，避免正常成功路径白白分配字符串。

## panic! 与 unwrap() 禁用规范

`panic!` 会中断当前线程（或在 `panic = "abort"` 下直接杀死整个进程），在生产服务中应严格划定边界：

- **允许 panic 的极少数场景**：程序启动期的硬性不变量检查失败、测试代码断言（`#[test]`）、代码逻辑已数学证明绝不可能越界且通过 `.expect("不变量说明")` 写明理由。
- **严禁 panic 的场景**：任何外部用户输入解析、网络/磁盘 I/O、数据库查询、JSON/Protobuf 反序列化、日期时间解析。
- **在 CI 强制落地**：在 Workspace 的 `Cargo.toml` 中开启 Clippy 规则 `unwrap_used = "deny"` 和 `indexing_slicing = "warn"`，把运行时崩溃风险拦截在合并代码之前。
- **用安全访问替代下标索引**：将 `slice[idx]` 替换为 `slice.get(idx).ok_or(...)`，杜绝线上恶意输入触发越界 panic。
