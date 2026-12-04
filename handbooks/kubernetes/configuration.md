## 配置和凭据分开管理

ConfigMap 适合功能开关、日志级别和普通配置文件。数据库口令、API 密钥等敏感值使用 Secret 或集群接入的密钥管理服务。Secret 中的 Base64 是编码，集群仍需配置最小权限和静态加密等保护。

```bash
kubectl create configmap web-settings --from-literal=LOG_LEVEL=info -n k8s-lab
```

应用可以通过 `valueFrom` 引用单个值。把下列片段合并到相应容器的定义中，字段与容器的 `image` 同级。

```yaml
env:
  - name: LOG_LEVEL
    valueFrom:
      configMapKeyRef:
        name: web-settings
        key: LOG_LEVEL
```

## 判断应用何时能读到新值

- 用环境变量注入时，容器在启动时读取值。修改 ConfigMap 或 Secret 后，运行中的环境变量保持原值，通常需要滚动重启。
- 用普通卷挂载时，文件会在一段延迟后更新，应用还要能重新加载配置。通过 `subPath` 挂载的文件不会跟随这类更新。
- 对具备多个副本的线上服务，可先确认新配置适用于所有实例，再顺序更新，并用实际请求验证结果。

引用 Secret 时，使用 `secretKeyRef` 或对应的卷定义。排查配置时先核对资源名、键名和命名空间，避免把 Secret 的内容打印到日志或工单。

## 用文件创建练习 Secret

在本机创建一个只包含测试值的 `lab-password.txt`，保持文件在 Git 跟踪范围之外，再从文件创建 Secret。

```bash
kubectl create secret generic web-credentials --from-file=password=./lab-password.txt -n k8s-lab
kubectl describe secret web-credentials -n k8s-lab
```

上面会创建名为 `password` 的键。将它挂载为文件时，卷引用 `secretName: web-credentials`，容器用 `volumeMounts` 挂载卷，目标目录中会出现 `password` 文件。生产凭据的存放、轮换和审计应走集群已配置的流程。[Secret 官方说明](https://kubernetes.io/docs/concepts/configuration/secret/)
