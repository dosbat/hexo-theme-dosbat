<!-- 中文整理版 · 参考 Docker 官方文档 · Dosbat 改写，保留来源与许可 -->
## 选择持久化方式

| 方式 | 适合的场景 |
| --- | --- |
| 数据卷 | 由 Docker 管理的位置，例如应用持久数据 |
| 绑定挂载 | 显式共享宿主机文件，例如只读配置 |
| tmpfs | 临时数据，在支持的平台上不保留到容器停止之后 |

![数据卷位于容器可写层之外](/manual-assets/docker-volumes.webp)

## 创建命名卷

~~~bash
docker volume create demo-data
docker run --rm   --mount type=volume,source=demo-data,target=/data   alpine sh -c 'date > /data/created.txt'
docker run --rm   --mount type=volume,source=demo-data,target=/data,readonly   alpine cat /data/created.txt
~~~

容器退出并删除后，命名卷仍可再次挂载。挂载目标会覆盖容器中同一路径原有的可见文件，排查缺失配置时要检查实际挂载点。

## 备份与恢复

备份前确保数据处于一致状态，数据库优先采用应用支持的备份方案。在独立卷上验证恢复，再替换生产数据。执行卷清理前检查 `docker volume ls` 和 `docker volume inspect`。
