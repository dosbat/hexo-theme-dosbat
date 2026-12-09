## 错误链包装：`fmt.Errorf("%w")` 与 `errors.Is` / `As` / `Join`

Go 将错误视为普通值（Errors are values），鼓励在调用边界显式检查并附加上下文信息向上传播。使用 `%w` 动词可以保留原始错误链，而不要用 `%v` 导致底层错误类型丢失。

```go
package order

import (
	"errors"
	"fmt"
)

// 1. 哨兵错误（Sentinel Error）：适合表达明确的静态错误状态
var ErrOrderNotFound = errors.New("order not found")

// 2. 自定义结构化错误：适合携带错误码、字段名等动态上下文
type ValidationError struct {
	Field string
	Msg   string
}

func (e *ValidationError) Error() string {
	return fmt.Sprintf("invalid field %s: %s", e.Field, e.Msg)
}

func loadOrder(id int64) error {
	if id <= 0 {
		return &ValidationError{Field: "order_id", Msg: "must be positive"}
	}
	return fmt.Errorf("query order %d: %w", id, ErrOrderNotFound)
}

func handle(id int64) {
	err := loadOrder(id)
	if err == nil {
		return
	}
	// 用 errors.Is 替代 err == ErrOrderNotFound，穿透多层包装
	if errors.Is(err, ErrOrderNotFound) {
		fmt.Println("return HTTP 404")
		return
	}
	// 用 errors.As 提取自定义错误类型
	var ve *ValidationError
	if errors.As(err, &ve) {
		fmt.Printf("return HTTP 400: field=%s msg=%s\n", ve.Field, ve.Msg)
		return
	}
}
```

### 多错误聚合：`errors.Join`（Go 1.20+）

批量校验表单或关闭多个资源时，可以用 `errors.Join` 合并多个错误，它会自动忽略 `nil`，且生成的组合错误天然支持 `errors.Is` 和 `errors.As` 匹配其中任意子错误。

```go
func closeAll(closers ...interface{ Close() error }) error {
	var errs []error
	for _, c := range closers {
		errs = append(errs, c.Close())
	}
	return errors.Join(errs...)
}
```

**错误处理黄金原则**：只处理一次（Handle errors once）——要么记录日志并吞掉/转换返回给客户端，要么包装上下文继续向上返回，**切忌每层都打一遍 `slog.Error` 又原样 `return err`**，否则线上一次故障会在日志平台刷出五六条重复告警。

## `defer` 执行顺序与命名返回值陷阱

`defer` 语句在函数返回前按 **LIFO（后进先出）** 顺序执行，但**其参数表达式在 `defer` 注册那一刻就已经求值完毕**。

```go
// 坑 1：参数提前求值
func badDeferLog() {
	status := "init"
	defer fmt.Println("status =", status) // 此时已固定捕获 "init"
	status = "done"
}

// 正确：用闭包延迟读取最新变量值
func goodDeferLog() {
	status := "init"
	defer func() {
		fmt.Println("status =", status) // 输出 "done"
	}()
	status = "done"
}

// 坑 2：利用命名返回值在 defer 中捕获并合并 Close() 错误
func writeReport(path string, data []byte) (retErr error) {
	f, err := os.Create(path)
	if err != nil {
		return err
	}
	defer func() {
		// 写入文件时，Close() 可能因刷盘失败返回错误，绝不能忽略
		retErr = errors.Join(retErr, f.Close())
	}()
	_, err = f.Write(data)
	return err
}
```

**循环中的 `defer` 陷阱**：`defer` 绑定的是**函数作用域**而非 `for` 块作用域。在循环中打开成百上千个文件或 HTTP 响应并直接 `defer f.Close()`，会导致文件描述符直到整个函数结束才释放，引发 `too many open files`；应将单次迭代抽离为独立子函数。

## `panic` 与 `recover` 的合理边界

`panic` 不是 Java/Python 的 `try-catch` 异常机制。业务错误（参数非法、超时、记录不存在）必须通过 `error` 返回；`panic` 仅适用于**程序启动阶段不可恢复的致命配置错误**或**明确违反内部不变量的程序 Bug**。

在 HTTP/RPC 服务中间件或独立后台 Goroutine 的最顶层，应当设置 `recover` 防线，避免单个请求导致整个进程崩溃，并打印堆栈便于排查：

```go
func safeGo(logger *slog.Logger, fn func()) {
	go func() {
		defer func() {
			if r := recover(); r != nil {
				logger.Error("goroutine panic recovered",
					"panic", r,
					"stack", string(debug.Stack()),
				)
			}
		}()
		fn()
	}()
}
```

> 关键点：子 Goroutine 内部触发的 `panic` **无法被父 Goroutine 的 `recover` 捕获**，任何自建的后台协程都必须自行兜底或交给任务调度框架统一保护。

## `log/slog` 生产级结构化日志配置

Go 1.21 起标准库内置了高性能结构化日志包 `log/slog`，在绝大多数场景下可直接替代第三方日志库，配合 ELK、Loki 或云日志服务实现秒级检索。

```go
package logging

import (
	"context"
	"log/slog"
	"os"
)

func NewLogger(env string, level slog.Level) *slog.Logger {
	opts := &slog.HandlerOptions{
		Level:     level,
		AddSource: env != "prod", // 生产高 QPS 场景可按需关闭源码行号以减少开销
	}
	var handler slog.Handler
	if env == "prod" {
		handler = slog.NewJSONHandler(os.Stdout, opts)
	} else {
		handler = slog.NewTextHandler(os.Stdout, opts)
	}
	logger := slog.New(handler).With("service", "order-api", "env", env)
	slog.SetDefault(logger)
	return logger
}

// 高性能用法：使用强类型 slog.Attr 避免 any 装箱，且传递 ctx 便于挂载 trace_id
func logOrderCreated(ctx context.Context, logger *slog.Logger, orderID int64, amount int64) {
	logger.LogAttrs(ctx, slog.LevelInfo, "order created",
		slog.Int64("order_id", orderID),
		slog.Int64("amount_cent", amount),
	)
}
```

| 日志级别 | 使用场景 | 生产建议 |
| --- | --- | --- |
| `DEBUG` | 详细入参、内部状态流转 | 线上默认关闭，可通过 `slog.LevelVar` 支持热切换动态开启 |
| `INFO` | 启动配置、关键业务里程碑、请求摘要 | 保持克制，严禁打印完整大报文或用户敏感明文（密码、Token） |
| `WARN` | 可自愈的降级、重试成功、慢查询阈值命中 | 需配套指标监控趋势，避免演变为长期噪音 |
| `ERROR` | 请求失败、外部依赖异常、数据不一致 | 每条 Error 都应具备可行动的排查上下文（`request_id`、`err`、关键业务 ID） |
