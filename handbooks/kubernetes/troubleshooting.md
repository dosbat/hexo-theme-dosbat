## 排障核心思维：先分阶段，再查证据，严禁盲目重启

面对线上 Kubernetes 故障，最忌讳的是看到 Pod 报红就立刻执行 `kubectl delete pod`——这不仅会瞬间销毁宝贵的现场日志与崩溃状态，而且对于配置错误、资源不足或镜像故障而言，重建后的新 Pod 只会原样重演相同的崩溃。

高效的排障遵循一条与 Pod 生命周期严格对齐的**四层诊断链路**：
1. **调度层（Pending）** → 查 `kubectl describe pod` 中的调度器 `Events` 与节点资源/污点/PVC 状态。
2. **拉取与创建层（ImagePullBackOff / CreateContainerConfigError）** → 查镜像名、私有仓库 Secret、ConfigMap/Secret 引用及宿主机 CRI 日志。
3. **运行与探针层（CrashLoopBackOff / OOMKilled / Unready）** → 查退出码（Exit Code）、前一次容器日志（`--previous`）与探针行为。
4. **网络与服务层（502 / Connection Refused / DNS Timeout）** → 查 EndpointSlice、目标端口映射、NetworkPolicy 与 CoreDNS。

![Kubernetes Pod 生命周期、三类探针与优雅停机](/manual-assets/diagrams/k8s-pod-lifecycle-probes.svg)

结合上图中的生命周期状态迁移节点，可以快速判断异常究竟卡在「调度 → 初始化/启动探针 → 就绪接流 → 存活监测 → 优雅停机」哪一个具体环节。

## 生产八大高频故障结构化排查决策树

| 异常状态 / 症状 | 根本原因高概率排序 | 首选诊断命令 | 根治手段 |
| --- | --- | --- | --- |
| **`Pending`** | 1. 节点 CPU/内存可分配余量不足<br>2. 节点污点未容忍或亲和性不匹配<br>3. 关联 PVC 未 `Bound` 或跨可用区冲突 | `kubectl describe pod <p>`（直奔末尾 `Events` 看 `FailedScheduling` 原因） | 扩容节点、下调不合理的 `requests`、修复 `StorageClass` 延迟绑定或修正 `nodeSelector`/`tolerations` |
| **`ImagePullBackOff`** / `ErrImagePull` | 1. 镜像名或 Tag 拼写错误<br>2. 缺失或过期的 `imagePullSecrets`<br>3. 节点无法连通镜像仓库或触发 Docker Hub 限流 | `kubectl describe pod <p>` 查看精确的 HTTP 401/403/404/timeout 报错 | 核对镜像 Digest、检查同命名空间 `imagePullSecrets`、配置内网镜像代理缓存 |
| **`CrashLoopBackOff`** | 1. 应用启动即报错退出（配置缺失、连不上 DB、权限不足）<br>2. 启动命令 `command`/`args` 错误<br>3. `livenessProbe` 误杀慢启动进程 | `kubectl logs <p> --previous` + 查看 `Last State` 退出码 | 修复应用崩溃 Bug、补齐配置文件、为慢启动应用增加 `startupProbe` |
| **`OOMKilled`（Exit Code `137`）** | 1. 容器内存使用超 `limits.memory`<br>2. JVM/Node 未感知 cgroup 上限（如未设 `-XX:MaxRAMPercentage`）<br>3. 应用存在内存泄漏 | `kubectl describe pod <p>` 确认 `Reason: OOMKilled`；宿主机 `dmesg -T \| grep -i oom` | 调大 `limits.memory`、限制运行时堆上限为容器限额的 70%–75%、抓取 Heap Dump 排查泄漏 |
| **`CreateContainerConfigError`** | 引用的 `ConfigMap` 或 `Secret` 不存在，或其中缺失指定的 `key`（且未设 `optional: true`） | `kubectl describe pod <p>` 查看缺失对象名称 | 创建对应命名空间的 ConfigMap/Secret 或修正 `key` 拼写 |
| **长期卡在 `Terminating`** | 1. 资源或 Namespace 存在未清理的 `finalizers`<br>2. 节点失联（`NotReady`）导致 kubelet 无法回报销毁完成 | `kubectl get <res> -o jsonpath='{.metadata.finalizers}'` | 先排查对应控制器是否宕机；确认底层资源已安全清理后再谨慎 Patch 移除残留 Finalizer |
| **Service `502` / `Connection Refused`** | 1. Service `selector` 与 Pod 标签不匹配导致后端为空<br>2. `targetPort` 与容器实际监听端口不一致<br>3. 容器仅监听 `127.0.0.1` 而非 `0.0.0.0` | `kubectl get endpointslices -l kubernetes.io/service-name=<svc>` | 修正标签与 `targetPort`、修改应用绑定地址为 `0.0.0.0`、检查优雅停机 `preStop` |
| **DNS 解析超时 / 偶发 5 秒卡顿** | 1. CoreDNS Pod 过载或崩溃<br>2. NetworkPolicy 忘了放行 UDP/TCP 53<br>3. `ndots:5` 触发查询放大或 conntrack 竞态 | `kubectl -n kube-system get pods -l k8s-app=kube-dns`；容器内 `dig` 抓包测试 | 扩容 CoreDNS、部署 NodeLocal DNSCache、下调 Pod `ndots:2`、放行 DNS Egress 策略 |

## 快速定位命令组合拳（黄金前 5 分钟）

接到线上告警后的前 5 分钟，使用以下只读排查组合可以迅速缩小 90% 的故障范围：

