## 声明宏 macro_rules! 匹配器与重复语法实战

Rust 的宏系统分为**声明宏（Declarative Macros，`macro_rules!`）**与**过程宏（Procedural Macros）**。与 C 语言基于文本替换的 `#define` 不同，Rust 宏在语法树（Token Tree）层面展开，并遵循词法卫生性（Hygiene），不会意外污染调用方的局部变量。

编写 `macro_rules!` 时，最核心的是准确选用片段指示符（Fragment Specifiers）以及掌握 `$(...)*`、`$(...)+`、`$(...)?` 重复语法：

| 指示符 | 匹配内容 | 典型用途 |
| --- | --- | --- |
| `ident` | 标识符（变量名、类型名、方法名） | 生成结构体字段、getter、枚举分支 |
| `expr` | 任意合法表达式 | 构建 DSL、断言宏、初始化字面量 |
| `ty` | 完整类型标注（如 `Vec<String>`） | 批量为多个基础类型实现同一个 Trait |
| `path` | 路径（如 `std::fmt::Display`） | 路由注册、模块导入 |
| `vis` | 可见性修饰符（`pub`、`pub(crate)` 或空） | 定义强类型包装器（Newtype） |
| `tt` | 单个 Token 或括号包围的 Token 树 | 递归解析自定义 DSL 或转发参数 |

下面给出两个生产中高频复用的声明宏：带预分配容量的 `hash_map!` 与消除重复样板代码的 `impl_from_str_id!`：

```rust
use std::collections::HashMap;

/// 编译期统计键值对数量并直接按容量预分配，避免多次 rehash
macro_rules! count_exprs {
    () => { 0usize };
    ($head:expr $(, $tail:expr)*) => { 1usize + count_exprs!($($tail),*) };
}

macro_rules! hash_map {
    ($($k:expr => $v:expr),* $(,)?) => {{
        let cap = count_exprs!($($k),*);
        let mut map = HashMap::with_capacity(cap);
        $(
            map.insert($k, $v);
        )*
        map
    }};
}

/// 批量生成带校验的强类型 ID，同时自动导出 serde 与 Display
macro_rules! define_id {
    ($($vis:vis struct $name:ident(u64);)+) => {
        $(
            #[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
            $vis struct $name(u64);

            impl $name {
                pub const fn new(raw: u64) -> Option<Self> {
                    if raw == 0 { None } else { Some(Self(raw)) }
                }
                pub const fn get(self) -> u64 {
                    self.0
                }
            }

            impl std::fmt::Display for $name {
                fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                    write!(f, "{}({})", stringify!($name), self.0)
                }
            }
        )+
    };
}

define_id! {
    pub struct TenantId(u64);
    pub struct OrderId(u64);
}
```

> **展开排错技巧**：当宏报错信息难以定位时，安装并执行 `cargo expand --bin app module::item` 直接查看宏展开后的真实 Rust 代码；同时在宏内部引用外部 crate 路径时务必使用 `$crate::...` 前缀，避免调用方未 `use` 时编译失败。

## 派生宏与过程宏的工程边界

过程宏运行在编译期独立 crate（`proc-macro = true`）中，借助 `syn` 解析 TokenStream 并用 `quote` 生成目标代码，包含三类形态：

- **派生宏（`#[derive(Serialize, Deserialize, thiserror::Error)]`）**：最安全、最易理解，仅在现有 `struct`/`enum` 上追加 `impl` 块，不修改原定义。
- **属性宏（`#[tokio::main]`、`#[tracing::instrument]`、`#[axum::debug_handler]`）**：可改写函数签名或注入切面逻辑，适合横切关注点，但要控制嵌套层数以免掩盖真实控制流。
- **函数式宏（`sqlx::query_as!(...)`）**：允许嵌入非 Rust 语法（SQL、HTML 模板、正则），并在编译期执行语法与类型检查。

在大型工作空间中，过度依赖过程宏会显著拉长冷构建时间（`syn` + `quote` 需先在宿主机编译为动态库）。工程原则是：**能用泛型与 Trait 解决的绝不用宏；能用 `macro_rules!` 解决的绝不自建 `proc-macro` crate**。

## Builder 模式：安全构建复杂配置对象

Rust 没有默认参数和函数重载。当客户端或服务配置包含 6 个以上可选字段（超时、重试、TLS 证书、连接池上限等）时，使用 `Builder` 模式配合 `#[must_use]` 可以让调用方按需覆盖配置，并在 `.build()` 阶段集中校验不变量：

