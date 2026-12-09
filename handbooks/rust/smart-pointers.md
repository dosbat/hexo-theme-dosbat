## 智能指针选型全景图

Rust 的智能指针不仅管理堆内存所有权，还实现了 `Deref`（自动解引用）与 `Drop`（确定性析构），并通过组合提供“共享所有权”与“内部可变性（Interior Mutability）”能力。工程选型可直接对照下表：

| 智能指针 / 组合 | 所有权模型 | 可变性检查时机 | 线程安全 | 典型使用场景 |
| --- | --- | --- | --- | --- |
| `Box<T>` | 单一所有权 | 编译期 | 取决于 `T` | 堆分配大对象、递归数据结构、Trait Object |
| `Rc<T>` | 单线程多所有权 | 不可变 | 否（`!Send`） | 单线程图/AST 共享节点、UI 状态树 |
| `Arc<T>` | 跨线程多所有权 | 不可变 | 是（当 `T: Send + Sync`） | 多线程共享只读配置、连接池句柄 |
| `RefCell<T>` | 单一所有权 | **运行期**检查 | 否（`!Sync`） | 配合 `Rc<RefCell<T>>` 实现单线程可变共享 |
| `Mutex<T>` / `RwLock<T>` | 单一所有权 | 运行期加锁 | 是 | 配合 `Arc<Mutex<T>>` 实现跨线程可变状态 |
| `Weak<T>` | 非拥有弱引用 | 需先 `upgrade()` | 随 `Rc`/`Arc` | 缓存索引、树形父指针、打破循环引用内存泄漏 |

## Box<T>：堆分配与递归类型定长化

编译器必须在编译期算出每个类型的确切字节大小。递归枚举（如链表、表达式 AST）若直接嵌套自身会导致无限大小报错 `E0072`，用 `Box<T>` 包装后该字段只占一个定长指针（64 位平台 8 字节）：

```rust
#[derive(Debug)]
pub enum Expr {
    Literal(i64),
    Add(Box<Expr>, Box<Expr>),
    Mul(Box<Expr>, Box<Expr>),
}

impl Expr {
    pub fn eval(&self) -> i64 {
        match self {
            Expr::Literal(v) => *v,
            Expr::Add(lhs, rhs) => lhs.eval() + rhs.eval(),
            Expr::Mul(lhs, rhs) => lhs.eval() * rhs.eval(),
        }
    }
}
```

当结构体体积非常大（例如几 KB 的协议帧）且频繁在函数间 Move 时，将其放入 `Box<T>` 也可以避免栈溢出与大块栈内存拷贝。

## Rc<T>、RefCell<T> 与 Weak<T> 打破循环引用

在单线程场景下，`Rc::clone(&ptr)` 仅递增引用计数而不深拷贝底层数据（约定写作 `Rc::clone(&x)` 而非 `x.clone()`，向阅读者明确表达这是低成本计数拷贝）。若需要在共享引用的前提下修改内部值，可嵌套 `RefCell<T>`，将借用规则推迟到运行期检查——但违反规则（同一时刻存在重叠的 `borrow()` 与 `borrow_mut()`）会直接触发 panic。

双向引用（如父节点持有子节点 `Rc`，子节点又持有父节点）极易造成引用计数永不归零的内存泄漏。正确做法是**从属方向一律持有 `Weak<T>`**：

```rust
use std::cell::RefCell;
use std::rc::{Rc, Weak};

struct Node {
    name: String,
    parent: RefCell<Weak<Node>>,
    children: RefCell<Vec<Rc<Node>>>,
}

fn build_tree() {
    let root = Rc::new(Node {
        name: "root".into(),
        parent: RefCell::new(Weak::new()),
        children: RefCell::new(vec![]),
    });

    let child = Rc::new(Node {
        name: "worker-1".into(),
        parent: RefCell::new(Rc::downgrade(&root)),
        children: RefCell::new(vec![]),
    });

    root.children.borrow_mut().push(Rc::clone(&child));

    // 访问父节点时通过 upgrade() 临时升级为 Option<Rc<Node>>
    if let Some(parent) = child.parent.borrow().upgrade() {
        println!("{} -> parent is {}", child.name, parent.name);
    }
}
```

## Arc<T>、Mutex<T>、RwLock<T> 与锁工程实践

跨线程共享状态必须使用原子引用计数 `Arc<T>`。与 C++/Go 将互斥锁与被保护数据分离不同，Rust 的 `Mutex<T>` **把数据包装在锁内部**：不调用 `.lock()` 就根本无法拿到 `&mut T`，从类型系统上杜绝“忘记加锁直接读共享变量”的并发 Bug。

```rust
use std::collections::HashMap;
use std::sync::{Arc, RwLock};

#[derive(Clone, Default)]
pub struct RouteTable {
    inner: Arc<RwLock<HashMap<String, String>>>,
}

impl RouteTable {
    pub fn resolve(&self, host: &str) -> Option<String> {
        // 读多写少场景用 RwLock 允许多个读线程并发访问
        let guard = self.inner.read().unwrap_or_else(|e| e.into_inner());
        guard.get(host).cloned()
    } // 读锁守卫离开作用域立即自动释放

    pub fn update(&self, host: String, upstream: String) {
        let mut guard = self.inner.write().unwrap_or_else(|e| e.into_inner());
        guard.insert(host, upstream);
    }
}
```

关于锁中毒（Poisoning）与防死锁规范：
- **锁中毒处理**：当某线程持锁期间发生 panic，标准库 `std::sync::Mutex` 会将锁标记为 Poisoned，后续调用 `.lock()` 返回 `Err(PoisonError)`。可根据业务一致性决定直接传播错误，或在确认数据仍有效时用 `unwrap_or_else(|e| e.into_inner())` 恢复；若不需要中毒机制且追求更高性能，生产常用 `parking_lot::Mutex`。
- **最小化持锁区间**：拿到 `MutexGuard` 后只做纯内存读写，**绝不在持锁期间执行网络 I/O、磁盘读写或调用未知回调函数**；必要时先 `clone` 出数据并显式 `drop(guard)` 再执行耗时操作。
- **固定加锁顺序**：需要同时获取多把锁时，全项目必须约定统一的获取顺序，消除 AB-BA 死锁。

## Send 与 Sync：并发安全的编译期基石

Rust 并发安全并非靠关键字魔法，而是由两个自动派生的标记 Trait（Marker Trait）约束：

- **`Send`**：表示类型的值可以安全地将所有权**转移**到另一个线程（绝大多数类型均实现；`Rc<T>` 与裸指针未实现）。
- **`Sync`**：表示类型可以安全地在多线程间**共享不可变引用**，数学定义等价于 `&T: Send`（`RefCell<T>`、`Cell<T>` 未实现，因为非原子内部可变性会导致数据竞争）。

一旦在编译期看到 `` `Rc<T>` cannot be sent between threads safely ``，说明某个非线程安全类型被跨线程捕获，应当替换为 `Arc<T>` 或将状态保留在单线程局部作用域中，绝不可随手写 `unsafe impl Send`。
