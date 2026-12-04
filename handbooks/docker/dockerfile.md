<!-- 中文整理版 · 参考 Docker 官方文档 · Dosbat 改写，保留来源与许可 -->
## 一个最小示例

在含有 `index.html` 的项目目录中创建以下 Dockerfile：

~~~dockerfile
FROM nginx:alpine
COPY index.html /usr/share/nginx/html/index.html
EXPOSE 80
~~~

~~~bash
docker build -t docs-web:local .
docker run --rm -p 127.0.0.1:8080:80 docs-web:local
~~~

## 指令速查

| 指令 | 用途 |
| --- | --- |
| `FROM` | 选择基础镜像或开始新的构建阶段 |
| `RUN` | 构建过程中执行命令 |
| `COPY` | 从构建上下文或其他阶段复制文件 |
| `WORKDIR` | 指定后续指令使用的工作目录 |
| `ARG` / `ENV` | 分别提供构建参数、设置环境变量 |
| `USER` | 指定后续构建命令及容器运行时的用户 |
| `ENTRYPOINT` / `CMD` | 设定入口命令和默认参数 |
| `EXPOSE` | 声明预期监听端口 |

## 构建上下文与缓存

`docker build` 最后的路径指定构建上下文，用 `.dockerignore` 排除无关文件。先复制变化较少的依赖清单并安装依赖，再复制应用代码，有助于复用缓存。构建凭据应使用构建秘密挂载，避免写入 `ARG`、`ENV` 或镜像层。
