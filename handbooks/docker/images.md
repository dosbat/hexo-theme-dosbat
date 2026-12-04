<!-- 中文整理版 · 参考 Docker 官方文档 · Dosbat 改写，保留来源与许可 -->
## 常用镜像命令

| 任务 | 命令 |
| --- | --- |
| 拉取镜像 | `docker image pull nginx:alpine` |
| 查看本地镜像 | `docker image ls` |
| 查看镜像元数据 | `docker image inspect nginx:alpine` |
| 查看镜像构建层 | `docker image history nginx:alpine` |
| 添加本地标签 | `docker image tag nginx:alpine web-demo:local` |
| 查看磁盘用量 | `docker system df` |

镜像标签用于标记版本或用途。同一个镜像可以有多个标签，重新打标签通常不复制底层镜像数据。镜像推送到仓库前，应核对目标仓库、命名空间和登录账号。

## 清理前检查引用

查看 `docker ps -a` 中是否还有容器引用目标镜像。优先移除明确不需要的标签或镜像，执行批量清理前确认重新构建或拉取的成本。
