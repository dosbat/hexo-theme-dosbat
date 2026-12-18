<!-- 中文整理版 · 参考 Docker 官方文档 · Dosbat 改写，保留来源与许可 -->
## Docker 网络模型与自定义 Bridge 数据流

Docker 通过 CNM（Container Network Model）抽象容器网络：每个容器拥有独立的 Linux Network Namespace（沙箱），通过一对虚拟以太网卡（`veth pair`）一端插在容器内的 `eth0`，另一端挂接在宿主机的 Linux 网桥上，再经由内核路由表与 `iptables`/Netfilter 实现东西向互通与南北向 NAT 转发。

![Docker 自定义 Bridge 网络与 DNAT/DNS 数据流](/manual-assets/diagrams/docker-network-flow.svg)

*图：外部流量经宿主机 `PREROUTING` DNAT 规则精准转发至目标容器，同网段容器间通过内置 DNS `127.0.0.11` 按服务名自动解析并经由二层网桥直连。*

### 默认 Bridge（`docker0`）与自定义 Bridge 的本质差异

生产环境**绝对不要把业务容器直接扔进默认 `bridge`（`docker0`）网络**。默认网桥是早期历史遗留模式，在隔离性与运维体验上存在显著缺陷：

- **自动 DNS 服务发现**：自定义 Bridge 为每个容器在 `/etc/resolv.conf` 中注入内置 DNS 服务器 `127.0.0.11`，容器可直接通过容器名或 `--network-alias`（如 `postgres:5432`）互相访问；默认 `bridge` 不支持 DNS 解析，只能硬编码易变的容器 IP 或使用已废弃的 `--link`。
- **细粒度隔离边界**：默认 `bridge` 上所有未指定网络的容器全部挤在同一个二层广播域里；而按业务栈创建自定义网络（如 `edge-net`、`db-internal-net`），再将 API 网关同时接入两个网络，数据库只接入 `--internal` 后端网络，即可从拓扑层面阻断公网入口直连数据库。
- **动态热插拔网卡**：自定义 Bridge 支持在容器不重启的情况下执行 `docker network connect` / `disconnect` 动态增减网络接口。

```bash
# 创建仅供后端数据库使用的纯内网 Bridge（--internal 彻底阻断其访问外部互联网）
docker network create \
  --driver bridge \
  --internal \
  --subnet 172.26.20.0/24 \
  db-internal-net

# 创建前端接入网并显式启用自定义名称与网关
docker network create \
  --driver bridge \
  --subnet 172.26.10.0/24 \
  --gateway 172.26.10.1 \
  edge-net
```

## 五大内置网络驱动选型对比

Docker Engine 内置多种网络驱动，适用拓扑与性能特征差异明显：

| 网络驱动 | 底层实现机制 | 延迟与吞吐 | 典型生产适用场景与限制 |
| --- | --- | --- | --- |
| **`bridge`** | `veth pair` + Linux Bridge + NAT | 极低损耗（微秒级） | **单机容器默认首选**；多容器隔离通信与端口映射 |
| **`host`** | 直接复用宿主机 Network Namespace | 零虚拟化开销 | 极高吞吐网络代理、Prometheus Node Exporter；缺点是端口与宿主机完全共享，无网络隔离 |
| **`overlay`** | VXLAN 隧道封装（跨主机二层互通） | 有封包/解包开销，需注意 MTU | Docker Swarm 多主机跨节点通信；单机场景无需使用 |
| **`macvlan`** | 为容器分配独立 MAC，直通宿主机物理网卡 | 接近物理网卡线速 | 传统网管/审计设备要求容器拥有局域网独立 IP；宿主机默认无法直接 ping 同网卡的 macvlan 容器（需加 macvlan 子接口绕过） |
| **`none`** | 仅有 `lo` 回环接口，无任何外部网卡 | 无网络 I/O | 离线加解密、纯计算批处理或高度敏感的沙箱作业 |

## 内置 DNS、上游解析与 `userland-proxy` 机制细节

理解两项容易被忽视的引擎网络机制，能帮你快速定位大量线上诡异问题：

1. **内置 DNS（`127.0.0.11`）与宿主机 `systemd-resolved` 穿透**：
   当容器发起域名查询时，请求先发往自定义网络注入的 `127.0.0.11`。如果查询的是同网段容器名或 `--network-alias`，`dockerd` 直接返回内网 IP；若是非容器域名，则向上游 DNS 转发。在 Ubuntu 上宿主机 `/etc/resolv.conf` 默认指向本地回环 `127.0.0.53`（`systemd-resolved`），容器内无法直接访问宿主机 `127.0.0.53`，因此 `dockerd` 会自动读取 `/run/systemd/resolve/resolv.conf` 中的真实上游 DNS。如果企业内网有私有域名解析服务器，建议在 `/etc/docker/daemon.json` 中显式指定 `"dns": ["10.0.0.2", "10.0.0.3"]`，彻底消除宿主机 DHCP 变动引发的解析失败。
