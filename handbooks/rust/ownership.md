## 栈、堆内存布局与所有权三大规则

![Rust 所有权、借用检查与生命周期内存模型](/manual-assets/diagrams/rust-ownership-borrow.svg)

Rust 无需垃圾回收器（GC）即可保证内存安全，其核心机制是编译期静态追踪每个值的所有权（Ownership）。理解所有权之前，需要先区分栈与堆的数据存放方式：固定大小的标量与结构体元数据存放在栈上，动态增长的数据（如 `String`、`Vec<T>`）在堆上分配缓冲区，而栈上仅保存指向堆的指针、长度（`len`）与容量（`cap`）。

所有权系统由三条铁律构成：

1. Rust 中的每一个值都有一个**所有者（Owner）**变量。
2. 同一时刻，一个值**只能有一个**所有者。
3. 当所有者离开作用域（Scope）时，该值会被自动 `drop`，其持有的堆内存、文件句柄或锁资源立即释放（RAII）。

```rust
fn process_payload() {
    // s1 在栈上保存 (ptr, len, cap)，字节内容位于堆上
    let s1 = String::from("order-2026-0001");
    {
        // 所有权发生 Move，s1 失效，避免作用域结束时发生 Double Free
        let s2 = s1;
        println!("handling: {s2}");
    } // s2 离开作用域，堆内存精确释放一次
    // println!("{s1}"); // 编译报错 E0382: borrow of moved value: `s1`
}
```

## Move、Copy 与 Clone 的精确语义

在赋值或函数传参时，Rust 根据类型是否实现 `Copy` Trait 决定执行“所有权转移（Move）”还是“按位浅拷贝（Copy）”。

| 语义机制 | 触发方式 | 内存开销 | 典型类型 | 工程建议 |
| --- | --- | --- | --- | --- |
| **Move** | 默认赋值/传参 | O(1) 栈拷贝并使源变量失效 | `String`、`Vec<T>`、`File` | 优先通过移动交接大对象所有权，零堆拷贝 |
| **Copy** | 隐式按位复制 | 极小（仅限栈上简单数据） | `i32`、`f64`、`bool`、`&T`、`[u8; 16]` | 仅对小型 POD 结构体派生 `#[derive(Copy, Clone)]` |
| **Clone** | 显式调用 `.clone()` | 可能触发堆分配（O(n)） | 任意实现 `Clone` 的类型 | 热路径避免随手 `.clone()`，先审视是否只需借用 |

> 实现 `Drop` Trait 的类型绝不允许实现 `Copy`。如果一个结构体包含任意非 `Copy` 字段（如 `String`），编译器会拒绝为其派生 `Copy`。

## 借用规则：共享不可变 vs 独占可变

如果每次传参都转移所有权再返回，代码将极其繁琐。Rust 提供**引用（Reference）**机制实现“借用（Borrowing）”而不获取所有权，并在编译期强制执行读写互斥规则：

- 任意时刻，要么存在**任意多个不可变引用**（`&T`），要么只存在**一个可变引用**（`&mut T`），二者不可同时活跃。
- 引用必须始终有效，绝不允许出现悬垂引用（Dangling Reference）。

自 Rust 2018 引入非词法生命周期（NLL, Non-Lexical Lifetimes）后，引用的活跃期在**最后一次使用点**结束，而非等到花括号 `}` 结尾：

```rust
fn update_buffer() {
    let mut items = vec![10, 20, 30];

    let first = &items[0];
    let second = &items[1];
    println!("snapshot: {first}, {second}");
    // first 与 second 的最后使用点到此结束，不可变借用释放

    // 因此可以安全地发起可变借用，不会触发 E0502 冲突
    items.push(40);
    println!("updated len: {}", items.len());
}
```

## 切片（Slice）：安全地借用连续视图

切片 `&str` 与 `&[T]` 是指向连续内存片段的胖指针（由数据指针与长度组成），既不拥有底层数据，也不触发堆分配。在设计函数签名时，接受切片比接受拥有所有权的容器更具通用性：

```rust
/// 接收 &str 而非 &String，同时兼容字面量、String 及子串切片
fn extract_tenant_id(header: &str) -> Option<&str> {
    let trimmed = header.trim();
    trimmed.strip_prefix("tenant:")
}

/// 接收 &[u64] 而非 &Vec<u64>，兼容数组、Vec 和窗口切片
fn moving_average(window: &[u64]) -> f64 {
    if window.is_empty() {
        return 0.0;
    }
    let sum: u64 = window.iter().sum();
    sum as f64 / window.len() as f64
}

fn main() {
    let raw = String::from("  tenant:acme-prod  ");
    assert_eq!(extract_tenant_id(&raw), Some("acme-prod"));

    let metrics = [100_u64, 120, 140, 160];
    assert_eq!(moving_average(&metrics[1..]), 140.0);
}
```

## 显式生命周期标注与省略规则

生命周期（Lifetime，如 `'a`）并不改变值的真实存活时长，而是向编译器描述**输入引用与输出引用之间的存活约束关系**。当函数存在多个引用参数且返回引用时，编译器无法推导返回值借用自哪一个入参，必须显式标注：

```rust
/// 返回值的存活期不超过 x 和 y 中较短的那个
fn pick_newer<'a>(primary: &'a str, fallback: &'a str) -> &'a str {
    if primary.is_empty() { fallback } else { primary }
}

/// 结构体持有引用时必须声明生命周期，确保结构体不会比被引用的缓冲区活得更久
struct LogView<'a> {
    level: &'a str,
    message: &'a str,
}

impl<'a> LogView<'a> {
    fn summary(&self) -> &'a str {
        self.message
    }
}
```

日常代码很少写满 `'a`，因为编译器内置了三条**生命周期省略规则（Lifetime Elision Rules）**：
1. 每个被省略的引用参数各自获得一个独立的生命周期参数。
2. 如果输入参数中恰好只有一个生命周期（非方法函数），则它被赋予所有输出引用。
3. 如果是方法（含 `&self` 或 `&mut self`），则 `self` 的生命周期默认赋予所有输出引用。

## 读懂 Borrow Checker 报错与排错心法

面对借用检查器报错时，不要盲目用 `.clone()` 或 `Rc<RefCell<T>>` 绕过，应按以下常见错误码定位数据流设计问题：

- **`E0382`（使用已移动的值）**：检查是否在循环体或闭包内消耗了外部值；如仅需读取，改为传 `&T` 或调用 `.as_deref()`。
- **`E0502`（同时存在可变与不可变借用）**：缩小不可变引用的作用域，或在修改结构体的不同字段时拆解借用（Rust 允许同时可变借用同一结构体的不同独立字段，但调用 `&mut self` 方法会锁住整个结构体）。
- **`E0597`（值活得不够久）**：常见于在函数内创建临时 `String` 却试图返回 `&str`；此时函数应返回拥有所有权的 `String` 或 `Cow<'a, str>`，而非强行加生命周期标注。
- **反模式警示**：避免编写自引用结构体（结构体一个字段保存另一个字段的引用），这类设计在发生 Move 时必然破坏指针有效性，应改为存储索引偏移量或拆分所有权层次。