```bash
# 1. 全局扫描非健康 Pod，并查看最近按时间排序的集群异常警告事件（极其高效！）
kubectl -n production get pods --field-selector=status.phase!=Running,status.phase!=Succeeded
kubectl -n production get events --field-selector type=Warning --sort-by='.lastTimestamp' | tail -n 30

# 2. 精准提取崩溃容器的退出码、终止原因与重启次数
kubectl -n production get pod <pod-name> -o jsonpath='{range .status.containerStatuses[*]}{.name}{"\t"}restarts={.restartCount}{"\t"}state={.state}{"\t"}lastState={.lastState}{"\n"}{end}'

# 3. 查看崩溃前「上一次」容器临终日志（--previous 是排查 CrashLoopBackOff 的核心参数）
kubectl -n production logs <pod-name> -c <container-name> --previous --tail=200

# 4. 排查退出码含义速查：
#    0   = 正常退出
#    1   = 应用自身报错退出
#    126/127 = 入口脚本无执行权限或命令不存在
#    137 = SIGKILL（最常见为 OOMKilled，或优雅停机超时被强杀）
#    139 = SIGSEGV（段错误/底层 C 扩展崩溃）
#    143 = SIGTERM（收到优雅终止信号后退出）
```

## 无 Shell 精简镜像排障神器：`kubectl debug`

现代生产镜像为了缩减攻击面，普遍采用 `distroless`、`scratch` 或极致精简的容器镜像——里面根本没有 `sh`、`bash`、`curl`、`ps`、`ss` 或 `tcpdump`，传统 `kubectl exec -it <pod> -- sh` 会直接报错 `executable file not found`。

Kubernetes 原生提供的 **Ephemeral Containers（临时调试容器）** 通过 `kubectl debug` 完美解决了这一难题：它可以将一个装满网络与系统诊断工具的调试容器（如 `nicolaka/netshoot` 或 `busybox`）**动态注入到正在运行的生产 Pod 中，与其共享同一个网络栈与进程命名空间（`--target`），且不影响原业务容器运行**：

```bash
# 1. 向无 Shell 的 distroless 生产 Pod 动态注入 netshoot 调试容器，并共享目标容器进程与网络命名空间
kubectl -n production debug -it <pod-name> \
  --image=nicolaka/netshoot \
  --target=<app-container-name> \
  -- /bin/bash
# 进入后可直接抓包（tcpdump -i any port 8080）、查监听端口（ss -tlnp）、看进程（ps aux）及访问 /proc/<pid>/root 查看原容器文件！

# 2. 当容器一启动就秒崩（CrashLoopBackOff），来不及 exec 时：
#    复制出一个改写入口命令为 sleep 的克隆调试 Pod（原样保留原 Pod 的所有环境变量、ConfigMap 与挂载卷）
kubectl -n production debug <crashing-pod> -it \
  --copy-to=debug-clone-pod \
  --container=<app-container-name> \
  -- /bin/sh

# 3. 无需 SSH 登录宿主机，直接启动一个挂载了宿主机根文件系统（/host）的节点调试 Pod
kubectl debug node/worker-03 -it --image=ubuntu:24.04
# 进入后执行 chroot /host 即可像本地 SSH 一样检查宿主机磁盘、内核日志与网络状态
```

## 深入工作节点：当 `kube-apiserver` 或 `kubelet` 失联时

当节点状态变为 `NotReady`，或者 `kubectl logs`、`kubectl exec` 全部无响应时，说明故障已经下沉到宿主机层面（磁盘写满 `DiskPressure`、inode 耗尽、`containerd` 假死或 `kubelet` 证书过期）。此时需登录问题节点，使用底层原生工具直接诊断：

```bash
# 1. 检查宿主机磁盘空间、inode 使用率与内核 OOM/硬件报错（磁盘超 85% 会触发 kubelet 驱逐）
df -h && df -i
dmesg -T | grep -Ei "oom|killed|ext4|xfs|conntrack|error" | tail -n 30

# 2. 查看 kubelet 与 containerd 服务状态及近期核心报错日志
sudo systemctl status kubelet containerd --no-pager
sudo journalctl -u kubelet -n 100 --no-pager
sudo journalctl -u containerd -n 100 --no-pager

# 3. 使用 CRI 标准 CLI（crictl）绕过 kube-apiserver 直接查看本节点真实运行的沙箱与容器日志
sudo crictl ps -a | grep -v Running
sudo crictl logs --tail=100 <container-id>
sudo crictl inspect <container-id> | grep -E "exitCode|reason|oomKilled"
```

### 解除卡死 `Terminating` 命名空间的规范操作

当某个废弃命名空间因第三方 Operator（如已卸载的 Istio/Prometheus/Cert-Manager）遗留了孤儿 `APIService` 或 `Finalizer` 而永远卡在 `Terminating` 时，**先查清是什么资源阻止了它，再做定点清理**：

```bash
# 1. 列出命名空间里所有尚未删除干净的残留资源（包含 CRD）
kubectl api-resources --verbs=list --namespaced -o name | xargs -n 1 kubectl get --show-kind --ignore-not-found -n <stuck-ns>

# 2. 若确认阻塞它的特定 CRD 对象已无对应控制器且底层资源已清空，先移除该对象的 finalizer
kubectl -n <stuck-ns> patch <kind>/<name> --type=merge -p '{"metadata":{"finalizers":null}}'
```

切忌在未查明底层云盘、负载均衡器是否已释放的情况下，就强行通过 `finalize` 子资源暴力清空命名空间，否则极易在云平台留下无人管理的「幽灵计费资源」。
