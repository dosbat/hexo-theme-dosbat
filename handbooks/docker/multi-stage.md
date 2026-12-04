<!-- 中文整理版 · 参考 Docker 官方文档 · Dosbat 改写，保留来源与许可 -->
## 分离构建环境与运行环境

在前一阶段编译应用，最后一阶段只复制运行所需产物。以下示例适用于已有 `go.mod`、`go.sum` 和主包的 Go 项目。

~~~dockerfile
FROM golang:1.25 AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 go build -o /out/app .

FROM alpine:3.23
COPY --from=build /out/app /usr/local/bin/app
USER 65534:65534
ENTRYPOINT ["/usr/local/bin/app"]
~~~

~~~bash
docker build -t app-demo:local .
docker build --target build -t app-demo:build .
~~~

## 验证运行阶段

确认应用确实不依赖被省略的动态库，并检查证书、时区、文件权限等运行环境。发布前实际启动最终镜像并验证应用行为。可使用命名阶段与 `--target` 定位构建失败发生的位置。
