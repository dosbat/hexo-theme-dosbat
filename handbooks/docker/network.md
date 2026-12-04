<!-- 中文整理版 · 参考 Docker 官方文档 · Dosbat 改写，保留来源与许可 -->
## 选择网络模式

默认桥接网络适合简单验证。自定义桥接网络适合单机多容器应用，容器可通过名称互访。Host 网络直接使用宿主机的网络命名空间，具体支持情况随平台而异。Overlay 常用于跨宿主机集群场景。

~~~bash
docker network create app-demo
docker run -d --name app-web --network app-demo nginx:alpine
docker network inspect app-demo
~~~

## 容器互访与对外发布

同一自定义网络内的容器应使用服务名与容器监听端口访问。宿主机或外部客户端通过发布的宿主机端口访问。只有镜像声明 `EXPOSE` 不会自动发布端口。

## 排查连接失败

1. 用 `docker network inspect` 核对双方是否处于同一网络。
2. 核对服务监听的地址以及容器内部端口。
3. 用 `docker port` 检查宿主机映射，核对防火墙和上游安全组。
4. 使用网段和路由信息识别地址重叠。
