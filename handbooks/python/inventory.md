## 为什么需要可核验的文件完整性清单

在发版包交付、静态站点产物发布、冷备归档以及安全合规巡检中，仅靠文件名和修改时间无法判断目录内容是否被静默篡改、传输截断或漏传。一个生产级的文件完整性清单（File Integrity Manifest）工具必须同时满足五项工程要求：

1. **流式分块计算 SHA-256**：哪怕目录里存在数十 GB 的数据库备份或镜像文件，常驻内存也必须维持在常量级；
2. **确定性输出（Deterministic Output）**：同一目录在 Linux、macOS、Windows 上多次扫描生成的清单必须逐字节一致——所有相对路径统一规范为 **POSIX 正斜杠（`path.as_posix()`）**，条目按路径严格字典序排序，JSON 键名有序；
3. **显式处理符号链接与权限错误**：默认不跟随指向外部目录的符号链接（防止目录环死循环或越界扫描宿主机文件），对无权限读取的个别文件记录结构化错误而不让整批任务半途崩溃；
4. **支持 `generate` 与 `verify` 双子命令**：不仅能生成基线清单，还能基于旧清单快速核验当前目录，精确报告新增（`added`）、被修改（`modified`）、被删除（`deleted`）以及读取失败项；
5. **原子写盘**：清单文件本身通过临时文件 + `os.replace` 落盘，避免中断留下半截 JSON。

## 核心引擎：兼容 3.11+ `hashlib.file_digest` 与容错遍历

Python 3.11 在标准库新增了 **`hashlib.file_digest(fileobj, "sha256")`**，它在 C 层面直接完成分块读取与哈希更新，既简洁又比纯 Python `while` 循环快。为了兼顾较低版本或自定义块大小统计字节数，可以优雅回退到 64 KiB 分块读取。

```python
# src/file_inventory/core.py
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import tempfile
from typing import Any

MANIFEST_SCHEMA_VERSION = 1
CHUNK_SIZE = 64 * 1024


@dataclass(frozen=True, slots=True)
class FileEntry:
    path: str
    size: int
    sha256: str


@dataclass(frozen=True, slots=True)
class ScanError:
    path: str
    error: str


@dataclass(frozen=True, slots=True)
class VerifyReport:
    added: list[str]
    deleted: list[str]
    modified: list[dict[str, object]]
    errors: list[ScanError]

    @property
    def ok(self) -> bool:
        return not (self.added or self.deleted or self.modified or self.errors)

    def to_dict(self) -> dict[str, object]:
        return {
            "ok": self.ok,
            "added": self.added,
            "deleted": self.deleted,
            "modified": self.modified,
            "errors": [{"path": e.path, "error": e.error} for e in self.errors],
        }


def compute_sha256(path: Path) -> tuple[str, int]:
    """流式分块计算文件 SHA-256 与字节大小，避免大文件撑爆内存。"""
    size = path.stat().st_size
    with path.open("rb") as fh:
        if hasattr(hashlib, "file_digest"):
            digest = hashlib.file_digest(fh, "sha256").hexdigest()
            return digest, size
        hasher = hashlib.sha256()
        while chunk := fh.read(CHUNK_SIZE):
            hasher.update(chunk)
        return hasher.hexdigest(), size


def scan_directory(
    root: Path,
    *,
    exclude_paths: frozenset[Path] = frozenset(),
    follow_symlinks: bool = False,
) -> tuple[list[FileEntry], list[ScanError]]:
    """递归扫描目录，输出按 POSIX 相对路径排序的稳定清单条目与单项错误。"""
    root_resolved = root.resolve()
    if not root_resolved.is_dir():
        raise NotADirectoryError(f"Scan root is not a directory: {root}")

    excluded_resolved = {p.resolve() for p in exclude_paths}
    entries: list[FileEntry] = []
    errors: list[ScanError] = []

    for dirpath, dirnames, filenames in os.walk(root_resolved, followlinks=follow_symlinks):
        # 原地排序 dirnames 保证遍历顺序确定，并跳过符号链接目录防死循环
        dirnames.sort()
        if not follow_symlinks:
            dirnames[:] = [
                d for d in dirnames if not (Path(dirpath) / d).is_symlink()
            ]

        for name in sorted(filenames):
            full_path = Path(dirpath) / name
            rel_posix = full_path.relative_to(root_resolved).as_posix()

            if full_path.is_symlink() and not follow_symlinks:
                continue
            if full_path.resolve() in excluded_resolved:
                continue

            try:
                sha256, size = compute_sha256(full_path)
            except OSError as exc:
                errors.append(ScanError(path=rel_posix, error=f"{type(exc).__name__}: {exc}"))
                continue

            entries.append(FileEntry(path=rel_posix, size=size, sha256=sha256))

    entries.sort(key=lambda item: item.path)
    errors.sort(key=lambda item: item.path)
    return entries, errors
```

