<!-- 中文整理版 · 参考 Docker 官方文档 · Dosbat 改写，保留来源与许可 -->
## 运行时与镜像存储

Docker Engine 使用 containerd 管理容器运行相关能力。启用 containerd 镜像存储后，镜像管理会利用其内容存储与快照机制，便于支持多平台镜像、镜像索引与构建证明等场景。

~~~bash
docker info --format '{{json .DriverStatus}}'
docker image ls
docker system df
~~~

## 切换前检查

默认存储方式取决于 Engine 版本和安装历史，先读取当前主机信息。切换存储后，旧后端中的镜像和容器可能不会出现在新后端的列表中，因此应先备份数据、记录镜像并评估磁盘空间。变更和回滚步骤以本章官方来源为准。
