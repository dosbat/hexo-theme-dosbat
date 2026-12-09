## 结构体形态与 Newtype 类型安全建模

Rust 提供三种结构体形态：具名字段结构体（领域实体）、元组结构体（Newtype 强类型包装）与单元结构体（零大小标记类型 ZST）。在后端工程中，善用 Newtype 可以让编译器直接拦截“参数顺序传反”这类低级事故：

```rust
/// 元组结构体（Newtype）：编译期区分 UserId 与 OrderId，运行期零额外开销
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct UserId(pub u64);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct OrderId(pub u64);

/// 具名结构体：描述核心业务记录
#[derive(Debug, Clone)]
pub struct OrderRecord {
    pub id: OrderId,
    pub buyer: UserId,
    pub amount_cents: u64,
}

/// 单元结构体：零大小类型（std::mem::size_of::<StrictPolicy>() == 0）
pub struct StrictPolicy;

impl OrderRecord {
    /// 关联函数（构造器），习惯命名为 new
    pub fn new(id: OrderId, buyer: UserId, amount_cents: u64) -> Self {
        Self { id, buyer, amount_cents }
    }

    /// 不可变方法：读取字段并计算衍生值
    pub fn amount_yuan(&self) -> f64 {
        self.amount_cents as f64 / 100.0
    }

    /// 消耗 self 的方法：常用于状态迁移或 Builder 终结
    pub fn into_id(self) -> OrderId {
        self.id
    }
}
```

## 枚举（ADT）与合法状态建模

与 C/Java 的整型常量枚举不同，Rust 的 `enum` 是真正的代数数据类型（Sum Type），每个变体（Variant）可携带完全不同结构的数据。将“只允许合法状态被表达（Make illegal states unrepresentable）”落地到状态机中，可以彻底消除大量空指针与标志位不一致问题：

```rust
#[derive(Debug)]
pub enum JobState {
    Pending { queued_at: u64 },
    Running { worker_id: String, started_at: u64 },
    Succeeded { duration_ms: u64, output_bytes: usize },
    Failed { retryable: bool, reason: String },
}

impl JobState {
    pub fn can_retry(&self) -> bool {
        matches!(self, JobState::Failed { retryable: true, .. })
    }
}
```

## 模式匹配：match、if let 与 let ... else

`match` 在编译期强制**穷尽检查（Exhaustiveness Checking）**——一旦为 `JobState` 新增了 `Cancelled` 变体，所有未覆盖该分支的 `match` 都会立即编译失败，极大降低重构遗漏风险。

对于只关心单一分支或前置校验提前返回的场景，Rust 提供了更简洁的 `if let` 与 `let ... else`（Rust 1.65+）：

```rust
fn format_job_report(state: &JobState) -> String {
    match state {
        JobState::Pending { queued_at } => format!("排队中 (ts={queued_at})"),
        JobState::Running { worker_id, .. } => format!("执行中 (worker={worker_id})"),
        JobState::Succeeded { duration_ms, output_bytes } if *duration_ms > 5_000 => {
            format!("慢任务完成: {duration_ms}ms, {output_bytes}B")
        }
        JobState::Succeeded { duration_ms, .. } => format!("已完成: {duration_ms}ms"),
        JobState::Failed { retryable: true, reason } => format!("可重试失败: {reason}"),
        JobState::Failed { retryable: false, reason } => format!("终止失败: {reason}"),
    }
}

fn require_worker_id(state: &JobState) -> Option<&str> {
    // let ... else 消除多层嵌套缩进，else 分支必须发散（return / break / continue）
    let JobState::Running { worker_id, .. } = state else {
        return None;
    };
    Some(worker_id.as_str())
}
```

## Trait 定义、默认实现与 where 约束

Trait 定义了跨类型共享的行为契约，类似其他语言的接口，但支持**默认方法实现**、**关联类型（Associated Types）**以及对外部类型按“孤儿规则”进行扩展：

```rust
use std::fmt::Display;

pub trait RateLimiter {
    type Key: Eq + std::hash::Hash;

    /// 核心抽象方法，由具体实现提供
    fn allow(&mut self, key: &Self::Key, cost: u32) -> bool;

    /// 默认实现：基于 allow 组合便捷方法
    fn allow_one(&mut self, key: &Self::Key) -> bool {
        self.allow(key, 1)
    }
}

/// 当泛型约束超过两项时，统一移至 where 子句提升函数签名可读性
pub fn audit_request<L, K>(limiter: &mut L, key: &K) -> bool
where
    L: RateLimiter<Key = K>,
    K: Display + Eq + std::hash::Hash,
{
    let ok = limiter.allow_one(key);
    if !ok {
        eprintln!("rate limit exceeded for key={key}");
    }
    ok
}
```

## 静态分发 vs 动态分发：工程选型对比

Rust 中多态分为**静态分发**（泛型 `<T: Trait>` / `impl Trait`）和**动态分发**（Trait Object：`&dyn Trait` / `Box<dyn Trait>`）。两者在性能与灵活性之间存在明确权衡：

| 维度 | 静态分发（`fn f<T: Trait>(x: &T)` / `impl Trait`） | 动态分发（`&dyn Trait` / `Box<dyn Trait>`） |
| --- | --- | --- |
| 分发机制 | 编译期单态化（Monomorphization），每个具体类型生成独立代码 | 运行期通过胖指针中的虚表（vtable）间接跳转 |
| 运行性能 | 零开销，允许内联与深度 LLVM 优化 | 存在一次间接寻址，阻止跨虚表内联 |
| 编译产物 | 泛型实例化过多时可能造成二进制膨胀与编译变慢 | 单份机器码，显著减小代码体积 |
| 异构集合 | 不支持（`Vec<T>` 只能放同一种具体类型） | 原生支持（如 `Vec<Box<dyn Plugin>>`） |
| 适用场景 | 核心算法、序列化器、高频热路径 | 插件注册表、中间件链、I/O 抽象与测试桩 |

```rust
pub trait Exporter: Send + Sync {
    fn export(&self, metric: &str, value: f64);
}

// 异构容器必须使用动态分发
pub struct TelemetryPipeline {
    exporters: Vec<Box<dyn Exporter>>,
}

impl TelemetryPipeline {
    pub fn emit(&self, metric: &str, value: f64) {
        for exporter in &self.exporters {
            exporter.export(metric, value);
        }
    }
}
```

## 常见踩坑与设计守则

- **过度使用 `_ =>` 通配分支**：在 `match` 中随手写 `_ => ()` 会掩盖未来新增枚举变体时的编译提醒；除非明确忽略已知其余变体，否则尽量显式列出变体。
- **不满足对象安全（Dyn-Compatibility）**：如果 Trait 包含泛型方法（如 `fn send<T>(&self, v: T)`）或返回 `Self`，则无法构造 `dyn Trait`。可为这类方法附加 `where Self: Sized` 约束，使其在保留静态能力的同时不破坏对象安全。
- **孤儿规则（Orphan Rule）限制**：不能为外部 crate 的类型实现外部 crate 的 Trait。标准解法是用本地 Newtype 元组结构体包裹目标类型后再 `impl`。
- **合理派生标准 Trait**：值对象建议优先派生 `Debug, Clone, PartialEq, Eq`；但对包含敏感凭证（如密码、API Token）的结构体应手动实现 `Debug` 并脱敏输出，避免日志泄漏。