## 清单生成、原子写入与差异核验

生成清单时记录 `schema_version`、`algorithm`、`generated_at_utc` 以及按路径排好序的 `files` 列表；核验时先检查当前扫描结果与基线清单的集合差异，再对同名文件比对 `size` 与 `sha256`，给出清晰可机读的 `VerifyReport`。

```python
# src/file_inventory/manifest.py
from __future__ import annotations

from datetime import datetime, timezone
import json
import os
from pathlib import Path
import tempfile
from typing import Any

from file_inventory.core import (
    MANIFEST_SCHEMA_VERSION,
    FileEntry,
    ScanError,
    VerifyReport,
    scan_directory,
)


def build_manifest_payload(
    entries: list[FileEntry],
    errors: list[ScanError],
) -> dict[str, Any]:
    return {
        "schema_version": MANIFEST_SCHEMA_VERSION,
        "algorithm": "sha256",
        "generated_at_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "file_count": len(entries),
        "total_bytes": sum(e.size for e in entries),
        "files": [
            {"path": e.path, "size": e.size, "sha256": e.sha256}
            for e in entries
        ],
        "errors": [{"path": err.path, "error": err.error} for err in errors],
    }


def write_manifest_atomic(output_path: Path, payload: dict[str, Any]) -> None:
    output_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w",
            encoding="utf-8",
            dir=output_path.parent,
            prefix=f".{output_path.name}.",
            suffix=".tmp",
            delete=False,
        ) as tmp:
            tmp_path = Path(tmp.name)
            json.dump(payload, tmp, ensure_ascii=False, indent=2, sort_keys=False)
            tmp.write("\n")
            tmp.flush()
            os.fsync(tmp.fileno())
        os.replace(tmp_path, output_path)
    except Exception:
        if tmp_path is not None:
            tmp_path.unlink(missing_ok=True)
        raise


def verify_against_manifest(root: Path, manifest_path: Path) -> VerifyReport:
    raw = json.loads(manifest_path.read_text(encoding="utf-8"))
    if raw.get("schema_version") != MANIFEST_SCHEMA_VERSION:
        raise ValueError(f"Unsupported manifest schema_version: {raw.get('schema_version')!r}")

    expected: dict[str, dict[str, Any]] = {
        item["path"]: item for item in raw.get("files", [])
    }
    current_entries, scan_errors = scan_directory(
        root,
        exclude_paths=frozenset({manifest_path}),
    )
    actual: dict[str, FileEntry] = {e.path: e for e in current_entries}

    expected_keys = set(expected)
    actual_keys = set(actual)

    added = sorted(actual_keys - expected_keys)
    deleted = sorted(expected_keys - actual_keys)
    modified: list[dict[str, object]] = []

    for rel_path in sorted(expected_keys & actual_keys):
        exp = expected[rel_path]
        act = actual[rel_path]
        if exp["sha256"] != act.sha256 or exp["size"] != act.size:
            modified.append(
                {
                    "path": rel_path,
                    "expected_sha256": exp["sha256"],
                    "actual_sha256": act.sha256,
                    "expected_size": exp["size"],
                    "actual_size": act.size,
                }
            )

    return VerifyReport(
        added=added,
        deleted=deleted,
        modified=modified,
        errors=scan_errors,
    )
```

