## `.proto` 契约设计与 `protoc` 代码生成

gRPC 基于 HTTP/2 多路复用与 Protocol Buffers 二进制序列化，在微服务内部通信中兼具低延迟与强类型契约优势。定义 `.proto` 时应从一开始遵循向后兼容演进原则：

- **字段号永不复用**：删除旧字段时必须通过 `reserved` 保留编号与名称，防止新版本反序列化误解析旧数据。
- **标量默认值不可区分“未传”与“零值”**：在需要区分“未修改”与“显式置零”的更新接口中，优先使用 `optional`（proto3 支持）或 `google.protobuf.FieldMask`。
- **统一版本包名与 `go_package`**：按 `order.v1` 组织包路径，避免跨版本破坏性变更。

```protobuf
syntax = "proto3";

package order.v1;

option go_package = "github.com/acme/order-svc/gen/order/v1;orderv1";

import "google/protobuf/timestamp.proto";

service OrderService {
  rpc GetOrder(GetOrderRequest) returns (GetOrderResponse);
  rpc WatchOrderEvents(WatchOrderEventsRequest) returns (stream OrderEvent);
}

message GetOrderRequest {
  string order_id = 1;
}

message GetOrderResponse {
  string order_id = 1;
  int64 amount_cents = 2; // 金额统一使用最小货币单位（分），严禁 float/double
  string status = 3;
  google.protobuf.Timestamp created_at = 4;
  reserved 5;
  reserved "legacy_flag";
}

message WatchOrderEventsRequest {
  string order_id = 1;
}

message OrderEvent {
  string event_id = 1;
  string status = 2;
  google.protobuf.Timestamp occurred_at = 3;
}
```

使用官方插件生成 Go 桩代码（生产推荐进一步接入 `buf` 做 lint 与破坏性变更检测）：

```bash
go install google.golang.org/protobuf/cmd/protoc-gen-go@latest
go install google.golang.org/grpc/cmd/protoc-gen-go-grpc@latest

protoc \
  --go_out=. --go_opt=paths=source_relative \
  --go-grpc_out=. --go-grpc_opt=paths=source_relative \
  api/order/v1/order.proto
```

## Unary 与 Server Streaming 服务端实战

服务端实现必须嵌入 `orderv1.UnimplementedOrderServiceServer` 以保持前向兼容；所有业务错误必须使用 `status.Error` / `status.Errorf` 映射为标准 gRPC 状态码（如 `codes.InvalidArgument`、`codes.NotFound`、`codes.FailedPrecondition`），切忌直接返回裸 `errors.New`（会被统一包装为 `codes.Unknown`，导致上游无法区分是否可重试）。

```go
package server

import (
	"context"
	"errors"
	"time"

	orderv1 "github.com/acme/order-svc/gen/order/v1"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/timestamppb"
)

type OrderServer struct {
	orderv1.UnimplementedOrderServiceServer
	repo OrderRepository
}

func (s *OrderServer) GetOrder(ctx context.Context, req *orderv1.GetOrderRequest) (*orderv1.GetOrderResponse, error) {
	if req.GetOrderId() == "" {
		return nil, status.Error(codes.InvalidArgument, "order_id is required")
	}
	ord, err := s.repo.FindByID(ctx, req.GetOrderId())
	if err != nil {
		if errors.Is(err, ErrOrderNotFound) {
			return nil, status.Errorf(codes.NotFound, "order %s not found", req.GetOrderId())
		}
		return nil, status.Error(codes.Internal, "failed to load order")
	}
	return &orderv1.GetOrderResponse{
		OrderId:     ord.ID,
		AmountCents: ord.AmountCents,
		Status:      ord.Status,
		CreatedAt:   timestamppb.New(ord.CreatedAt),
	}, nil
}

// Server Streaming：务必监听 stream.Context().Done()，避免客户端断开后服务端死循环泄漏
func (s *OrderServer) WatchOrderEvents(req *orderv1.WatchOrderEventsRequest, stream orderv1.OrderService_WatchOrderEventsServer) error {
	ctx := stream.Context()
	ticker := time.NewTicker(2 * time.Second)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return status.FromContextError(ctx.Err()).Err()
		case t := <-ticker.C:
			ev := &orderv1.OrderEvent{
				EventId:    "evt-" + t.Format("150405"),
				Status:     "PAID",
				OccurredAt: timestamppb.New(t),
			}
			if err := stream.Send(ev); err != nil {
				return err
			}
		}
	}
}
```

## Deadline 传播与 Metadata 透传

gRPC 原生支持 **Deadline 跨跳传播**：A 服务设定 `2s` 超时调用 B，B 耗时 `600ms` 后再透传同一 `ctx` 调用 C 时，C 侧看到的剩余预算会自动衰减为约 `1.4s`，从而避免“上游已放弃、下游仍在空耗资源”。客户端绝不可在不带 Deadline 的 `context.Background()` 上发起线上 RPC。

自定义请求头（如 `authorization`、`x-request-id`、`x-tenant-id`）通过 `google.golang.org/grpc/metadata` 传递，**所有 Key 在传输时都会被规范化为小写**：

