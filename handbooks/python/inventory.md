## 为输出目录生成校验清单

先创建 sample 目录并放入几个普通文件。执行脚本后会在当前目录打印 JSON。将清单保存在 sample 外面，避免清单把自己也列进去。

~~~python
import hashlib
import json
from pathlib import Path

root = Path("sample")
if not root.is_dir():
    raise SystemExit("sample directory is missing")
entries = []
for path in sorted(root.iterdir(), key=lambda item: item.name):
    if path.is_symlink() or not path.is_file():
        continue
    digest = hashlib.sha256()
    size = 0
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(65536), b""):
            size += len(chunk)
            digest.update(chunk)
    entries.append({"file": path.name, "bytes": size, "sha256": digest.hexdigest()})
print(json.dumps(entries, ensure_ascii=False, indent=2))
~~~

## 核对输出

分别放入空文件和含中文文件名的文件，确认字节数与名称正确。修改一个文件再生成清单，应只有被修改的文件对应摘要变化。校验时比较受信副本中的摘要；程序读取期间应避免其他进程继续写入这些文件。