```rust
use std::time::Duration;

#[derive(Debug, Clone)]
pub struct HttpClientConfig {
    pub base_url: String,
    pub connect_timeout: Duration,
    pub request_timeout: Duration,
    pub max_retries: u32,
}

#[derive(Debug)]
pub struct HttpClientConfigBuilder {
    base_url: String,
    connect_timeout: Duration,
    request_timeout: Duration,
    max_retries: u32,
}

impl HttpClientConfig {
    pub fn builder(base_url: impl Into<String>) -> HttpClientConfigBuilder {
        HttpClientConfigBuilder {
            base_url: base_url.into(),
            connect_timeout: Duration::from_secs(3),
            request_timeout: Duration::from_secs(15),
            max_retries: 2,
        }
    }
}

impl HttpClientConfigBuilder {
    #[must_use]
    pub fn connect_timeout(mut self, d: Duration) -> Self {
        self.connect_timeout = d;
        self
    }

    #[must_use]
    pub fn request_timeout(mut self, d: Duration) -> Self {
        self.request_timeout = d;
        self
    }

    #[must_use]
    pub fn max_retries(mut self, n: u32) -> Self {
        self.max_retries = n;
        self
    }

    pub fn build(self) -> Result<HttpClientConfig, &'static str> {
        if !self.base_url.starts_with("https://") {
            return Err("production client requires https base_url");
        }
        if self.connect_timeout > self.request_timeout {
            return Err("connect_timeout cannot exceed request_timeout");
        }
        Ok(HttpClientConfig {
            base_url: self.base_url,
            connect_timeout: self.connect_timeout,
            request_timeout: self.request_timeout,
            max_retries: self.max_retries,
        })
    }
}
```

> 消费型 Builder（入参 `mut self -> Self`）最适合链式调用且天然避免内部字段二次克隆；若同一构建器需反复微调生成多个配置，则可改用 `&mut self -> &mut Self` 并让 `build(&self)` 克隆内部状态。

## Type-State 类型状态机模式：编译期杜绝非法状态转换

传统状态机通常在结构体里放一个 `status: Enum` 字段，并在每个方法里用 `if self.status != Paid { return Err(...) }` 做运行期防御。**Type-State 模式**利用零大小类型（ZST）与 `PhantomData<S>` 把状态编码进类型参数，让非法转换直接无法通过编译，且运行期零额外内存开销：

```rust
use std::marker::PhantomData;

pub struct Draft;
pub struct Submitted;
pub struct Paid;

pub struct Order<State> {
    id: u64,
    amount_cents: u64,
    _state: PhantomData<State>,
}

impl Order<Draft> {
    pub fn new(id: u64, amount_cents: u64) -> Self {
        Self { id, amount_cents, _state: PhantomData }
    }

    /// 只有草稿态允许修改金额，消费 self 完成状态跃迁
    pub fn with_amount(mut self, amount_cents: u64) -> Self {
        self.amount_cents = amount_cents;
        self
    }

    pub fn submit(self) -> Order<Submitted> {
        Order { id: self.id, amount_cents: self.amount_cents, _state: PhantomData }
    }
}

impl Order<Submitted> {
    pub fn pay(self, receipt_no: &str) -> Result<Order<Paid>, &'static str> {
        if receipt_no.is_empty() {
            return Err("receipt_no must not be empty");
        }
        Ok(Order { id: self.id, amount_cents: self.amount_cents, _state: PhantomData })
    }
}

impl Order<Paid> {
    pub fn ship(&self) -> String {
        format!("shipping order #{} ({} cents)", self.id, self.amount_cents)
    }
}
```

在上述设计下，调用方若试图对未支付的 `Order<Draft>` 调用 `.ship()`，或对已支付订单重复调用 `.pay()`，编译器会直接报错；消费 `self` 的所有权转移保证了旧状态实例不可复用。对于需要放进同一个 `Vec` 或从数据库动态反序列化的异构状态集合，再在外层用 `enum AnyOrder { Draft(Order<Draft>), Submitted(Order<Submitted>), Paid(Order<Paid>) }` 统一封装即可。

## Newtype 模式、From/Into 与 Deref 透明封装边界

**Newtype 模式**即单字段元组结构体 `struct Meters(f64)`，在零运行期成本（可用 `#[repr(transparent)]` 保证 ABI 等价）下解决两大核心痛点：

1. **类型安全隔离**：防止函数签名 `fn transfer(from: u64, to: u64, amount: u64)` 把 `TenantId`、`AccountId` 和金额传反，消除“参数顺序型”线上事故。
2. **绕过孤儿规则（Orphan Rule）**：Rust 禁止为外部类型实现外部 Trait（例如为 `Vec<String>` 实现 `std::fmt::Display`）。通过 `struct CommaSeparated(Vec<String>)` 包裹后即可合法实现。

围绕封装与类型转换，以下三个 Trait 的职责边界务必分清：

| Trait | 语义定位 | 推荐做法 | 常见误用（反模式） |
| --- | --- | --- | --- |
| `From<T>` / `Into<U>` | 无损值转换（实现 `From` 自动获得 `Into`） | 在模块边界转换错误类型、DTO 与领域模型 | 滥用 `From` 执行可能失败的解析（应改用 `TryFrom`） |
| `AsRef<T>` / `Borrow<T>` | 廉价借用视图 | 函数参数接收 `impl AsRef<Path>` 或 `impl AsRef<str>` | 为破坏相等性/哈希一致性的类型实现 `Borrow` |
| `Deref` / `DerefMut` | **仅用于智能指针语义**（如 `Box`、`Arc`、`MutexGuard`） | 透明代理底层切片或守卫引用 | 为普通业务结构体实现 `Deref` 企图模拟 OOP 继承 |

> **为什么不该为业务 Newtype 随意实现 `Deref`**：如果你定义了 `struct ValidatedEmail(String)` 并实现 `DerefMut<Target = String>`，外部代码就可以直接 `email.clear()` 破坏邮箱合法性不变量。对于只读暴露底层字符串的场景，优先提供 `pub fn as_str(&self) -> &str` 或实现 `AsRef<str>`，将修改入口严格收口到带校验的方法中。
