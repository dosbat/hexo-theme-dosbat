<!-- 中文整理版 · 参考 Docker 官方文档 · Dosbat 改写，保留来源与许可 -->
## 从最近日志开始

~~~bash
docker logs --tail 100 --timestamps <容器名>
docker logs --since 15m <容器名>
docker inspect --format '{{.HostConfig.LogConfig.Type}}' <容器名>
~~~

请将 `<容器名>` 换成实际名称。容器日志通常来自应用标准输出和标准错误，应用写到独立文件时，应按应用自己的日志路径处理。

## 日志驱动与轮转

`docker info --format '{{.LoggingDriver}}'` 可查看默认驱动。排查磁盘占用时先核对驱动与轮转配置，避免直接修改 Docker 管理的日志文件。更新守护进程默认日志配置后，已有容器通常不会自动采用新配置，需要按既定流程重建。
