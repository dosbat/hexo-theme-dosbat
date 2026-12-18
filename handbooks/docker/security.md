<!-- 中文整理版 · 参考 Docker 官方文档 · Dosbat 改写，保留来源与许可 -->
## 纵深防御思维：容器不是绝对安全沙箱

由于容器与宿主机共享同一个 Linux 内核，默认配置下的 Docker 容器仅提供“基础隔离”，远非不可突破的强安全边界。一旦容器内 Web 应用出现远程代码执行（RCE）漏洞，如果该容器又以 `root` 身份运行、保留过多 Linux Capabilities、甚至挂载了 Docker Socket 或宿主机目录，攻击者往往能在几秒内完成<strong>容器逃逸（Container Escape）</strong>并接管整台物理机。

生产级容器安全必须构建从镜像供应链到宿主内核的**五层纵深防御体系**：

![Docker 生产纵深安全五层隔离防线](/manual-assets/diagrams/docker-security-stack.svg)

*图：覆盖镜像供应链最小化、非特权用户与只读根文件系统、Linux Capabilities 裁剪、Seccomp/AppArmor 系统调用拦截以及宿主机 Daemon/Socket 隔离的五层纵深安全防线。*

## 头号致命红线：严禁滥用 `/var/run/docker.sock` 与 `--privileged`

在无数真实入侵复盘中，以下两种“为了方便”的配置是导致整台宿主机沦陷的头号元凶：

1. **把 `/var/run/docker.sock` 挂载进业务或面向公网的容器**：拥有 Docker Socket 写权限在安全上**100% 等价于宿主机无密码 root**。攻击者只需在容器内执行一条命令，即可把宿主机根目录 `/` 挂载进新特权容器并直接写入宿主机 `/root/.ssh/authorized_keys` 或 `/etc/cron.d/`：
   ```bash
   # 演示风险原理（切勿在非授权环境执行）：任意能访问 docker.sock 的进程瞬间拿到宿主机 root
   docker run --rm -v /:/host alpine chroot /host sh
   ```
   **安全替代方案**：如果 Traefik、Portainer、监控采集器等组件确实只需要只读获取容器元数据，绝不直接挂原始 Socket，而是前置一层轻量级策略代理（如 <strong>`tecnativa/docker-socket-proxy`</strong>），仅放行 `CONTAINERS=1`、`EVENTS=1` 等只读 GET 接口，彻底封死 `POST=0`、`EXEC=0`、`BUILD=0`。
2. **使用 `--privileged` 参数**：该开关会直接赋予容器全部 Linux Capabilities、关闭 Seccomp/AppArmor 限制并暴露宿主机 `/dev` 下的全部块设备与硬件节点，几乎等于撤销容器隔离。极少数需要特定内核能力的场景（如 VPN 网卡 `NET_ADMIN`），应通过精细 `--cap-add` 与 `--device` 最小化授权。

## 运行时最小权限加固四件套

生产上线的每一个无状态业务容器，都应默认套用以下“四件套”运行时加固参数：

```bash
docker run -d \
  --name orders-api \
  --user 10001:10001 \
  --read-only \
  --tmpfs /tmp:rw,noexec,nosuid,size=64m \
  --cap-drop=ALL \
  --security-opt=no-new-privileges:true \
  --pids-limit=256 \
  --memory=1g \
  --cpus=1.0 \
  --publish 127.0.0.1:8080:8080 \
  registry.example.com/shop/orders-api:2.4.1
```

逐项安全机制拆解：

- <strong>非 Root 用户（`--user 10001:10001` 与 Dockerfile `USER`）</strong>：即便遭遇宿主机挂载权限配置失误或内核提权尝试，非零 UID 大幅抬高利用门槛；高数值 UID（如 `10001`）也能避免与宿主机现有普通账号 UID 意外碰撞。
- <strong>只读根文件系统（`--read-only` + 受限 `--tmpfs`）</strong>：彻底禁止容器进程修改 `/usr`、`/etc`、`/app` 下的二进制和配置文件。即便应用被攻破，攻击者也无法在容器内落盘木马或篡改静态网页；配合 `noexec,nosuid` 的 `/tmp`，进一步阻断写入后执行二进制的攻击链。
- <strong>清空全部内核能力（`--cap-drop=ALL`）</strong>：Linux 将 root 特权拆分为 40 余项细粒度 Capability，Docker 默认仍保留了 14 项（包括 `CHOWN`、`SETUID`、`NET_RAW` 等）。直接全部剥离后，仅在业务确实必需时单独加回某一项（例如必须监听 80 端口时仅加 `--cap-add=NET_BIND_SERVICE`，更推荐直接监听 8080 高端口做到零 Capability 运行）。
- <strong>禁止提权位（`--security-opt=no-new-privileges:true`）</strong>：从内核层面锁死 `PR_SET_NO_NEW_PRIVS` 标志，阻止容器内任何进程通过 `setuid`/`setgid` 可执行文件或文件 Capabilities 获取比父进程更高的权限。建议同时写入 `/etc/docker/daemon.json` 的 `"no-new-privileges": true` 设为全局默认。

