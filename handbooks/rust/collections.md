## Vec<T> 内存布局、扩容策略与预分配

`Vec<T>` 是 Rust 最常用的连续动态数组，栈上仅占 3 个机器字（`ptr`、`len`、`cap`），所有元素连续排列在堆上，对 CPU L1/L2 缓存极度友好。当 `len == cap` 再调用 `push` 时，`Vec` 会向分配器申请大约 2 倍大小的新内存块，并将旧元素逐字节搬迁，在高频热路径下会引入明显的分配器锁竞争与尾延迟抖动。

```rust
fn collect_active_ids(total_hint: usize, raw_rows: &[(u64, bool)]) -> Vec<u64> {
    // 预估容量，避免循环中多次倍增扩容与数据搬迁
    let mut ids = Vec::with_capacity(total_hint);
    for &(id, active) in raw_rows {
        if active {
            ids.push(id);
        }
    }
    // 如果生命周期较长且最终元素远少于容量，可主动归还多余堆内存
    ids.shrink_to_fit();
    ids
}
```

工程中删除元素时也有关键技巧：若不关心数组顺序，使用 `vec.swap_remove(idx)` 可在 **O(1)** 时间内完成删除（用末尾元素填补空位），而 `vec.remove(idx)` 需要搬移后续所有元素（O(n)）；批量过滤则优先使用原地方法 `vec.retain(|x| *x > 0)`，避免额外分配新 `Vec`。

## String 与 &str：UTF-8 编码与安全切片边界

Rust 的 `String`（堆上拥有所有权的 `Vec<u8>` 包装）与 `&str`（UTF-8 字节切片）在类型层保证**始终为合法 UTF-8 序列**。正因为 UTF-8 是变长编码（ASCII 占 1 字节，常见汉字占 3 字节，Emoji 常占 4 字节），Rust 刻意禁止直接按整数下标索引 `s[0]`，避免语义混淆（字节 vs 标量值 vs 字素簇）。

```rust
fn safe_truncate_utf8(input: &str, max_bytes: usize) -> &str {
    if input.len() <= max_bytes {
        return input;
    }
    // 绝不能直接写 &input[..max_bytes]，若落在多字节字符中间会立即 panic
    let mut end = max_bytes;
    while end > 0 && !input.is_char_boundary(end) {
        end -= 1;
    }
    &input[..end]
}

fn inspect_text() {
    let text = "订单号#2026✅";
    println!("bytes={}, chars={}", text.len(), text.chars().count());
    // 字节级切片安全截断，保证不会劈开中文字符
    assert_eq!(safe_truncate_utf8(text, 7), "订单");
}
```

> 字符串拼接避免在循环里反复使用 `s = s + &part` 或多次 `format!`，应预先 `String::with_capacity(...)` 并使用 `push_str` 或 `std::fmt::Write` 的 `write!(&mut buf, ...)` 写入同一个缓冲区。

## HashMap、BTreeMap 与 entry() API

标准库提供两种核心映射结构，按查询特征选择：

| 容器 | 底层结构 | 查找复杂度 | 键约束 | 适用场景 |
| --- | --- | --- | --- | --- |
| `HashMap<K, V>` | SwissTable（开放寻址哈希表） | 平均 O(1) | `Eq + Hash` | 通用键值查找、去重计数、路由表 |
| `BTreeMap<K, V>` | B 树（缓存友好的有序节点） | O(log n) | `Ord` | 范围查询（`range(..)`）、有序输出、滑动窗口索引 |

`HashMap` 默认使用 SipHash 1-3 防止 HashDoS 攻击；若键为可信内部整数且追求极致吞吐，可替换为 `rustc-hash::FxHashMap` 或 `ahash::AHashMap`。更新计数或懒初始化值时，务必使用 `entry()` API，**一次哈希定位完成读写**，杜绝 `contains_key` + `insert` 的双倍查找：

```rust
use std::collections::{BTreeMap, HashMap};

fn count_status_codes(logs: &[(&str, u16)]) -> (HashMap<u16, usize>, BTreeMap<String, Vec<u16>>) {
    let mut code_freq: HashMap<u16, usize> = HashMap::with_capacity(16);
    let mut by_service: BTreeMap<String, Vec<u16>> = BTreeMap::new();

    for &(service, code) in logs {
        *code_freq.entry(code).or_insert(0) += 1;

        // 只有在键不存在时才分配 String 键名与 Vec
        if let Some(list) = by_service.get_mut(service) {
            list.push(code);
        } else {
            by_service.insert(service.to_owned(), vec![code]);
        }
    }
    (code_freq, by_service)
}
```

## iter()、iter_mut() 与 into_iter() 所有权差异

三种迭代器构造方法的区别直接决定集合的所有权归属，理解清楚能避开绝大多数循环借用报错：

- `collection.iter()`：产出不可变引用 `&T`，原集合保持完好（对应 `for item in &vec`）。
- `collection.iter_mut()`：产出可变引用 `&mut T`，允许原地修改元素（对应 `for item in &mut vec`）。
- `collection.into_iter()`：消耗集合本身并按值产出 `T`，将元素所有权移出（对应 `for item in vec`）。

## 零成本迭代器链：惰性求值与零中间分配

Rust 迭代器是完全惰性的（Lazy）：串联 `filter`、`map`、`take`、`enumerate` 不会分配任何中间 `Vec`，LLVM 会将整条迭代器链内联融合为紧凑的单一循环，性能通常持平甚至超越手写下标循环（因为消除了每次下标访问的边界检查）：

```rust
struct MetricSample<'a> {
    host: &'a str,
    latency_ms: u64,
    ok: bool,
}

fn top_slow_hosts<'a>(samples: &'a [MetricSample<'a>], threshold_ms: u64) -> Vec<(&'a str, u64)> {
    samples
        .iter()
        .filter(|s| s.ok && s.latency_ms >= threshold_ms)
        .map(|s| (s.host, s.latency_ms))
        .take(10)
        .collect()
}

/// 利用 collect::<Result<Vec<_>, _>>() 实现遇到首个错误即短路退出
fn parse_all_ports(raw_list: &[&str]) -> Result<Vec<u16>, std::num::ParseIntError> {
    raw_list.iter().map(|s| s.parse::<u16>()).collect()
}
```

## 常见踩坑与性能清单

- **在 `entry(key.to_owned())` 中无谓分配**：`HashMap::entry` 要求传入拥有所有权的键 `K`。若大部分请求都会命中已有键，先执行 `map.get_mut(key_str)`，仅未命中时再分配 `String` 插入，或使用 `raw_entry` / `hashbrown` 避免热路径分配。
- **把 `Iterator::count()` 或 `collect::<Vec<_>>()` 当条件判断**：判断是否存在匹配元素应使用 `.any(...)`，判断是否为空用 `.next().is_none()`，避免白白遍历完整个流。
- **忽略 `fold` 与 `try_fold`**：需要把流聚合为单个统计结构体（如同时求 `min/max/sum/count`）时，用一次 `.fold(...)` 单趟扫完，避免对同一切片重复遍历四次。
- **切片排序注意浮点数 `NaN`**：`f64` 未实现 `Ord`，排序时请使用 `slice.sort_by(f64::total_cmp)` 而非 `partial_cmp(...).unwrap()`，彻底消除脏数据 `NaN` 引发的 panic。
