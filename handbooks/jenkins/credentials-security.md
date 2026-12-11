Jenkins 聚合了公司所有代码库权限、容器镜像仓库推送密钥与 Kubernetes 生产集群 `Kubeconfig`，一旦沦陷即意味着全线基础设施失守。本章围绕 **凭据生命周期治理、RBAC 最小权限隔离与 Nginx HTTPS 反向代理安全基线**，构建生产级纵深防御体系。

---

## 一、生产凭据分层管理与安全注入实战

### 1. 四类高频凭据类型与作用域规范

| 业务场景 | Jenkins 凭据类型 | 作用域（Scope）建议 | 生产实践要点 |
| :--- | :--- | :--- | :--- |
| **Git 拉取 / SSH Agent** | `SSH Username with private key` | 尽量下沉至 **Folder 文件夹级** | 使用 Ed25519 密钥；代码拉取仅授 Deploy Key **只读权限** |
| **Harbor / 制品库 / Git Token** | `Username with password` 或 `Secret text` | Folder 级 / Global | Harbor 必须创建 **Robot Account**（按项目授权且设过期时间），禁用个人账号 |
| **K8s 集群发布** | `Secret file`（挂载 Kubeconfig） | 按环境拆分独立 Folder（`prod` 与 `dev` 物理隔离） | 对应 K8s ServiceAccount 仅授予目标 Namespace 的最小 Role |
| **Webhook / 签名校验** | `Secret text` | Global / Folder | 定期 90 天轮换，配合 JCasC 从 Vault/K8s Secret 动态注入 |

### 2. `withCredentials` 安全使用与防泄露铁律

Jenkins 会对 `withCredentials` 绑定的密文自动做日志掩码（替换为 `****`），但若写法不当仍会泄露：

```groovy
stage('Deploy with Credentials') {
  steps {
    withCredentials([
      usernamePassword(credentialsId: 'harbor-robot-prod', usernameVariable: 'HB_USER', passwordVariable: 'HB_PASS'),
      file(credentialsId: 'k8s-prod-kubeconfig', variable: 'KUBECONFIG')
    ]) {
      // ✅ 正确：使用单引号 sh '...'，由 Shell 读取环境变量，避免 Groovy 拼接导致凭据落入进程参数或异常堆栈
      sh '''
        set +x
        echo "$HB_PASS" | docker login harbor.example.com -u "$HB_USER" --password-stdin
        kubectl --kubeconfig="$KUBECONFIG" -n prod rollout status deploy/order-service --timeout=120s
      '''
    }
  }
}
```

> **生产踩坑**：
> 1. **切勿用 `sh "docker login -u ${HB_USER} -p ${HB_PASS}"`**！双引号会触发 Groovy 字符串插值，不仅会在 Jenkins 控制台弹出安全警告，还会把明文密码暴露在 Linux `ps -ef` 中；必须改用 `--password-stdin` 配合单引号 `sh '''...'''`。
> 2. **切勿在 Shell 中开启 `set -x`** 调试带凭据的脚本，否则部分间接派生变量（如 Base64 编码后的 Token）会绕过 Jenkins 掩码直接打印到控制台日志。

---

## 二、企业级 RBAC 权限隔离（Role-Based Authorization Strategy）

Jenkins 原生“登录用户可做任何事”模式绝不可用于生产。安装 **Role-Based Authorization Strategy** 插件，配合 LDAP/OIDC/GitLab SSO 统一认证，落地三层角色矩阵：

| 角色类型 | 角色名 | 匹配规则（Regex） | 授予最小权限 |
| :--- | :--- | :--- | :--- |
| **Global Role** | `admin` | 全局 | Overall Administer（仅限 2~3 名平台 SRE） |
| **Global Role** | `authenticated-base` | 全局 | 仅授 `Overall/Read`（否则登录后看不到任何菜单） |
| **Item Role** | `team-order-dev` | `^order-team/.*` | Job: Read / Build / Cancel / Workspace（**禁 Configure/Delete**） |
| **Item Role** | `team-order-release` | `^order-team/prod-.*` | 仅对生产文件夹拥有 Build 与 Input 审批权限 |
| **Agent Role** | `agent-ops` | `^prod-.*` | Agent: Connect / Disconnect / Configure |

