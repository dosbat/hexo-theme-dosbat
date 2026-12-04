## 资源请求、限制与命名空间配额

`requests` 是调度时考虑的资源需求。CPU `limits` 可能导致限流，容器超过内存限制时可能被终止并显示 `OOMKilled`。命名空间级的 `ResourceQuota` 可限制总申请量或对象数量，`LimitRange` 可为容器设置默认值或约束范围。

下面是放在示例 Web 容器中的资源配置。具体数值应依据负载测试和历史指标调整。

```yaml
resources:
  requests:
    cpu: 50m
    memory: 32Mi
  limits:
    cpu: 200m
    memory: 128Mi
```

## 三类探针分别解决什么

| 探针 | 失败后的影响 |
| --- | --- |
| startupProbe | 启动成功前容器不会运行其余两类探针，连续失败达到阈值后容器会被终止 |
| readinessProbe | Pod 被标识为未就绪，正常情况下 Service 暂停向它转发新流量 |
| livenessProbe | 连续失败达到阈值后 kubelet 终止容器，由重启策略决定后续行为 |

对监听命名端口 `http` 的练习容器，可先用 readiness probe 验证是否具备接收流量的条件。

```yaml
readinessProbe:
  httpGet:
    path: /
    port: http
  periodSeconds: 5
  timeoutSeconds: 2
  failureThreshold: 3
```

实际服务可分别提供轻量的存活与就绪端点。适合 readiness 检查的依赖未必适合 liveness 检查，例如短时数据库故障可能只需要暂停新流量。上线后可用 `kubectl describe pod` 查看探针失败的时间和原因。

## 调参时先区分慢启动和运行变慢

- **冷启动较慢**：用 startup probe 给初始化保留时间，再交给存活和就绪检查。分别观察冷启动和重启恢复耗时。
- **已经启动，但暂时过载**：检查就绪探针、CPU 限流和响应时间。存活探针设置过紧可能让过载实例反复重启。
- **探针失败但日志正常**：核对端口名、路径、协议和超时，并从集群内检查响应；还要查看 Pod 事件和容器最后退出状态。