```go
// 客户端附加 Metadata 并设置单次调用 Deadline
ctx, cancel := context.WithTimeout(parentCtx, 1500*time.Millisecond)
defer cancel()
ctx = metadata.AppendToOutgoingContext(ctx,
	"authorization", "Bearer "+token,
	"x-request-id", reqID,
)
resp, err := client.GetOrder(ctx, &orderv1.GetOrderRequest{OrderId: "ord-1001"})

// 服务端读取 Incoming Metadata（跨跳转发下游时需显式转为 Outgoing）
if md, ok := metadata.FromIncomingContext(ctx); ok {
	if vals := md.Get("x-request-id"); len(vals) > 0 {
		reqID = vals[0]
	}
}
```

## `UnaryServerInterceptor` 链：Recovery + 耗时日志 + JWT 鉴权

使用 `grpc.ChainUnaryInterceptor` 按顺序编排横切能力。推荐顺序为 **Recovery 最外层 -> 耗时与状态码日志 -> 鉴权 -> 限流/业务校验**，确保即便鉴权或业务发生 `panic`，也能被安全兜底并记录完整观测日志：

```go
func RecoveryInterceptor(logger *slog.Logger) grpc.UnaryServerInterceptor {
	return func(ctx context.Context, req any, info *grpc.UnaryServerInfo, handler grpc.UnaryHandler) (resp any, err error) {
		defer func() {
			if r := recover(); r != nil {
				logger.ErrorContext(ctx, "grpc panic recovered",
					"method", info.FullMethod,
					"panic", r,
					"stack", string(debug.Stack()),
				)
				err = status.Error(codes.Internal, "internal server error")
			}
		}()
		return handler(ctx, req)
	}
}

func AccessLogInterceptor(logger *slog.Logger) grpc.UnaryServerInterceptor {
	return func(ctx context.Context, req any, info *grpc.UnaryServerInfo, handler grpc.UnaryHandler) (any, error) {
		start := time.Now()
		resp, err := handler(ctx, req)
		code := status.Code(err)
		logger.InfoContext(ctx, "grpc request",
			"method", info.FullMethod,
			"code", code.String(),
			"latency_ms", time.Since(start).Milliseconds(),
		)
		return resp, err
	}
}

func JWTAuthInterceptor(verifier TokenVerifier, publicMethods map[string]bool) grpc.UnaryServerInterceptor {
	return func(ctx context.Context, req any, info *grpc.UnaryServerInfo, handler grpc.UnaryHandler) (any, error) {
		if publicMethods[info.FullMethod] {
			return handler(ctx, req) // 放行健康检查与登录接口
		}
		md, ok := metadata.FromIncomingContext(ctx)
		if !ok {
			return nil, status.Error(codes.Unauthenticated, "missing metadata")
		}
		authVals := md.Get("authorization")
		if len(authVals) == 0 || !strings.HasPrefix(authVals[0], "Bearer ") {
			return nil, status.Error(codes.Unauthenticated, "invalid authorization header")
		}
		claims, err := verifier.Verify(strings.TrimPrefix(authVals[0], "Bearer "))
		if err != nil {
			return nil, status.Error(codes.Unauthenticated, "token verification failed")
		}
		return handler(WithUserClaims(ctx, claims), req)
	}
}
```

## 健康检查（Health Check）与 `keepalive` 保活参数

生产服务应注册标准 `grpc.health.v1` 协议，供 Kubernetes 1.24+ 原生 `grpc` 探针与四层负载均衡器探测，并在停机阶段先将状态置为 `NOT_SERVING` 再调用 `GracefulStop()`：

```go
healthSrv := health.NewServer()
grpc_health_v1.RegisterHealthServer(grpcSrv, healthSrv)
healthSrv.SetServingStatus("", grpc_health_v1.HealthCheckResponse_SERVING)

// 收到 SIGTERM 后先摘流，等待负载均衡器刷新后再优雅排空在途 RPC
healthSrv.SetServingStatus("", grpc_health_v1.HealthCheckResponse_NOT_SERVING)
time.Sleep(3 * time.Second)
grpcSrv.GracefulStop()
```

由于 gRPC 复用了长连接 HTTP/2，NAT 网关或云厂商 SLB 会静默清理空闲连接，且如果后端扩容了新 Pod，老连接不会自动重新均衡。必须成对配置客户端与服务端 `keepalive` 参数：

| 参数 | 配置侧 | 推荐值 | 作用与踩坑说明 |
| --- | --- | --- | --- |
| `MaxConnectionIdle` | Server | `5m` | 回收长时间无请求的客户端空闲连接 |
| `MaxConnectionAge` | Server | `30m` | 强制长连接周期性重建并触发 DNS/服务发现重均衡（配合 `MaxConnectionAgeGrace: 10s`） |
| `Time` / `Timeout` | Server | `2m` / `20s` | 服务端主动探测死连接，避免半开 TCP 长期滞留 |
| `MinTime`（EnforcementPolicy） | Server | `30s` | 允许客户端发送 Ping 的最小间隔；**必须小于等于客户端 `Time`**，否则服务端会回复 `GOAWAY (ENHANCE_YOUR_CALM)` 踢断连接 |
| `Time` / `Timeout` | Client | `45s` / `10s` | 客户端周期保活；若 `PermitWithoutStream: true` 需同步在服务端放开 |
