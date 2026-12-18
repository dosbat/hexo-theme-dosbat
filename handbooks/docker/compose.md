<!-- 中文整理版 · 参考 Docker 官方文档 · Dosbat 改写，保留来源与许可 -->
## Compose Specification 与声明式编排思维

当单机上需要协同管理 Web 网关、业务 API、数据库、缓存与异步 Worker 时，靠一长串手写 `docker run` 脚本极易出现参数漂移、网络名称错配与回滚困难。**Docker Compose v2**（作为 CLI 子命令 `docker compose`，取代已停止维护的 Python 版 `docker-compose`）实现了开放的 **Compose Specification**，将整套应用栈的网络拓扑、数据卷、依赖健康门禁、资源限额与密钥统一收敛到一份可纳入 Git 版本控制的声明式文件 `compose.yaml` 中。

> **命名与版本规范**：现代 Compose 默认优先识别 `compose.yaml`（其次 `compose.yml`、`docker-compose.yml`）。**不再需要、也不推荐在顶部填写过时的 `version: "3.8"` 字段**——新版 Compose 会直接报弃用告警，一律以 Compose Spec 最新能力解析。

## 一份接近生产实战的 `compose.yaml` 范本

下面的示例覆盖了大多数后端项目在单机生产部署时的核心工程要素：健康检查依赖编排、数据库迁移一次性任务、独立网络隔离、Secrets 文件挂载、资源限额与 `profiles` 按需启停。

```yaml
name: shop-prod

services:
  postgres:
    image: postgres:16-alpine
    restart: unless-stopped
    environment:
      POSTGRES_DB: shop
      POSTGRES_USER: shop_app
      POSTGRES_PASSWORD_FILE: /run/secrets/db_password
    secrets:
      - db_password
    volumes:
      - pg_data:/var/lib/postgresql/data
    networks:
      - backend
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U shop_app -d shop"]
      interval: 10s
      timeout: 3s
      retries: 5
      start_period: 15s
    deploy:
      resources:
        limits:
          cpus: "2.0"
          memory: 2G
        reservations:
          memory: 512M

  db-migrate:
    image: registry.example.com/shop/api:${APP_VERSION:?APP_VERSION is required}
    command: ["/app/migrate", "up"]
    depends_on:
      postgres:
        condition: service_healthy
    environment:
      DB_HOST: postgres
    secrets:
      - db_password
    networks:
      - backend
    restart: "no"

  api:
    image: registry.example.com/shop/api:${APP_VERSION:?APP_VERSION is required}
    restart: unless-stopped
    init: true
    read_only: true
    tmpfs:
      - /tmp:size=64m,noexec,nosuid
    ports:
      - "127.0.0.1:8080:8080"
    depends_on:
      postgres:
        condition: service_healthy
      db-migrate:
        condition: service_completed_successfully
    configs:
      - source: app_config
        target: /etc/app/config.yaml
    secrets:
      - db_password
    networks:
      - edge
      - backend
    healthcheck:
      test: ["CMD", "/app/server", "healthcheck"]
      interval: 15s
      timeout: 3s
      retries: 3
      start_period: 20s
    deploy:
      resources:
        limits:
          cpus: "1.5"
          memory: 1G

  adminer:
    image: adminer:4
    profiles: ["debug"]
    ports:
      - "127.0.0.1:8088:8080"
    networks:
      - backend

volumes:
  pg_data:

networks:
  edge:
    driver: bridge
  backend:
    driver: bridge
    internal: true

configs:
  app_config:
    file: ./config/prod.yaml

secrets:
  db_password:
    file: ./secrets/db_password.txt
```

### 关键设计亮点解读

1. **真正的就绪等待（`depends_on` + `condition`）**：不写 `condition` 时，Compose 只保证“容器已启动”就立刻拉起依赖服务，此时 PostgreSQL 往往还在初始化数据目录导致应用启动即崩。配合 `condition: service_healthy` 和 `condition: service_completed_successfully`，可确保数据库真正能响应查询、Schema 迁移执行成功后，才启动 `api` 服务。
2. **用 `secrets` 替代明文环境变量**：把密码塞进 `environment:` 后，任何有权限执行 `docker inspect` 的账号甚至应用崩溃转储日志都能明文看到密码；通过顶层 `secrets:` 挂载至 `/run/secrets/<name>`（内存 tmpfs 只读文件），配合应用读取 `*_FILE` 路径，显著缩小密钥泄露半径。
3. **按需激活调试工具（`profiles`）**：上例中 `adminer` 归属 `debug` profile，日常执行 `docker compose up -d` 根本不会启动它；只有需要临时查库时执行 `docker compose --profile debug up -d` 才拉起，用完立即关闭。

