## 值传递与指针传递的真实语义

Go 中**一切参数传递都是值传递**（Pass by Value）。所谓“指针传递”，本质是把指针地址的值拷贝了一份传给被调函数；而 Slice、Map、Channel 之所以在函数内修改元素能影响外部，是因为它们的运行时结构体内部持有指向底层数据的指针。

```go
package main

import "fmt"

type Account struct {
	ID      int64
	Balance int64
}

// 值接收者：操作的是副本，无法修改调用方的 Balance
func (a Account) DepositCopy(amount int64) {
	a.Balance += amount
}

// 指针接收者：修改原结构体字段，同时避免大结构体拷贝
func (a *Account) Deposit(amount int64) {
	if a == nil {
		return
	}
	a.Balance += amount
}

func main() {
	acc := Account{ID: 1001, Balance: 500}
	acc.DepositCopy(100) // Balance 仍为 500
	acc.Deposit(100)     // Balance 变为 600
	fmt.Println(acc.Balance)
}
```

**选型准则**：需要修改接收者状态、结构体包含 `sync.Mutex` 等不可复制字段、或结构体较大（如超过 64 字节）时，统一使用指针接收者，且同一类型的方法集尽量保持值/指针接收者一致。

## Slice 底层三元组与扩容共享底层数组陷阱

切片（Slice）在运行时对应 `reflect.SliceHeader` 三元组：`Data`（指向底层数组的指针）、`Len`（当前长度）、`Cap`（从起始位置到底层数组末尾的容量）。

```go
// 经典坑 1：子切片与原切片共享底层数组，append 未触发扩容时会覆盖原切片后续元素
base := []int{1, 2, 3, 4, 5}
sub := base[0:2]       // len=2, cap=5, 底层数组仍是 base
sub = append(sub, 99)  // 未超 cap，直接覆写 base[2]！
// 此时 base 变成 [1, 2, 99, 4, 5]

// 正确解法 A：使用三索引切片 s[low:high:max] 限制容量，迫使 append 分配新数组
safeSub := base[0:2:2] // len=2, cap=2
safeSub = append(safeSub, 88) // 触发扩容，完全隔离 base

// 正确解法 B：显式 copy（特别适合从大缓冲区截取小片段，防止整个大数组无法被 GC）
func cloneHeader(raw []byte) []byte {
	hdr := make([]byte, 16)
	copy(hdr, raw[:16])
	return hdr // 释放对 MB 级 raw 底层数组的引用
}
```

### Slice 常见误区对照

| 场景 | 错误写法 | 正确写法 | 原因说明 |
| --- | --- | --- | --- |
| 函数内 `append` 回传 | `func add(s []int)` 内只 `append` | 返回新切片 `func add(s []int) []int` | 扩容后 `s.Data` 指向新数组，调用方旧 header 看不到变化 |
| 已知目标容量 | `var s []Item` 后循环 `append` | `s := make([]Item, 0, n)` | 避免多次扩容和底层数组拷贝，显著降低内存分配 |
| 判空逻辑 | `if s == nil` | `if len(s) == 0` | `nil` 切片与空切片 `[]int{}` 语义多数场景等价，但 JSON 序列化不同（`null` vs `[]`） |
| 截取大字节切片 | `return buf[:32]` | `slices.Clone(buf[:32])` | 避免小切片钉住数 MB 的大底层数组导致内存泄漏 |

Go 1.21+ 标准库提供了泛型包 `slices`（`slices.Clone`、`slices.Clip`、`slices.SortFunc`、`slices.Delete` 等），建议优先使用，其中 `slices.Clip(s)` 等价于 `s[:len(s):len(s)]`，能安全收紧容量。

## Map 初始化、无序遍历与非并发安全

Map 是哈希表的引用包装，零值为 `nil`。对 `nil` map **读取不会 panic**（返回零值），但**写入会直接 panic**（`assignment to entry in nil map`）。

```go
package main

import (
	"fmt"
	"maps"
	"slices"
)

func main() {
	// 预分配容量减少哈希桶迁移（rehash）
	scores := make(map[string]int, 16)
	scores["alice"] = 95
	scores["bob"] = 88

	// 必须使用 comma-ok 区分“键不存在”与“值为零值 0”
	if v, ok := scores["charlie"]; !ok {
		fmt.Println("charlie not found, zero value:", v)
	}

	// Map 遍历顺序是刻意随机化的；需要确定顺序时先提取键排序
	keys := slices.Sorted(maps.Keys(scores))
	for _, k := range keys {
		fmt.Printf("%s=%d\n", k, scores[k])
	}
}
```

### Map 生产级避坑清单

1. **不可取元素地址**：`&m["k"]` 无法通过编译，因为扩容迁移桶会改变元素内存地址；如需原地修改结构体字段，可存指针 `map[string]*User` 或读出修改后再写回。
2. **非并发安全**：多个 Goroutine 同时读写同一个 `map` 会直接触发运行时 `fatal error: concurrent map read and map write`（不可被 `recover()` 捕获，进程直接崩溃）。并发场景必须加 `sync.RWMutex` 或使用 `sync.Map`。
3. **只删不缩容**：`delete(m, k)` 仅清空槽位，不会释放已分配的底层哈希桶数组；长期存活、峰值极高后又大量删除的缓存 map，需要定期重建替换或使用分片缓存。

## Struct 标签、内存对齐与零值可用设计

结构体字段声明顺序直接影响内存占用。CPU 访问字段通常要求按字段大小对齐，把大字段放前面、小字段紧凑排列可显著减小单个结构体体积（百万级对象时尤为明显）。

```go
// 对齐不合理：bool(1)+pad(7)+int64(8)+bool(1)+pad(7) = 24 bytes
type BadLayout struct {
	Active bool
	ID     int64
	Admin  bool
}

// 优化后：int64(8)+bool(1)+bool(1)+pad(6) = 16 bytes
type GoodLayout struct {
	ID     int64 `json:"id" db:"id"`
	Active bool  `json:"active" db:"is_active"`
	Admin  bool  `json:"admin,omitempty" db:"is_admin"`
}
```

### 零值可用（Make the Zero Value Useful）

Go 提倡让类型在未显式调用构造函数时也能安全工作（典型代表：`bytes.Buffer`、`sync.Mutex`）。在业务代码中可以这样实践：

```go
type RetryPolicy struct {
	MaxAttempts int // 零值 0 表示使用默认 3 次
}

func (p RetryPolicy) attempts() int {
	if p.MaxAttempts <= 0 {
		return 3
	}
	return p.MaxAttempts
}
```

### 经典语法陷阱提醒

- **`for range` 循环变量**：Go 1.22 起每次迭代都会创建独立的循环变量副本，但在旧版（`go.mod` 声明 `< 1.22`）中迭代变量会复用地址，闭包或取 `&v` 时极易全部指向最后一个元素；升级 `go.mod` 版本或显式遮蔽 `v := v` 可彻底规避。
- **字符串底层是只读字节切片**：`len(s)` 返回的是 UTF-8 字节数而非字符数，统计 Unicode 字符数应使用 `utf8.RuneCountInString(s)`，高频拼接优先使用 `strings.Builder` 并配合 `Grow`。
