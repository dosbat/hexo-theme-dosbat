## 结构体组合代替继承

Go 没有传统面向对象的类继承，而是通过**结构体嵌入（Embedding）**实现代码复用与行为组合。被嵌入类型的方法会被“提升”到外层结构体，但底层依然是组合关系而非父子多态——当嵌入类型的方法内部调用其他方法时，接收者仍然是嵌入类型自身。

```go
package main

import (
	"fmt"
	"sync"
	"time"
)

type AuditMeta struct {
	CreatedAt time.Time
	UpdatedBy string
}

func (m AuditMeta) Summary() string {
	return fmt.Sprintf("updated_by=%s at=%s", m.UpdatedBy, m.CreatedAt.Format(time.RFC3339))
}

type Order struct {
	AuditMeta // 匿名嵌入，自动提升 CreatedAt、UpdatedBy 与 Summary()
	mu        sync.Mutex
	OrderNo   string
	Amount    int64
}

func main() {
	o := Order{
		AuditMeta: AuditMeta{CreatedAt: time.Now(), UpdatedBy: "system"},
		OrderNo:   "ORD-20260001",
	}
	fmt.Println(o.Summary()) // 直接调用提升的方法
}
```

**注意**：不要把 `sync.Mutex` 作为匿名字段直接嵌入导出结构体中，否则 `Lock()`/`Unlock()` 会变成该类型的公开 API，破坏封装性；应当命名为私有字段 `mu sync.Mutex`。

## 隐式接口实现与小接口原则

Go 的接口采用**隐式实现（Structural Typing）**：只要类型实现了接口声明的全部方法，就自动满足该接口，无需 `implements` 关键字。因此，**接口应该定义在使用方（Consumer），而不是实现方（Producer）**，并且越精简越有生命力（例如 `io.Reader`、`io.Writer`、`fmt.Stringer`）。

```go
package service

import "context"

// 在业务层按需定义最小接口，而非强耦合完整的数据库 Repository
type UserFinder interface {
	FindByID(ctx context.Context, id int64) (User, error)
}

type OrderService struct {
	users UserFinder
}

func NewOrderService(users UserFinder) *OrderService {
	return &OrderService{users: users}
}
```

如果希望在编译期静态校验某个实现类型一定满足某接口，推荐写一行零成本断言：

```go
// 编译期保证 *PGUserRepo 实现了 UserFinder，不产生运行时开销
var _ UserFinder = (*PGUserRepo)(nil)
```

## 经典坑：`interface` 的动态类型与动态值 `nil`

Go 的非空接口在底层由两个指针组成：`iface{tab, data}`（空接口 `any` 为 `eface{_type, data}`）。**只有当类型信息和数据指针都为 `nil` 时，接口值才等于 `nil`**。

```go
package main

import "fmt"

type BizError struct {
	Code int
	Msg  string
}

func (e *BizError) Error() string { return e.Msg }

// 错误示范：返回具体指针类型的 nil 赋值给 error 接口
func badCheck(ok bool) error {
	var err *BizError // 此时 err 是 (*BizError)(nil)
	if !ok {
		err = &BizError{Code: 400, Msg: "invalid input"}
	}
	return err // 当 ok==true 时，返回的 interface 为 (type=*BizError, value=nil) != nil!
}

// 正确示范：无错误时显式 return nil
func goodCheck(ok bool) error {
	if !ok {
		return &BizError{Code: 400, Msg: "invalid input"}
	}
	return nil
}

func main() {
	fmt.Println("badCheck(true) == nil:", badCheck(true) == nil)   // false!
	fmt.Println("goodCheck(true) == nil:", goodCheck(true) == nil) // true
}
```

这一陷阱同样频繁出现在自定义 `io.Reader`、Mock 对象以及返回接口的工厂函数中：**函数签名为接口时，内部变量尽量直接声明为接口类型，或在无值分支显式 `return nil`**。

## 类型断言与 `type switch`

面对接口值需要还原具体类型或判断扩展能力时，始终优先使用带 `ok` 的安全断言，避免单值断言在类型不匹配时触发 `panic`。

```go
func describe(v any) string {
	switch x := v.(type) {
	case nil:
		return "nil"
	case string:
		return "string:" + x
	case int, int64:
		return fmt.Sprintf("int:%v", x)
	case fmt.Stringer:
		return "stringer:" + x.String()
	default:
		return fmt.Sprintf("unknown:%T", x)
	}
}

// 可选能力探测（标准库 http.Flusher / http.Hijacker 常用模式）
func tryFlush(w any) {
	if flusher, ok := w.(interface{ Flush() }); ok {
		flusher.Flush()
	}
}
```

## Go 1.18+ 泛型实战：类型参数与约束

泛型适合用来编写**数据结构**（缓存、队列、集合）与**通用容器算法**（过滤、映射、去重、批处理），但不应滥用泛型去替代本该用接口表达的多态行为。

```go
package kit

import "cmp"

// 使用 ~T 支持底层类型为 int/float64 等的自定义命名类型（如 type UserID int64）
type Number interface {
	~int | ~int64 | ~float64
}

// 1. 通用切片映射转换
func Map[In any, Out any](items []In, fn func(In) Out) []Out {
	res := make([]Out, len(items))
	for i, item := range items {
		res[i] = fn(item)
	}
	return res
}

// 2. 通用去重（约束 comparable 允许作为 map 键）
func Unique[T comparable](items []T) []T {
	seen := make(map[T]struct{}, len(items))
	out := make([]T, 0, len(items))
	for _, v := range items {
		if _, ok := seen[v]; !ok {
			seen[v] = struct{}{}
			out = append(out, v)
		}
	}
	return out
}

// 3. 利用标准库 cmp.Ordered 实现通用 Clamp
func Clamp[T cmp.Ordered](v, lo, hi T) T {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}
```

### 接口 vs 泛型选型速查

| 维度 | 优先使用接口（Interface） | 优先使用泛型（Generics） |
| --- | --- | --- |
| 关注点 | 不同类型拥有**不同实现行为**（如 DB/Redis/Mock） | 不同类型共享**完全一致的算法或容器结构** |
| 典型场景 | 依赖注入、`io.Reader`、中间件、策略模式 | `Set[T]`、`LRUCache[K, V]`、分页结构 `Page[T]` |
| 运行时特征 | 动态派发，可能伴随少量堆逃逸 | 编译期单态化/字典化，避免装箱拆箱与反射开销 |
| 当前限制 | 无法表达同类型运算关系 | 结构体方法暂不支持引入新的独立类型参数 |
