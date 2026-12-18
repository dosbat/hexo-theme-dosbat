## HTTP 客户端选型：`urllib.request`、`requests` 与 `httpx`

在 Python 生态中发起 HTTP 请求常见三套方案：标准库 `urllib.request`、老牌同步库 `requests` 以及现代双模库 `httpx`。生产选型应结合“是否允许第三方依赖”“是否需要 HTTP/2 与异步并发”综合权衡：

| 维度 | `urllib.request`（标准库） | `requests` | `httpx` |
| :--- | :--- | :--- | :--- |
| 外部依赖 | 零依赖，开箱即用 | 需安装 `requests`（及 `urllib3`） | 需安装 `httpx`（及 `httpcore`） |
| 同步 / 异步 | 仅同步 | 仅同步 | 原生同时支持同步 `Client` 与异步 `AsyncClient` |
| 连接池复用 | 默认不复用（每次新建 TCP/TLS） | `Session()` 自动复用 | `Client()` / `AsyncClient()` 自动复用 |
| HTTP/2 支持 | 不支持 | 不支持 | 安装 `httpx[http2]` 即可启用 |
| 精细超时控制 | 仅单一 socket 超时 | 支持 `(connect, read)` 元组 | 细粒度 `Timeout(connect, read, write, pool)` |
| 典型场景 | 极简运维探针、受限无外网环境 | 存量同步项目与常规脚本 | 现代微服务、高并发异步采集、统一同步/异步接口 |

无论选用哪套客户端，**生产代码绝不允许发出没有超时的 HTTP 请求**。`requests` 与 `urllib.request` 的默认行为是无限期等待（`timeout=None`）：一旦对端防火墙静默丢包或上游服务假死，工作线程和连接池就会被永久占满，最终拖垮整个进程。

## 标准库 `urllib.request` 健壮 JSON 请求实践

在零外部依赖环境中使用 `urllib.request` 时，必须显式处理四件事：设置 `timeout`、指定清晰 `User-Agent` 与 `Accept` 头、在 `HTTPError` 中读取错误响应体，以及严格校验证书与字符集。

```python
from __future__ import annotations

import json
import ssl
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen


class ApiClientError(RuntimeError):
    def __init__(self, message: str, *, status: int | None = None, body: str = "") -> None:
        super().__init__(message)
        self.status = status
        self.body = body


def get_json_stdlib(
    url: str,
    *,
    timeout: float = 10.0,
    ca_bundle: str | None = None,
    headers: dict[str, str] | None = None,
) -> Any:
    req_headers = {"Accept": "application/json", "User-Agent": "ops-inspector/1.0"}
    if headers:
        req_headers.update(headers)

    # 始终开启 TLS 证书与主机名校验；内网自签 CA 通过 cafile 显式信任，绝不关闭验证
    ssl_ctx = ssl.create_default_context(cafile=ca_bundle)
    request = Request(url, headers=req_headers, method="GET")

    try:
        with urlopen(request, timeout=timeout, context=ssl_ctx) as resp:
            charset = resp.headers.get_content_charset() or "utf-8"
            raw_text = resp.read().decode(charset)
    except HTTPError as exc:
        err_body = exc.read().decode("utf-8", errors="replace")[:500]
        raise ApiClientError(
            f"HTTP {exc.code} from {url}", status=exc.code, body=err_body
        ) from exc
    except URLError as exc:
        raise ApiClientError(f"Network error accessing {url}: {exc.reason}") from exc

    try:
        return json.loads(raw_text)
    except json.JSONDecodeError as exc:
        raise ApiClientError(f"Invalid JSON response from {url}: {exc.msg}") from exc
```

## 生产级 `httpx` 客户端：连接池、指数退避与幂等重试

在需要高频访问 API 的生产服务中，每次请求都重新建立 TCP 三次握手与 TLS 握手会白白消耗几十到上百毫秒延迟。应通过长生命周期的 `httpx.Client` 复用连接池，并针对 **429（Too Many Requests）** 与 **502/503/504 临时上游故障** 实现**带抖动的指数退避（Exponential Backoff with Full Jitter）**，避免成百上千个客户端在同一秒齐刷刷重试引发“惊群雪崩”。

**幂等性铁律**：只有**幂等请求**（`GET`、`HEAD`、`PUT`、`DELETE`，或显式携带 `Idempotency-Key` 请求头的 `POST`）才允许在超时或 5xx 时自动重试；对扣款、下单等非幂等 `POST` 盲目重试极易导致重复扣费。

