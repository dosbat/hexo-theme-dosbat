<!-- 中文整理版 · 参考 Docker 官方文档 · Dosbat 改写，保留来源与许可 -->
## 启动服务并确认端口

~~~bash
docker run -d --name web-demo -p 127.0.0.1:8080:80 nginx:alpine
docker ps --filter name=web-demo
curl -I http://127.0.0.1:8080
~~~

`-d` 在后台运行，`--name` 指定便于排查的容器名。端口参数依次指定宿主机地址、宿主机端口和容器端口。这里绑定回环地址，适合本机验证。

## 查看状态与日志

~~~bash
docker ps -a --filter name=web-demo
docker inspect web-demo --format '{{json .State}}'
docker logs --tail 50 web-demo
~~~

容器启动后立即退出时，先查看退出码和日志，再检查入口命令、挂载路径和环境变量。只需执行一次的命令可以用 `--rm` 自动清除退出后的容器。长期服务应先判断退出原因，再配置重启策略。

## 停止与移除示例

~~~bash
docker stop web-demo
docker rm web-demo
~~~

以上仅用于清理本章示例。移除容器前确认业务数据已持久化。