## 多环境复用：`include`、`extends` 与环境变量优先级

当项目变大时，避免把开发、测试、生产三套配置硬复制成多份互相漂移的文件。Compose 提供三种清晰的组合机制：

- **多文件覆盖（`-f`）**：基础文件 `compose.yaml` + 环境差异文件 `compose.prod.yaml`，执行 `docker compose -f compose.yaml -f compose.prod.yaml up -d` 自动深度合并。
- **模块化拆分（`include:`）**：适合大型项目把基础设施（如 `./infra/observability/compose.yaml`）作为独立子栈引入主工程，路径与相对上下文各自隔离、互不污染。
- **YAML 锚点（`x-` 扩展字段）与 `extends`**：通过顶层 `x-logging:` 提取公共日志与健康检查模板，消除重复样板。

### 环境变量解析优先级（避坑必查）

Compose 中同时存在多种变量注入途径，当出现“改了 `.env` 却没生效”时，请对照以下由高到低的覆盖优先级：

| 优先级（高 → 低） | 变量来源 | 作用范围 | 常见陷阱 |
| --- | --- | --- | --- |
| 1（最高） | 宿主机当前 Shell 环境变量 | 变量插值（`${VAR}`） | CI 全局导出同名变量静默覆盖 `.env` |
| 2 | CLI 显式指定 `--env-file` | 变量插值（`${VAR}`） | 多环境切换推荐显式传入，避免误读默认文件 |
| 3 | 当前目录 `.env` 文件 | 变量插值（`${VAR}`） | `.env` **不会自动注入容器内部**，除非在 `environment:` 引用 |
| 4 | 服务级 `environment:` 字段 | 容器运行时内部 `ENV` | 适合注入非敏感配置 |
| 5 | 服务级 `env_file:` 文件列表 | 容器运行时内部 `ENV` | 仅作用于容器内，不能用于 `compose.yaml` 本身的 `${VAR}` 插值 |
| 6（最低） | 镜像 `Dockerfile` 中的 `ENV` | 容器运行时内部 `ENV` | 作为兜底默认值 |

## 本地热开发利器：`docker compose watch`

传统本地开发依赖宿主机全目录 Bind Mount，在 macOS / Windows 上不仅文件 I/O 极其缓慢，还经常把宿主机的 `node_modules` 覆盖进容器导致原生二进制崩溃。Compose v2 引入的 **`develop.watch`** 支持按文件规则精确区分热同步与自动重建：

```yaml
services:
  web:
    build: .
    develop:
      watch:
        - action: sync
          path: ./src
          target: /app/src
          ignore:
            - "**/*.test.ts"
        - action: rebuild
          path: ./package-lock.json
        - action: sync+restart
          path: ./config/app.yaml
          target: /etc/app/config.yaml
```

执行 `docker compose watch` 后，修改 `src/` 代码毫秒级单向同步进容器触发热重载，修改 `package-lock.json` 则自动触发镜像重建与平滑替换。

## 生产发布、验证与致命命令警示

上线前务必先用 `docker compose config` 校验最终合并与变量插值结果，再配合 `--wait` 实现确定性发布：

```bash
# 1. 预演合并后的完整配置，检查所有 ${VAR} 是否按预期解析且无语法错误
docker compose --env-file .env.prod config

# 2. 拉取新镜像后滚动更新，--wait 会阻塞直到所有带 healthcheck 的服务全部变绿
#    --remove-orphans 自动清理历史版本中已从 yaml 删除的孤儿容器
docker compose --env-file .env.prod pull
docker compose --env-file .env.prod up -d --wait --remove-orphans

# 3. 仅重建并重启单个变更的服务，不触碰数据库等上游依赖
docker compose up -d --no-deps --build api

# 4. 聚合查看多服务实时日志并过滤特定容器
docker compose logs -f --tail=100 api postgres
```

### 生产头号高危操作：`down` vs `down -v`

- `docker compose stop`：仅停止容器，保留容器实例、网络与所有数据卷。
- `docker compose down`：停止并删除容器与默认网络，但**安全保留 `volumes:` 中声明的命名数据卷**。
- **`docker compose down -v`（极度危险！）**：**连同所有在 `compose.yaml` 中声明的命名数据卷一并永久销毁！** 在生产宿主机上运行该命令等同于执行“删库跑路”。强烈建议为生产级数据库卷标记 `external: true`（由宿主机事先 `docker volume create` 独立管理），这样即便有人误敲了 `down -v`，Compose 也绝对不会删除外部卷。
