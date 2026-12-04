<!-- 中文整理版 · 参考 Docker 官方文档 · Dosbat 改写，保留来源与许可 -->
## 设置资源上限

容器默认可以使用宿主机允许的资源。为应用设定与负载相符的上限，可以减少单个服务影响其他应用的概率。

~~~bash
docker run -d --name web-limited --memory 256m --cpus 0.5 nginx:alpine
docker stats --no-stream web-limited
~~~

`--memory` 限制内存，`--cpus` 限制可用 CPU 时间。交换空间参数的效果取决于主机与 cgroups 配置。超出内存限制时应用可能被终止，CPU 配额达到后则可能出现节流和响应变慢。

## 判断是否需要调整

结合流量、延迟和内存高水位观察真实负载。若进程突然退出，检查容器状态中的 `OOMKilled`，并对照宿主机日志，避免把资源耗尽误判为应用异常。

~~~bash
docker inspect web-limited --format '{{json .State}}'
~~~