```python
from __future__ import annotations

import random
import time
from typing import Any
import httpx

RETRYABLE_STATUS = frozenset({429, 500, 502, 503, 504})
IDEMPOTENT_METHODS = frozenset({"GET", "HEAD", "OPTIONS", "PUT", "DELETE"})


def request_json_with_retry(
    client: httpx.Client,
    method: str,
    url: str,
    *,
    max_attempts: int = 4,
    base_delay: float = 0.5,
    max_delay: float = 8.0,
    **kwargs: Any,
) -> Any:
    upper_method = method.upper()
    headers = kwargs.get("headers") or {}
    can_retry = upper_method in IDEMPOTENT_METHODS or "Idempotency-Key" in headers

    for attempt in range(1, max_attempts + 1):
        try:
            resp = client.request(upper_method, url, **kwargs)
        except (httpx.TimeoutException, httpx.TransportError):
            if not can_retry or attempt >= max_attempts:
                raise
            sleep_sec = random.uniform(0.0, min(max_delay, base_delay * (2 ** (attempt - 1))))
            time.sleep(sleep_sec)
            continue

        if resp.status_code in RETRYABLE_STATUS and can_retry and attempt < max_attempts:
            retry_after = resp.headers.get("Retry-After")
            if retry_after and retry_after.isdigit():
                sleep_sec = min(float(retry_after), max_delay)
            else:
                sleep_sec = random.uniform(0.0, min(max_delay, base_delay * (2 ** (attempt - 1))))
            time.sleep(sleep_sec)
            continue

        resp.raise_for_status()
        return resp.json()
    raise RuntimeError("unreachable")


# 推荐复用单个 Client，统一配置分阶段超时、连接池上限与企业 CA 证书
timeout_cfg = httpx.Timeout(connect=3.0, read=10.0, write=10.0, pool=5.0)
limits_cfg = httpx.Limits(max_connections=50, max_keepalive_connections=20)
with httpx.Client(timeout=timeout_cfg, limits=limits_cfg, verify=True) as client:
    data = request_json_with_retry(client, "GET", "https://api.example.com/v1/health")
```

## 流式大文件下载与本机集成测试

下载数十 MB 以上的压缩包、镜像或导出报表时，绝不能直接读取 `resp.content` 到内存，应使用 `client.stream(...)` 分块落盘并校验预期大小或哈希：

```python
from pathlib import Path
import httpx


def download_file(client: httpx.Client, url: str, dest: Path, *, chunk_size: int = 65536) -> int:
    total_bytes = 0
    tmp_path = dest.with_suffix(dest.suffix + ".part")
    with client.stream("GET", url) as resp:
        resp.raise_for_status()
        with tmp_path.open("wb") as fh:
            for chunk in resp.iter_bytes(chunk_size=chunk_size):
                fh.write(chunk)
                total_bytes += len(chunk)
    tmp_path.replace(dest)
    return total_bytes
```

在编写 HTTP 客户端测试时，不要依赖脆弱的外部公网 API。除使用 `unittest.mock` 或 `httpx.MockTransport` 外，利用标准库 `http.server.ThreadingHTTPServer` 在后台线程绑定 `127.0.0.1:0`（由内核自动分配空闲端口）即可在本机端到端验证真实 HTTP 报文、超时、429 重试与非法 JSON 路径：

```python
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import threading


class _StubHandler(BaseHTTPRequestHandler):
    def do_GET(self) -> None:
        if self.path == "/ok":
            body = b'{"status": "healthy"}'
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        else:
            self.send_response(503)
            self.end_headers()

    def log_message(self, format: str, *args: object) -> None:
        return  # 抑制测试控制台噪音


def test_get_json_against_local_server() -> None:
    server = ThreadingHTTPServer(("127.0.0.1", 0), _StubHandler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        payload = get_json_stdlib(f"http://127.0.0.1:{port}/ok", timeout=2.0)
        assert payload == {"status": "healthy"}
    finally:
        server.shutdown()
        server.server_close()
```

## 安全与排错注意事项

- **严禁在生产环境设置 `verify=False`**：遇到内网自签证书或企业代理证书报错（`SSLCertVerificationError`），应将根证书导出为 PEM 文件并通过 `verify="/etc/ssl/certs/corp-ca.pem"` 或环境变量 `SSL_CERT_FILE` 注入，绝不可全局关闭 TLS 验证。
- **防范 SSRF（服务端请求伪造）**：若请求的 URL 来自外部用户输入，必须校验协议仅限 `http/https`，解析目标域名后的 IP 并拒绝内网保留地址（`127.0.0.0/8`、`10.0.0.0/8`、`169.254.169.254` 云元数据地址等），并谨慎处理 302 重定向跳转目标。
- **警惕隐式代理环境变量**：`requests` 与 `httpx` 默认读取 `HTTP_PROXY`/`HTTPS_PROXY`/`ALL_PROXY`，访问内网服务偶发 502 时可检查环境代理或显式设置 `NO_PROXY` / `trust_env=False`。
