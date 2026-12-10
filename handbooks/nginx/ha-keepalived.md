单台 Nginx 再强悍也终究是单点故障（SPOF）——网卡故障、宿主机内核 Panic、机架掉电或运维误重启，都会瞬间引发全站中断。生产级接入层高可用需按基础设施形态分层演进：**IDC 物理机/私有云用 Keepalived VRRP + LVS DR 构建四七层双活集群；公有云与云原生则彻底拥抱无状态 Nginx + 云 SLB/NLB 自动弹性伸缩 + GitOps 自动化配置发布**。

---

## 一、Keepalived VRRP 主备与双主高可用架构

Keepalived 基于 **VRRP（虚拟路由冗余协议）** 在两台 Nginx 节点间共享一个虚拟漂移 IP（VIP）。Master 节点每秒向 Backup 发送 VRRP 心跳通告；一旦 Master 宕机或本地 Nginx 进程失活，Backup 在 **3 秒内自动接管 VIP 并发送免费 ARP（Gratuitous ARP）刷新交换机 MAC 表**，实现秒级无感切换。

### 生产级 Keepalived 主备配置（含 `vrrp_script` 进程自愈与防抢占抖动）

```ini
# /etc/keepalived/keepalived.conf (Node-A，建议两台均配 state BACKUP + nopreempt 防止频繁来回抢占抖动！)
global_defs {
    router_id NGX_EDGE_01
    vrrp_skip_check_adv_addr
    vrrp_garp_interval 0
    vrrp_gna_interval  0
    enable_script_security
    script_user root
}

# 1. 健康检查脚本：每 2 秒检测 Nginx 存活与端口监听，连续失败 2 次即降低本机权重触发漂移
vrrp_script chk_nginx {
    script   "/etc/keepalived/check_nginx.sh"
    interval 2
    timeout  2
    weight   -30         # 关键：Master 初始 100 降 30 变 70，低于 Backup 的 90，精准和平让贤
    fall     2
    rise     2
}

vrrp_instance VI_NGINX_PROD {
    state BACKUP         # 生产最佳实践：主备两端均设为 BACKUP + nopreempt，靠 priority 决定初始主
    nopreempt            # 防止故障节点恢复瞬间强行抢回 VIP 导致存量长连接二次闪断
    interface eth0
    virtual_router_id 51 # 同一二层广播域内必须全局唯一（1~255），严禁与其他集群撞 ID！
    priority 100         # Node-A 设 100，Node-B 设 90
    advert_int 1

    # 现代机房/虚拟化环境强烈建议开启单播（unicast），避免交换机禁组播 224.0.0.18 引发致命双主脑裂！
    unicast_src_ip 10.0.0.11
    unicast_peer {
        10.0.0.12
    }

    authentication {
        auth_type PASS
        auth_pass N9x#Vrrp!2026
    }

    virtual_ipaddress {
        10.0.0.100/24 dev eth0 label eth0:vip
    }

    track_script {
        chk_nginx
    }
}
```

配套的 Nginx 存活探针脚本（`/etc/keepalived/check_nginx.sh`，`chmod 755`）：

```bash
#!/usr/bin/env bash
# 不仅查进程 PID，更通过本地 127.0.0.1:9113 健康接口验证 Worker 事件循环真正响应
if ! curl -fsS --max-time 1 http://127.0.0.1:9113/stub_status >/dev/null 2>&1; then
    # 尝试拉起一次；若 1 秒后仍不可用，返回非 0 立即触发 Keepalived 降权切 VIP
    systemctl reload-or-restart nginx >/dev/null 2>&1 || true
    sleep 1
    curl -fsS --max-time 1 http://127.0.0.1:9113/stub_status >/dev/null 2>&1 || exit 1
fi
exit 0
```

### Keepalived 双主模式与防脑裂（Split-Brain）铁律

1. **双主模式（Active-Active）**：创建两个 `vrrp_instance`（`VI_1` 与 `VI_2`），分配两个 VIP（`VIP_1`、`VIP_2`）。Node-A 做 `VI_1` 主 / `VI_2` 备，Node-B 做 `VI_2` 主 / `VI_1` 备，前端 DNS 轮询解析到两个 VIP，实现 100% 硬件利用率。
2. **防脑裂四大底线**：
   - **优先用单播 `unicast_peer`** 替代默认组播，彻底规避 VLAN/云 VPC 阻断组播导致的双双抢占 VIP。
   - 宿主机防火墙必须显式放行 VRRP 协议号 **112**（`iptables -I INPUT -p vrrp -j ACCEPT`）。
   - 部署独立第三方监控（如 Prometheus Blackbox + 网关 ICMP/ARP 检测），一旦发现同一 VIP 对应两个不同 MAC 地址或两台机器同时 `ip a` 挂载 VIP，立即告警并自动隔离低优先级节点。

