## 表驱动测试、`t.Run` 子测试与 `t.Helper()`

Go 社区最推崇的测试风格是**表驱动测试（Table-Driven Tests）**：将输入、预期输出和边界条件组织为用例切片，通过 `t.Run(tc.name, ...)` 运行独立子测试，失败时能精准定位到具体用例并支持单用例定向回放（`go test -run TestCalcDiscount/vip_cap`）。

```go
package pricing

import "testing"

func assertEqual[T comparable](t *testing.T, got, want T) {
	t.Helper() // 标记为辅助函数，报错行号直接指向调用方而非此处
	if got != want {
		t.Fatalf("got %v, want %v", got, want)
	}
}

func TestCalcDiscount(t *testing.T) {
	t.Parallel() // 允许与其他顶层测试并行执行

	tests := []struct {
		name    string
		amount  int64
		isVIP   bool
		want    int64
		wantErr bool
	}{
		{name: "normal_order", amount: 1000, isVIP: false, want: 1000},
		{name: "vip_90_percent", amount: 1000, isVIP: true, want: 900},
		{name: "zero_amount", amount: 0, isVIP: true, want: 0},
		{name: "negative_amount", amount: -10, isVIP: false, wantErr: true},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel() // 无共享可变状态时开启子测试并行，大幅加速套件
			got, err := CalcDiscount(tc.amount, tc.isVIP)
			if (err != nil) != tc.wantErr {
				t.Fatalf("err = %v, wantErr = %v", err, tc.wantErr)
			}
			if !tc.wantErr {
				assertEqual(t, got, tc.want)
			}
		})
	}
}
```

**实用技巧**：善用 `t.TempDir()` 创建用例专属临时目录（测试结束后自动清理）和 `t.Cleanup(fn)` 注册资源回收钩子，替代脆弱的手工清理逻辑。

## `net/http/httptest` 接口级无端口测试

使用标准库 `httptest` 可以不监听真实网络端口直接测试 `http.Handler`（`httptest.NewRecorder`），也可以快速拉起本地临时 HTTP Server 模拟下游三方接口（`httptest.NewServer`）：

```go
package handler_test

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestCreateOrderHandler(t *testing.T) {
	mux := newTestMux()

	req := httptest.NewRequest(http.MethodPost, "/api/v1/orders", strings.NewReader(`{"sku":"BOOK-1","qty":2}`))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()

	mux.ServeHTTP(rec, req)

	if rec.Code != http.StatusCreated {
		t.Fatalf("status = %d, want 201, body = %s", rec.Code, rec.Body.String())
	}

	var resp struct {
		OrderID string `json:"order_id"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode json: %v", err)
	}
	if resp.OrderID == "" {
		t.Fatal("expected non-empty order_id")
	}
}
```

## 基准测试（Benchmark）与 `-benchmem` 内存分配分析

性能优化必须以数据为依据。Go 原生 `testing.B` 可同时度量单次耗时（`ns/op`）、堆分配字节数（`B/op`）与分配次数（`allocs/op`）：

```go
func BenchmarkJoinStrings(b *testing.B) {
	parts := []string{"order", "2026", "shanghai", "vip", "0001"}
	b.ReportAllocs() // 等价于命令行传 -benchmem
	b.ResetTimer()   // 排除前置数据准备耗时

	for i := 0; i < b.N; i++ { // Go 1.24+ 可直接使用更简洁的 for b.Loop()
		_ = strings.Join(parts, "-")
	}
}
```

常用压测与覆盖率命令：

```bash
# 运行基准测试 5 轮并输出内存分配统计，便于用 benchstat 对比优化前后差异
go test -bench=BenchmarkJoinStrings -benchmem -count=5 ./pkg/text > old.txt

# 开启竞态检测并生成覆盖率报告
go test -race -coverprofile=coverage.out -covermode=atomic ./...

# 查看每个函数的精确覆盖率与浏览器可视化高亮
go tool cover -func=coverage.out
go tool cover -html=coverage.out
```

| 指标 / 参数 | 含义与关注重点 |
| --- | --- |
| `ns/op` | 单次操作平均纳秒耗时，对比不同算法 CPU 开销 |
| `B/op` | 单次操作在堆上分配的字节数，直接关联 GC 触发频率 |
| `allocs/op` | 单次操作堆分配次数，热路径应尽量压低至 `0` 或 `1` |
| `-count=1` | 强制禁用 Go 测试结果缓存，适合集成测试或排查偶发 flaky 用例 |
| `benchstat` | 官方统计工具（`golang.org/x/perf/cmd/benchstat`），给出置信区间与 p-value |

## Go 1.18+ `Fuzz` 模糊测试

针对解析器、编解码器、签名校验、路由匹配等处理不可信外部输入的模块，手写用例很难覆盖极端畸形字节。内置模糊测试会根据代码覆盖率反馈自动变异输入，高效挖掘 `panic`、越界与死循环：

```go
func FuzzParseToken(f *testing.F) {
	// 1. 注入合法与边界种子语料
	f.Add("v1.user123.abcdef")
	f.Add("")
	f.Add("...")

	// 2. 模糊目标：验证任意输入下绝不 panic，且合法解码结果能稳定重编码
	f.Fuzz(func(t *testing.T, raw string) {
		tok, err := ParseToken(raw)
		if err != nil {
			return
		}
		if tok.UserID == "" {
			t.Fatalf("parsed token has empty user_id for raw=%q", raw)
		}
	})
}
```

```bash
# 持续模糊测试 30 秒；若发现失败输入，会自动固化到 testdata/fuzz/FuzzParseToken/ 下成为回归用例
go test -fuzz=FuzzParseToken -fuzztime=30s ./internal/auth
```

### 测试工程建议

- 优先测试导出行为而非私有实现细节（使用 `package foo_test` 黑盒测试包可自然倒逼 API 设计简洁）。
- 单元测试绝不依赖外网或共享测试库；数据库集成测试可借助 `testcontainers-go` 或独立临时 Schema，并用 `-short` 标志区分快/慢测试。