2. **关闭 `userland-proxy` 降低转发开销**：
   默认情况下，每映射一个端口 `-p 8080:80`，Docker 除写入 `iptables` DNAT 规则外，还会额外拉起一个用户态进程 `docker-proxy`。对于宿主机外发流量实际走内核 `iptables`，但若一次性映射大段端口（如 `-p 30000-31000:30000-31000`），上千个 `docker-proxy` 进程会瞬间吞噬数百 MB 内存。现代 Linux 内核已完善支持 Hairpin NAT，在 `daemon.json` 中设置 **`"userland-proxy": false`** 可彻底摆脱用户态代理开销，并让容器内看到真实的客户端源 IP（不再被 `docker-proxy` 改成网桥网关 IP）。

## 宿主机安全与经典陷阱：`--icc=false` 与 UFW 绕过

### 1. 关闭同网桥容器间默认互通（`icc=false`）

默认情况下，同一 Bridge 下的任意两个容器可以直接互通所有端口。在 `daemon.json` 中设置 `"icc": false`（或建网时加 `-o com.docker.network.bridge.enable_icc=false`），内核会在 `DOCKER-ISOLATION` 链拦截同网桥未授权流量，仅允许显式编排的通信路径，防止单个容器沦陷后横向扫描同宿主其他服务。

### 2. `iptables` 绕过 UFW / firewalld 的根治方案

Docker 会在 `iptables` 的 `PREROUTING` 与 `FORWARD` 链插入跳转至 `DOCKER` 链的规则，导致 `-p 8080:8080` 直接穿透 UFW 的 `INPUT` 拦截。除了始终对内部服务使用 `-p 127.0.0.1:8080:8080` 外，若某端口确实需要跨机房内网访问但严禁公网访问，**唯一正确且持久的做法是在 `DOCKER-USER` 链配置白名单**（Docker 启动和重载时承诺保留该链规则）：

```bash
# 假设 eth0 为公网网卡，仅允许办公网/内网段 10.20.0.0/16 访问暴露的容器端口，其余来自 eth0 的新建转发一律丢弃
sudo iptables -I DOCKER-USER -i eth0 ! -s 10.20.0.0/16 -m conntrack --ctstate NEW -j DROP

# 允许已建立连接回包正常通行（确保容器主动访问外网拉包不受影响）
sudo iptables -I DOCKER-USER -i eth0 -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT

# 查看当前生效顺序（规则自上而下匹配，ACCEPT 必须在 DROP 之前）
sudo iptables -L DOCKER-USER -n -v --line-numbers
```

生产环境应将上述规则固化至 `iptables-persistent`（`netfilter-persistent save`）或 systemd 随开机加载，切忌把 `"iptables": false` 写入 `daemon.json` 试图“修复”防火墙——那会直接破坏所有容器的出网 NAT 与端口映射。

## 生产高频故障排查：子网冲突与连通性诊断 SOP

### 故障一：企业 VPN / 内网段与 Docker 默认网段冲突

Docker 默认按顺序从 `172.17.0.0/16` 至 `172.31.0.0/16` 分配网桥子网，这与大量企业内网、AWS VPC、阿里云专有网络或公司 SSL VPN 网段高度重合。典型症状是：**宿主机突然无法访问某台公司内网数据库，或者某段内网用户完全连不上本机服务**。

排查与根治步骤：

```bash
# 1. 在宿主机检查路由表，观察是否存在 br-xxxx 或 docker0 劫持了目标内网路由
ip route get 172.18.5.10
ip route show

# 2. 列出所有 Docker 网络及其分配的精确子网，定位冲突网络
docker network inspect $(docker network ls -q) \
  --format '{{.Name}}: {{range .IPAM.Config}}{{.Subnet}} {{end}}'

# 3. 在 /etc/docker/daemon.json 中永久限定不冲突的私有地址池（例如 10.200.0.0/16 按 /24 切分）
# "default-address-pools": [{"base": "10.200.0.0/16", "size": 24}]
# 修改后重启 docker 并重建冲突的自定义网络
```

### 故障二：容器间域名解析失败、连接超时或 MTU 黑洞

当容器内请求外部 API 偶发挂起（小包通、大 TLS 握手包卡死），通常是宿主机隧道（VPN/WireGuard/VXLAN）MTU 小于 1500（如 1420），而容器网桥默认仍为 1500 导致的分片丢包。此时可使用诊断瑞士军刀 **`nicolaka/netshoot`** 挂载至目标容器网络命名空间直接抓包定位：

```bash
# 1. 进入目标容器的网络命名空间启动全套网络诊断工具（无需修改业务镜像）
docker run --rm -it --network container:orders-api nicolaka/netshoot

# 以下命令在 netshoot 容器内执行：
# 2. 验证内置 DNS 127.0.0.11 是否能正常解析同网段服务名
cat /etc/resolv.conf
dig +short postgres

# 3. 检查网卡 MTU、IP 与默认路由
ip addr show eth0
ip route

# 4. 测试目标端口 TCP 连通性与探测路径最大 MTU（禁止分片）
nc -zv -w 3 postgres 5432
ping -c 3 -M do -s 1472 1.1.1.1

# 5. 实时抓取容器 eth0 网卡数据包排查握手异常或 Reset
tcpdump -i eth0 -nn 'tcp port 5432'
```

如果定位到确实是宿主机链路 MTU 偏小，可在 `/etc/docker/daemon.json` 中设置 `"mtu": 1420`（或在建网时指定 `-o com.docker.network.driver.mtu=1420`）即可彻底消除大包超时顽疾。