---

## 二、超大规模四七层联动：LVS DR + Nginx 集群

Keepalived + Nginx 主备模式受限于单台 Nginx 的网卡带宽与 TLS 算力（单机 10Gbps 网卡约 10 万~15 万 QPS）。当入口流量突破几十万 QPS 或数十 Gbps 时，传统自建机房采用经典的 **LVS (DR 模式) + Keepalived + N 台无状态 Nginx** 分层架构：

```text
Internet ──▶ [BGP ECMP / 交换机]
                ├──▶ LVS Director Master (Keepalived VIP, 内核态纯包转发, 百万级 PPS)
                └──▶ LVS Director Backup (热备接管 VIP)
                        │ (仅改写目标 MAC，不经过 LVS 回包 — Direct Routing)
         ┌──────────────┼──────────────┐
         ▼              ▼              ▼
    [Nginx-01]     [Nginx-02]     [Nginx-0N]   (lo:0 绑定 VIP + 抑制 ARP 响应，直接回包给客户端)
```

- **LVS DR（Direct Routing）核心优势**：入站流量经 LVS 改写目标 MAC 后分发给后端 Nginx；**出站大响应流量由 Nginx 直接通过路由回给客户端，不经过 LVS**，彻底突破负载均衡器的回程带宽瓶颈。
- **Nginx RealServer 必配 ARP 抑制（防抢答 VIP）**：

```bash
# 在每台 Nginx 节点绑定 VIP 到 lo:0 并关闭对 VIP 的 ARP 广播响应
ip addr add 10.0.0.100/32 dev lo
sysctl -w net.ipv4.conf.all.arp_ignore=1
sysctl -w net.ipv4.conf.all.arp_announce=2
sysctl -w net.ipv4.conf.lo.arp_ignore=1
sysctl -w net.ipv4.conf.lo.arp_announce=2
```

---

## 三、公有云无状态水平扩缩架构

在 AWS / 阿里云 / 腾讯云 / GCP 等公有云环境中，VPC 默认不支持二层免费 ARP 漂移，**不再需要自建 Keepalived 或 LVS**，应直接采用云厂商多可用区（Multi-AZ）托管四层网关：

- **推荐拓扑**：`DNS 全球调度 → 多可用区云 NLB（透传 Proxy Protocol v2 + 全自动百万并发弹性） → 跨 3 个可用区分布的 Nginx Auto Scaling Group（或 K8s DaemonSet/Deployment） → 业务微服务`。
- **Nginx 彻底无状态化**：关闭本地磁盘会话状态、统一 `ssl_session_tickets off`（或集中 KMS 同步 Ticket Key）、日志实时通过 DaemonSet/Vector 外发至对象存储或日志集群。任何单台 Nginx 随时可被缩容销毁或秒级横向扩容。

---

## 四、多节点 Nginx 配置 GitOps 校验与自动化发布

手工 SSH 登录 10 台 Nginx 逐台改配置并 `reload`，必然导致集群配置漂移（Drift）与半夜语法写错打挂全站。生产必须落地 **Git 唯一真理源 + CI 语法门禁 + 灰度金丝雀下发**：

```yaml
# .gitlab-ci.yml / GitHub Actions 配置发布核心门禁流水线示例
stages:
  - lint_and_test
  - canary_deploy
  - prod_rollout

nginx_syntax_gate:
  stage: lint_and_test
  image: nginx:1.26-alpine
  script:
    # 1. 静态规范检查（如检查是否存在危险的 add_header 遗漏 always 或不安全的 TLSv1.1）
    - grep -rnE "TLSv1(\.0|\.1)?\b" conf.d/ && exit 1 || true
    # 2. 在隔离容器内以真实目录结构执行 nginx -t 完整语法与指令合法性校验
    - cp -r nginx.conf snippets/ conf.d/ /etc/nginx/
    - nginx -t
```

1. **发布流程**：MR 合并前强制跑通 `nginx -t` 与 `gixy` 安全静态扫描 → 通过 Ansible / ArgoCD 先下发 **1 台灰度边缘节点** → 自动执行 `nginx -t && systemctl reload nginx` → 观测 5 分钟 5xx 与 P99 指标平稳 → 分批滚动发布剩余全部节点。
2. **VIP 与 Keepalived 日常核验命令**：

```bash
# 查看当前哪台机器持有 VIP 以及 VRRP 状态切换日志
ip -4 addr show dev eth0 | grep secondary
journalctl -u keepalived -n 30 --no-pager
```
