## 构建可重复的本地实验

在练习目录创建 status.json，内容为 {"status":"ok"}。在该目录运行 `python -m http.server 8000 --bind 127.0.0.1`。用另一个终端执行下列客户端。

~~~python
import json
from urllib.error import HTTPError, URLError
from urllib.request import urlopen

def fetch_status(url: str) -> str:
    with urlopen(url, timeout=3) as response:
        payload = json.load(response)
    if not isinstance(payload, dict) or not isinstance(payload.get("status"), str):
        raise ValueError("missing string field: status")
    return payload["status"]

try:
    print(fetch_status("http://127.0.0.1:8000/status.json"))
except (HTTPError, URLError, TimeoutError, ValueError) as exc:
    raise SystemExit(f"status request failed: {exc}") from None
~~~

预期输出 ok。分别试验缺失文件、停止服务和非法 JSON。HTTPError 是 URLError 的子类，可以先单独处理 HTTP 状态，再处理连接异常。读取第三方响应时也要限制体积。这里的 timeout 约束阻塞操作，不能当作整次下载的硬截止时间。
