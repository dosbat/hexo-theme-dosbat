把 Nginx 放进 Docker 或 Kubernetes 后，传统物理机的运维经验会出现三类高频“水土不服”：**容器以 root 跑安全扫描不通过、Docker Compose 上游容器重启 IP 变更导致 Nginx 永久 502、以及 K8s 滚动更新瞬间出现 502/连接重置**。本章全面拆解容器化非 root 镜像构建、动态 DNS 刷新技巧与 `ingress-nginx` 生产实战。

---

## 一、非 Root 安全 Alpine 容器镜像与前台运行模型

在容器环境中，Nginx 必须以 **`daemon off;`** 在前台运行（让 PID 1 进程存活与容器生命周期绑定），并将访问/错误日志软链至 `/dev/stdout` 与 `/dev/stderr` 供容器运行时统一采集。同时，为满足 K8s `runAsNonRoot: true` 与 `readOnlyRootFilesystem: true` 安全基线，应直接使用官方 `nginxinc/nginx-unprivileged`（默认监听非特权端口 8080/8443）：

```dockerfile
# 生产级非 Root 精简静态/网关镜像（基于官方 unprivileged Alpine，体积仅 ~45MB）
FROM nginxinc/nginx-unprivileged:1.26-alpine

# 切换到 root 仅用于拷贝只读配置，完成后切回 101 (nginx) 非特权用户
USER root
COPY nginx.conf /etc/nginx/nginx.conf
COPY conf.d/    /etc/nginx/conf.d/
COPY dist/      /usr/share/nginx/html/

# 确保非特权用户对运行时缓存与 PID 目录拥有写权限（配合 K8s emptyDir 挂载 /tmp 与 /var/cache/nginx）
RUN chown -R 101:101 /etc/nginx/conf.d /usr/share/nginx/html /var/cache/nginx \
    && nginx -t

USER 101
EXPOSE 8080 8443
STOPSIGNAL SIGQUIT
CMD ["nginx", "-g", "daemon off;"]
```

> **为什么 `STOPSIGNAL` 必须设为 `SIGQUIT`？** Docker / K8s 终止容器时默认发送 `SIGTERM`（对 Nginx 而言是**快速强制停机**，会直接掐断所有正在传输的客户端连接！）。将 `STOPSIGNAL` 改为 `SIGQUIT` 后，Nginx 收到停止信号会立刻进入优雅排空模式，处理完存量请求再平滑退出。

---

## 二、Docker Compose 经典 502 灾难与动态 DNS 破解方案

### 灾难现场

在 Docker Compose 中，如果直接写：

```nginx
location /api/ {
    proxy_pass http://backend-api:8080;
}
```

**开源版 Nginx 仅在启动或 `reload` 时解析一次 `backend-api` 的 DNS 并将 IP 永久写死在内存里！** 一旦 `backend-api` 容器重启或重建拿到了新 IP（例如从 `172.18.0.4` 变成 `172.18.0.7`），Nginx 依然傻傻往旧 IP 发请求，全站持续返回 **502 Bad Gateway**，且如果启动顺序中 `backend-api` 还没起来，Nginx 甚至会报 `host not found in upstream` 直接启动崩溃！

### 生产根治方案：`resolver 127.0.0.11` + 变量 `proxy_pass`

当 `proxy_pass` 的目标地址中包含**变量**时，Nginx 会在运行时强制按 `resolver` 配置的 TTL 动态重新解析域名：

```nginx
server {
    listen 8080;

    # 1. 指定 Docker 内置嵌入式 DNS 服务器 127.0.0.11（K8s 集群内改为 kube-dns ClusterIP，如 10.96.0.10）
    # ipv6=off 避免容器未开 IPv6 时无谓等待 AAAA 解析超时
    resolver 127.0.0.11 valid=10s ipv6=off;
    resolver_timeout 3s;

    location /api/ {
        # 2. 将上游域名存入变量，强迫 Nginx 每 10 秒自动重新解析最新容器 IP
        set $upstream_api "http://backend-api:8080";
        proxy_pass $upstream_api;

        proxy_http_version 1.1;
        proxy_set_header Connection "";
        proxy_set_header Host $http_host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    }
}
```

> **注意路径拼接副作用**：当 `proxy_pass` 使用变量且未附带路径时，Nginx 会透传完整原始 `$request_uri`。如需剥离 `/api/` 前缀，必须先用 `rewrite ^/api/(.*)$ /$1 break;` 再 `proxy_pass http://$upstream_host$uri$is_args$args;`。

---

## 三、Kubernetes `ingress-nginx` 核心生产 Annotations 与金丝雀发布