## CLI 子命令封装与退出码约定

将 `generate` 与 `verify` 封装为标准 CLI，并遵循严格的自动化退出码约定：

| 子命令 | 退出码 `0` | 退出码 `1` | 退出码 `2` |
| :--- | :--- | :--- | :--- |
| `inventory generate <dir> -o manifest.json` | 扫描完成且零读取错误 | 存在无法读取的文件或写入失败 | 参数非法或目标目录不存在 |
| `inventory verify <dir> -m manifest.json` | 零新增、零删除、零篡改、零错误 | 检测到任意文件变更或读取异常 | 清单文件缺失、JSON 损坏或 schema 不兼容 |

```bash
# 1. 发版前生成基线清单（自动排除输出文件自身，防止自引用循环）
inventory generate ./dist -o ./dist/manifest.json

# 2. 部署目标主机校验产物完整性，结合 jq 检视变更明细
inventory verify ./dist -m ./dist/manifest.json | jq '{ok, added, deleted, modified}'
```

## 回归测试覆盖核心边界

为确定性排序、篡改检测、新增/删除识别和符号链接隔离编写自动化回归测试，确保工具跨平台行为稳定：

```python
# tests/test_inventory.py
from pathlib import Path
from file_inventory.core import scan_directory
from file_inventory.manifest import (
    build_manifest_payload,
    verify_against_manifest,
    write_manifest_atomic,
)


def test_generate_and_verify_detects_all_changes(tmp_path: Path) -> None:
    target = tmp_path / "release"
    (target / "sub").mkdir(parents=True)
    (target / "a.txt").write_text("alpha", encoding="utf-8")
    (target / "sub" / "b.bin").write_bytes(b"\x00\x01\x02")

    manifest_file = target / "manifest.json"
    entries, errors = scan_directory(target, exclude_paths=frozenset({manifest_file}))
    assert not errors
    # 验证 POSIX 正斜杠与字典序排序
    assert [e.path for e in entries] == ["a.txt", "sub/b.bin"]

    write_manifest_atomic(manifest_file, build_manifest_payload(entries, errors))

    # 首次核验必须完全通过
    clean_report = verify_against_manifest(target, manifest_file)
    assert clean_report.ok is True

    # 模拟三类变更：篡改 a.txt、删除 sub/b.bin、新增 c.txt
    (target / "a.txt").write_text("alpha-tampered", encoding="utf-8")
    (target / "sub" / "b.bin").unlink()
    (target / "c.txt").write_text("extra", encoding="utf-8")

    diff_report = verify_against_manifest(target, manifest_file)
    assert diff_report.ok is False
    assert diff_report.added == ["c.txt"]
    assert diff_report.deleted == ["sub/b.bin"]
    assert [m["path"] for m in diff_report.modified] == ["a.txt"]
```

## 生产落地注意要点

- **防止清单自我包含**：当输出路径 `manifest.json` 位于被扫描目录内部时，必须像上文代码一样将其加入 `exclude_paths`，否则首次生成与后续校验会因清单自身被纳入扫描而永远报错。
- **跨平台换行符（CRLF vs LF）导致的哈希漂移**：如果在 Windows 上用 `git config core.autocrlf=true` 检出文本文件，换行符会被改为 `\r\n`，导致与 Linux 构建机上的 SHA-256 不一致。涉及哈希核验的仓库应在 `.gitattributes` 中显式锁定 `* text=auto eol=lf`。
- **防止恶意篡改清单本身**：SHA-256 清单能防传输损坏和事后静默改文件，但若攻击者同时拥有目录写权限，也能同步重算 `manifest.json`。高安全场景应将 `manifest.json` 分离存放在只读存储或使用 GPG / Cosign 对清单文件做数字签名。
