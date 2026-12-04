<!-- 中文整理版 · 参考 Docker 官方文档 · Dosbat 改写，保留来源与许可 -->
## 声明服务

把服务、网络和卷写进 `compose.yaml`。以下例子启动一个本机 Web 服务及一个仅在项目网络内可达的 Redis。

~~~yaml
services:
  web:
    image: nginx:alpine
    ports:
      - "127.0.0.1:8080:80"
  cache:
    image: redis:alpine
    volumes:
      - redis-data:/data
volumes:
  redis-data:
~~~

~~~bash
docker compose config
docker compose up -d
docker compose ps
docker compose logs --tail 30
~~~

## 服务发现与生命周期

项目默认网络中的容器可通过服务名互访，例如以 `cache:6379` 访问 Redis。启动顺序与服务就绪是两回事，应用仍应重试依赖连接，必要时配合健康检查。

~~~bash
docker compose down
~~~

普通 `down` 保留本例中的命名卷。若明确希望清除示例数据，再考虑 `down --volumes`。使用该参数前，应核对当前项目和卷。