## 内核系统调用防线：Seccomp、AppArmor 与用户命名空间隔离

1. **Seccomp 默认配置文件**：Docker 默认自动启用内置 Seccomp-BPF 策略，在 300 多个 Linux 系统调用中拦截约 44 个高危调用（如 `reboot`、`mount`、`ptrace`、`kexec_load`、`bpf`、`keyctl`），显著收窄 Linux 内核 CVE 的可利用面。<strong>严禁在线上随意添加 `--security-opt seccomp=unconfined`</strong>。
2. **AppArmor / SELinux 强制访问控制**：Ubuntu 默认为所有容器加载 `docker-default` AppArmor 策略，阻止容器写入 `/proc/sysrq-trigger`、`/sys` 等敏感伪文件系统路径。可通过 `aa-status` 核实策略已处于 enforce 状态。
3. <strong>Rootless Docker vs `userns-remap`</strong>：
   - <strong>`userns-remap`</strong>：在 `daemon.json` 中设置 `"userns-remap": "default"`，将容器内的 UID 0（root）透明映射到宿主机的高位非特权 UID（如 `165536`）。即使发生容器逃逸，进程在宿主机上也只是毫无权限的普通用户。缺点是与宿主机 Bind Mount 文件所有权及 `--network=host` 存在一定兼容约束。
   - **Rootless Mode**：连 `dockerd` 守护进程本身也以非 root 身份运行在 User Namespace 中，纵深隔离更彻底，适合多租户共享研发机或高合规节点。

## 远程守护进程通信加固：mTLS 双向认证 vs SSH

如前文[客户端、引擎与运行时](../architecture/)所述，跨主机运维应**首选 `docker context` 走 SSH 隧道**，完全免去维护独立端口与证书轮换的负担。若自动化平台必须通过 HTTPS TCP `2376` 直连 Docker Engine API，<strong>必须强制开启 TLS 双向认证（mTLS，即同时校验证书链与客户端私钥身份）</strong>：

```json
{
  "tls": true,
  "tlsverify": true,
  "tlscacert": "/etc/docker/certs/ca.pem",
  "tlscert": "/etc/docker/certs/server-cert.pem",
  "tlskey": "/etc/docker/certs/server-key.pem",
  "hosts": ["unix:///var/run/docker.sock", "tcp://10.0.10.20:2376"]
}
```

注意上述 `hosts` 明确绑定在内网网卡 IP（`10.0.10.20`）而非 `0.0.0.0`，且开启 `"tlsverify": true` 确保未持有受信任客户端证书的任何连接在 TLS 握手阶段即被直接拒绝。

## 供应链漏洞扫描与 CIS 合规审计自动化

安全加固不能只靠一次性人工检查，必须通过 **Trivy**（镜像漏洞/配置/密钥扫描）与 **CIS Docker Benchmark** 持续自动化巡检：

```bash
# 1. 使用 Trivy 扫描待上线镜像：发现 HIGH/CRITICAL 级可修复漏洞或硬编码密钥直接返回非 0 退出码阻断 CI
docker run --rm \
  -v /var/run/docker.sock:/var/run/docker.sock \
  -v trivy-cache:/root/.cache/ \
  aquasec/trivy:latest image \
  --severity HIGH,CRITICAL \
  --ignore-unfixed \
  --scanners vuln,secret,misconfig \
  --exit-code 1 \
  registry.example.com/shop/orders-api:2.4.1

# 2. 对宿主机执行 CIS Docker Benchmark 自动化合规审计（评估宿主配置、守护进程、镜像与运行态）
docker run --rm --net host --pid host --userns host --cap-add audit_control \
  -e DOCKER_CONTENT_TRUST=$DOCKER_CONTENT_TRUST \
  -v /etc:/etc:ro \
  -v /usr/bin/containerd:/usr/bin/containerd:ro \
  -v /usr/bin/runc:/usr/bin/runc:ro \
  -v /usr/lib/systemd:/usr/lib/systemd:ro \
  -v /var/lib:/var/lib:ro \
  -v /var/run/docker.sock:/var/run/docker.sock:ro \
  docker/docker-bench-security
```

## 生产上线安全自检清单

| 核查层级 | 强制检查项 | 达标标准 |
| --- | --- | --- |
| **镜像与供应链** | 基础镜像瘦身与摘要锁定 | 多阶段构建 + Distroless/Slim；锁定 `@sha256:...`；Trivy 无可修复高危 CVE |
| **凭据与密钥** | 杜绝镜像与环境变量明文泄露 | 构建期用 `--mount=type=secret`；运行期用 Compose `secrets` 挂载 `/run/secrets/` |
| **容器运行态** | 最小权限四件套 | 非 root `USER` + `--read-only` + `--cap-drop=ALL` + `no-new-privileges:true` |
| **网络与端口** | 收敛暴露面与内网隔离 | 内部端口绑定 `127.0.0.1`；数据库在 `--internal` 网桥；配置 `DOCKER-USER` 防护 |
| **宿主机与引擎** | 守护进程与资源抗 DoS | 严禁暴露 `2375`；不向业务容器挂载 `docker.sock`；配齐内存/CPU/PIDs 限额与日志轮转 |
