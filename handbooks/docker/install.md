<!-- 中文整理版 · 参考 Docker 官方文档 · Dosbat 改写，保留来源与许可 -->
## 安装前确认系统

本章以 Ubuntu 上的 Docker Engine 为例。先确认发行版代号、架构和当前主机已有的 Docker、containerd 软件包。旧版本迁移前备份应用数据，并预约维护窗口。其他系统请查阅[安装总览](https://docs.docker.com/engine/install/)。

~~~bash
cat /etc/os-release
dpkg --print-architecture
apt list --installed docker.io docker-ce containerd containerd.io
~~~

## 添加官方 APT 源

先确认在受支持的 Ubuntu 版本上，再配置 Docker 的签名密钥与软件源。已有旧软件源时，应先核对是否重复。

~~~bash
sudo apt update
sudo apt install ca-certificates curl
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc

. /etc/os-release
printf 'Types: deb\nURIs: https://download.docker.com/linux/ubuntu\nSuites: %s\nComponents: stable\nArchitectures: %s\nSigned-By: /etc/apt/keyrings/docker.asc\n'   "${UBUNTU_CODENAME:-$VERSION_CODENAME}" "$(dpkg --print-architecture)" |
  sudo tee /etc/apt/sources.list.d/docker.sources

sudo apt update
sudo apt install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
~~~

## 验证安装

~~~bash
sudo systemctl status docker --no-pager
sudo docker run --rm hello-world
docker compose version
~~~

生产环境升级前可用 `apt list --all-versions docker-ce` 查看版本，并在测试环境确认兼容性。加入 `docker` 用户组可获得接近宿主机管理员的权限，有最小权限需求时可评估[无根模式](https://docs.docker.com/engine/security/rootless/)。