在 K8s 中，`ingress-nginx` Controller 动态监听 `Ingress` / `EndpointSlice` 变更，并通过内置 Lua `balancer_by_lua` 直接将 Pod IP 写入共享内存（**Pod 扩缩容无需 `nginx -s reload`，零抖动**）。

### 1. 生产高频核心 Annotations 清单

```yaml
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: api-prod-ingress
  namespace: prod
  annotations:
    # 1. 传输大小与三段超时调优（覆盖全局 ConfigMap 默认值）
    nginx.ingress.kubernetes.io/proxy-body-size: "50m"
    nginx.ingress.kubernetes.io/proxy-connect-timeout: "3"
    nginx.ingress.kubernetes.io/proxy-send-timeout: "30"
    nginx.ingress.kubernetes.io/proxy-read-timeout: "60"
    nginx.ingress.kubernetes.io/proxy-buffer-size: "16k"

    # 2. 限流与重试安全基线（拒绝非幂等重试）
    nginx.ingress.kubernetes.io/limit-rps: "30"
    nginx.ingress.kubernetes.io/limit-burst-multiplier: "3"
    nginx.ingress.kubernetes.io/proxy-next-upstream: "error timeout http_502 http_503"
    nginx.ingress.kubernetes.io/proxy-next-upstream-tries: "2"

    # 3. 强制 HTTPS + HSTS + 开启 CORS
    nginx.ingress.kubernetes.io/ssl-redirect: "true"
    nginx.ingress.kubernetes.io/enable-cors: "true"
    nginx.ingress.kubernetes.io/cors-allow-origin: "https://app.example.com"
spec:
  ingressClassName: nginx
  tls:
    - hosts: [api.example.com]
      secretName: api-example-tls
  rules:
    - host: api.example.com
      http:
        paths:
          - path: /api/
            pathType: Prefix
            backend:
              service:
                name: api-svc-v1
                port:
                  number: 8080
```

### 2. 原生金丝雀（Canary）灰度发布 Ingress

无需改动主 Ingress，只需额外创建一个同域名、同路径的 Canary Ingress 即可实现按 Header、Cookie 或权重平滑切流（评估优先级：`canary-by-header` > `canary-by-cookie` > `canary-weight`）：

```yaml
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: api-canary-ingress
  namespace: prod
  annotations:
    nginx.ingress.kubernetes.io/canary: "true"
    nginx.ingress.kubernetes.io/canary-by-header: "X-Canary"
    nginx.ingress.kubernetes.io/canary-by-header-value: "always"
    nginx.ingress.kubernetes.io/canary-weight: "10"   # 非定向流量中放量 10% 至 v2
spec:
  ingressClassName: nginx
  rules:
    - host: api.example.com
      http:
        paths:
          - path: /api/
            pathType: Prefix
            backend:
              service:
                name: api-svc-v2
                port:
                  number: 8080
```

---

## 四、K8s 零丢包优雅停机（`preStop` + `terminationGracePeriodSeconds`）

K8s 滚动升级或缩容 Nginx Pod 时，**删除 Endpoint 规则（通知云 SLB / kube-proxy 摘流）与向 Pod 发送停机信号是完全并发异步执行的**。如果 Pod 收到信号立即停止监听端口，而云 SLB 还在花 5~10 秒同步摘除节点，这几秒内发往该 Pod 的新连接将全部返回 **Connection Refused / 502**！

### 零丢包停机标准配置

```yaml
spec:
  terminationGracePeriodSeconds: 90    # 必须大于 preStop 等待 + worker_shutdown_timeout
  containers:
    - name: nginx
      image: registry.example.com/edge-nginx:1.26
      lifecycle:
        preStop:
          exec:
            # 1. 先暂停 15 秒继续正常承接并等待 SLB/kube-proxy 完成摘流同步
            # 2. 再发送 QUIT 信号让 Nginx 优雅排空所有存量长连接后退出
            command: ["/bin/sh", "-c", "sleep 15 && nginx -s quit"]
      readinessProbe:
        httpGet:
          path: /healthz
          port: 8080
        periodSeconds: 5
        failureThreshold: 2
```

### 容器与 Ingress 线上核验命令

```bash
# 1. 导出 ingress-nginx Controller 当前实时生成的完整 nginx.conf 核对生效规则
kubectl -n ingress-nginx exec deploy/ingress-nginx-controller -- cat /etc/nginx/nginx.conf | grep -A 30 "api.example.com"

# 2. 验证容器内 Nginx 用户权限与动态 DNS 127.0.0.11 解析响应
docker exec edge-nginx id
docker exec edge-nginx nslookup backend-api 127.0.0.11
```
