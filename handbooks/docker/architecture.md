<!-- 中文整理版 · 参考 Docker 官方文档 · Dosbat 改写，保留来源与许可 -->
## 请求如何到达容器

`docker` 客户端负责解析命令和显示结果。守护进程处理 API 请求并管理 Docker 对象，容器运行时负责启动和管理进程。Linux 容器使用命名空间隔离资源视图，并通过 cgroups 跟踪或限制资源用量。

~~~bash
docker context ls
docker version
docker info
~~~

`docker version` 能区分客户端与服务端信息。若只显示客户端，先检查当前 context、守护进程是否运行以及当前用户是否能访问套接字。

## 守护进程配置

Linux 常见配置文件为 `/etc/docker/daemon.json`。服务启动参数和配置文件若重复设置同一个选项，可能导致启动失败。改动前保存配置并记录回滚方式，测试后再应用到生产环境。

~~~bash
sudo dockerd --validate --config-file=/etc/docker/daemon.json
sudo systemctl status docker --no-pager
sudo journalctl -u docker -n 100 --no-pager
~~~