> **安全红线**：
> - 严禁给普通研发授予 **Overall/RunScripts** 或 **Job/Configure**（生产流水线应通过 Git 中的 `Jenkinsfile` 变更，走 PR Review，而不是让研发在 Web UI 手改 Job 配置）。
> - 在 **Manage Jenkins → Security** 中务必保持 **CSRF Protection（Default Crumb Issuer）开启**，并勾选 **Enable proxy compatibility**（反向代理场景必须勾选，否则 POST 请求频繁报 `403 No valid crumb`）。

---

## 三、Nginx HTTPS 反向代理生产级安全基线

Controller 仅监听 `127.0.0.1:8080`，所有外部流量强制通过 Nginx 终结 TLS 1.3。配置错误最容易导致 **WebSocket Agent 断连、Blue Ocean / Console 实时日志卡顿、以及 Jenkins 告警“反向代理配置有误”**：

```nginx
# /etc/nginx/conf.d/jenkins.conf
upstream jenkins_backend {
    server 127.0.0.1:8080 fail_timeout=0;
    keepalive 32;
}

server {
    listen 80;
    server_name ci.example.com;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl http2;
    server_name ci.example.com;

    ssl_certificate     /etc/nginx/certs/ci.example.com.fullchain.pem;
    ssl_certificate_key /etc/nginx/certs/ci.example.com.key;
    ssl_protocols       TLSv1.2 TLSv1.3;
    ssl_ciphers         HIGH:!aNULL:!MD5;

    # 安全响应头与上传制品包体上限
    add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;
    add_header X-Content-Type-Options "nosniff" always;
    client_max_body_size 100m;
    ignore_invalid_headers off;           # 允许 Jenkins 内部自定义下划线 Header

    # 限制仅内网或办公网段访问 Web UI（Webhook 路径可单独放行 GitLab/GitHub 出口 IP）
    # allow 10.0.0.0/8;
    # deny all;

    location / {
        proxy_pass         http://jenkins_backend;
        proxy_redirect     http:// https://;
        proxy_http_version 1.1;

        # 支持 Inbound WebSocket Agent 与实时日志流
        proxy_set_header   Upgrade           $http_upgrade;
        proxy_set_header   Connection        $connection_upgrade;

        # 关键透传头：缺一不可，否则触发 Jenkins 反向代理校验告警
        proxy_set_header   Host              $http_host;
        proxy_set_header   X-Real-IP         $remote_addr;
        proxy_set_header   X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header   X-Forwarded-Proto $scheme;
        proxy_set_header   X-Forwarded-Port  $server_port;

        proxy_request_buffering off;      # 必需：避免流式上传与 Jenkins CLI 失败
        proxy_buffering         off;      # 实时输出 Console Log，不攒包卡顿
        proxy_read_timeout      300s;
        proxy_send_timeout      300s;
    }
}
```

> 需在 `nginx.conf` 的 `http {}` 块中定义 `map $http_upgrade $connection_upgrade { default upgrade; '' ''; }`，避免空 Upgrade 破坏 Keepalive。

---

## 四、安全基线快速审计命令

```bash
# 1. 验证反向代理配置是否通过 Jenkins 官方自带校验接口（返回 200 且无重定向异常）
curl -fsS -I https://ci.example.com/login | grep -E 'HTTP/|Strict-Transport-Security|X-Jenkins'

# 2. 检查 JENKINS_HOME 敏感密钥文件权限（严禁 world-readable）
ls -la /data/jenkins_home/secrets/master.key /data/jenkins_home/credentials.xml

# 3. 确认 8080 端口仅绑定回环地址，未暴露公网或非受信网段
ss -lntp | grep 8080

# 4. 定期审计 Jenkins 安全公告（列出存在已知 CVE 的插件，配合 Jenkins CLI）
java -jar jenkins-cli.jar -s https://ci.example.com -auth admin:${TOKEN} list-plugins | grep -iE 'update|deprecated'
```
