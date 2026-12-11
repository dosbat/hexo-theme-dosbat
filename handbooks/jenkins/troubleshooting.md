线上 Jenkins 突发 Web UI 502 假死、构建队列大面积卡死、Agent 频繁掉线或升级插件后起不来时，盲目强杀重启往往会导致正在执行的流水线状态损坏或覆盖现场。本手册按 **“现象 → 根因定位 → 应急止血 → 根治防复发”** 提供生产值班 SOP。

---

## 一、生产高频故障急救速查矩阵

| 故障现象 | 第一责任层 | 最常见 Top 3 根因 | 一键核查切入点 |
| :--- | :--- | :--- | :--- |
| **Controller OOM / UI 假死** | Controller JVM | ① 堆内存不足或未限制 `-Xmx` 被 Linux OOM Killer 强杀 ② 超大构建日志/海量 `builds/` 历史未清理 ③ 某流水线在 Controller 跑了重脚本 | `dmesg -T \| grep -i oom` + 查 GC 日志 |
| **Agent 频繁 Offline 断连** | 网络 / Agent JVM | ① 防火墙/SLB 空闲超时掐断 50000 长连接 ② Agent 磁盘空间低于阈值被 Jenkins 自动下线 ③ Agent 进程 OOM | 看节点 **Log** 页面 + `df -h` |
| **Docker `permission denied`** | 构建机权限 | ① `jenkins` 用户未加入 `docker` 组（或加入后未重启 Agent 进程刷新 GID）② K8s 容器内无 `docker.sock` | `id jenkins` + `ls -la /var/run/docker.sock` |
| **插件升级后启动崩溃** | `plugins/` 目录 | ① 插件间循环/版本依赖冲突 ② 插件要求更高 Jenkins Core 或 JDK 版本 | `docker logs --tail 200 jenkins-controller` |
| **磁盘 100% 写满 / 报 `No space left`** | 磁盘 / inode | ① Job 未配 `buildDiscarder` ② Docker 悬空镜像与 BuildKit 缓存未清理 ③ `workspace/` 大文件未删 | `df -h` + `df -i` + `docker system df` |

---

## 二、Controller OOM 与 Web UI 卡死排查 SOP

### 1. 快速区分是“JVM 内部 OOM”还是“宿主机 OOM Killer 强杀”

```bash
# 1. 检查宿主机内核是否触发过 OOM Killer（若命中说明容器 limits.memory 偏小或 -Xmx 占比过高）
dmesg -T | grep -iE 'killed process|out of memory' | tail -n 10

# 2. 查看容器重启原因与退出码（ExitCode 137 = SIGKILL / OOM；143 = 正常 SIGTERM）
docker inspect jenkins-controller --format='Status={{.State.Status}} OOMKilled={{.State.OOMKilled}} ExitCode={{.State.ExitCode}}'

# 3. 在 Controller 卡死但进程尚存时，立即抓取线程栈（不要直接 kill -9！）定位死锁或卡死插件
docker exec jenkins-controller jstack 1 > /tmp/jenkins-threaddump-$(date +%H%M).txt
grep -E 'BLOCKED|WAITING|Deadlock' /tmp/jenkins-threaddump-*.txt | head -n 30
```

- **应急止血**：若已生成 `oom-heapdump.hprof`，将其移出 `JENKINS_HOME` 防止撑爆磁盘，临时调大 `-Xmx` 后重启；随后用 Eclipse MAT 分析 HeapDump，常见元凶为单个 Pipeline 打印了数百 MB 控制台日志或未限制 `buildDiscarder`。

---

## 三、Agent 频繁断连（`ChannelClosedException`）处置

在 Jenkins UI 打开离线节点 → **Log**，按具体报错对症下药：

1. **报错 `Disk space is too low. Only 0.850GB left`**：
   - **根因**：Jenkins 内置 Node Monitor 会在可用空间 `< 1GB` 时自动将节点标为离线以防写坏构建。
   - **止血**：登录 Agent 清理工作区与 Docker 缓存后，在节点页面点击 **Bring this node back online**。
2. **报错 `Ping failed. Terminating the channel` 或 `Connection reset`**：
   - **根因**：中间防火墙/SLB 存在 60s~300s TCP 空闲断连策略，或构建机 CPU 100% 导致 Remoting 心跳线程饿死。
   - **根治**：Inbound Agent 切换为 **`-webSocket`** 模式复用 443 通道；并在 Controller `JAVA_OPTS` 放宽心跳容忍度：`-Dhudson.remoting.Launcher.pingIntervalSec=30 -Dhudson.remoting.Launcher.pingTimeoutSec=240`。

---

## 四、Docker 权限报错与镜像缓存爆盘治理

### 1. 经典报错：`Got permission denied while trying to connect to the Docker daemon socket`

```bash
# 1. 将构建用户加入 docker 组
sudo usermod -aG docker jenkins

# 2. 关键步骤：必须重启 Agent 进程（或重新 SSH 建连）使新组权限生效！仅 usermod 不重启依然报错
sudo systemctl restart jenkins-agent

# 3. 验证生效
sudo -u jenkins docker info >/dev/null && echo "Docker permission OK"
```

### 2. 构建机磁盘 / inode 100% 紧急止血（安全清理顺序）

```bash
# 1. 先检查是空间满还是 inode 满（前端 node_modules 极易打满 inode！）
df -h && df -i

# 2. 优先安全清理 Docker 悬空镜像、已退出容器与超过 72h 的 BuildKit 缓存
docker system df
docker builder prune -af --filter "until=72h"
docker image prune -af --filter "until=168h"

# 3. 清理 Jenkins 超过 14 天未修改的残留工作区（绝不误删当前正在运行的构建）
find /data/jenkins-agent/workspace -maxdepth 1 -mindepth 1 -type d -mtime +14 -exec rm -rf {} +
```

---

## 五、插件升级冲突导致 Controller 无法启动（免重装急救）

升级插件后若 Jenkins 卡在启动页或循环崩溃，无需重装，直接回退或禁用问题插件即可：

```bash
# 1. 查看报错日志，定位具体崩溃的插件名（如 broken-plugin）
docker logs --tail 150 jenkins-controller | grep -iE 'Failed to load|NoSuchMethodError|IncompatibleClassChangeError'

# 2. 方案 A（推荐）：如果存在旧版备份文件 .bak，直接原地回退
cd /data/jenkins_home/plugins
mv broken-plugin.jpi broken-plugin.jpi.bad
mv broken-plugin.bak broken-plugin.jpi
rm -rf broken-plugin/

# 3. 方案 B：若无 .bak，创建 .disabled 标记文件临时禁用该插件以拉起 Controller
touch /data/jenkins_home/plugins/broken-plugin.jpi.disabled

# 4. 重启 Controller 恢复服务
docker restart jenkins-controller
```

> **生产踩坑**：切勿在工作日白天直接在生产 Jenkins 点击“一键升级全部插件”！任何插件升级必须先在测试环境更新 `plugins.txt` 构建镜像并跑通核心流水线，验证无误后再通过不可变镜像发布至生产。
