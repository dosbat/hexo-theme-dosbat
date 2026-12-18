## 备份工程的铁律：未经恢复演练的备份等于没有备份

许多线上灾难并非源于“没做备份”，而是源于备份体系存在静默缺陷：压缩包在写到一半时因磁盘满被截断；`tar` 误用绝对路径导致恢复时覆盖了宿主机线上目录；跨机器恢复时因为用户名不同导致文件 UID/GID 错乱；或者旧备份从未清理反过来把磁盘打爆。

一套生产级归档脚本必须闭环涵盖四个环节：**安全打包** → **加密摘要清单（Manifest）** → **隔离目录恢复演练与差异核对** → **按留存策略安全轮转**。

## `tar` 关键安全参数与压缩算法选型

### `tar` 必知安全与保真选项

- **`-C "$parent_dir"` 切换基准目录并打包相对路径**：严禁直接 `tar -cf out.tar /srv/app`（虽然 GNU `tar` 默认会剥离前导 `/` 并发出告警，但显式使用 `-C /srv app` 既消除 stderr 告警，又能让解压结构清晰可控）。
- **`--numeric-owner`**：在归档元数据中记录数字 UID/GID 而非用户名/组名。当在灾难恢复环境或不同容器镜像中还原数据时，避免因为目标机没有同名用户而把权限误赋给错误的 UID。
- **`--acls` 与 `--xattrs`**（GNU tar）：保留 POSIX ACL 访问控制列表与扩展属性（如 SELinux 上下文、Linux capabilities），面向系统配置或应用数据目录尤为重要。
- **`--exclude` 与 `--exclude-caches`**：剔除 `*.tmp`、缓存目录、Unix socket 文件（`tar` 遇到 socket 会报忽略提示），保持归档精简且无噪音。
- **`--one-file-system`**：防止归档根目录或挂载点时意外把 `/proc`、`/sys` 或挂在子目录下的 NFS 共享盘一并打包进去。

### 压缩算法性能与压缩率对比

| 算法 | 典型扩展名 | 压缩速度 | 解压速度 | 压缩率 | 多核支持 | 生产推荐场景 |
| --- | --- | --- | --- | --- | --- | --- |
| `gzip` | `.tar.gz` | 中 | 快 | 中 | 单核（`pigz` 可多核） | 最高通用性，所有极简镜像与旧系统开箱即用 |
| `zstd` | `.tar.zst` | **极快** | **极快** | **高**（接近 xz） | 原生 `-T0` 自动全核 | **现代生产首选**：备份窗口短、恢复 RPO/RTO 最优 |
| `xz` | `.tar.xz` | 很慢（高内存） | 中 | 最高 | `-T0` 支持多核 | 冷数据长期归档、软件发行版分发，不适合高频在线备份 |
| `bzip2` | `.tar.bz2` | 慢 | 慢 | 中高 | 单核（`pbzip2`） | 历史遗留，新项目已被 `zstd` 全面取代 |

## 生产级全链路脚本：归档、SHA-256 清单、隔离恢复演练与轮转

下面这份脚本实现了完整的“打包 + 生成清单 + 沙箱解压核对 + 留存轮转”流程，自动优先使用多线程 `zstd`，在未安装 `zstd` 的宿主机上平滑降级到 `gzip`：

```bash
#!/usr/bin/env bash
set -Eeuo pipefail

export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
export LC_ALL=C
umask 027

readonly SOURCE_DIR="${1:?用法: $0 <source_dir> <backup_root> [keep_count]}"
readonly BACKUP_ROOT="${2:?用法: $0 <source_dir> <backup_root> [keep_count]}"
readonly KEEP_COUNT="${3:-7}"

if [[ ! -d "$SOURCE_DIR" ]]; then
  printf '[ERROR] 源目录不存在: %s\n' "$SOURCE_DIR" >&2
  exit 2
fi

if [[ ! "$KEEP_COUNT" =~ ^[1-9][0-9]*$ ]]; then
  printf '[ERROR] keep_count 必须为正整数: %s\n' "$KEEP_COUNT" >&2
  exit 2
fi

readonly SRC_ABS="$(CDPATH='' cd -P -- "$SOURCE_DIR" && pwd)"
readonly SRC_PARENT="$(dirname -- "$SRC_ABS")"
readonly SRC_NAME="$(basename -- "$SRC_ABS")"
readonly RUN_TS="$(date -u '+%Y%m%dT%H%M%SZ')"

VERIFY_DIR=""
STAGE_ARCHIVE=""

log() {
  local level="$1"; shift
  printf '%s [%s] %s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$level" "$*" >&2
}

cleanup() {
  local rc=$?
  set +e
  [[ -n "$VERIFY_DIR" && -d "$VERIFY_DIR" ]] && rm -rf -- "$VERIFY_DIR"
  [[ -n "$STAGE_ARCHIVE" && -f "$STAGE_ARCHIVE" ]] && rm -f -- "$STAGE_ARCHIVE"
  exit "$rc"
}
trap cleanup EXIT
trap 'log ERROR "第 ${LINENO} 行执行失败: ${BASH_COMMAND}"' ERR

mkdir -p -- "$BACKUP_ROOT"

# 1. 自动选择最优压缩引擎（优先 zstd 多核，其次 gzip）
if command -v zstd >/dev/null 2>&1; then
  COMP_EXT="tar.zst"
  COMP_CMD=(zstd -T0 -6 --quiet)
  DECOMP_CMD=(zstd -dc --quiet)
else
  COMP_EXT="tar.gz"
  COMP_CMD=(gzip -6)
  DECOMP_CMD=(gzip -dc)
fi

readonly ARCHIVE_NAME="${SRC_NAME}-${RUN_TS}.${COMP_EXT}"
readonly ARCHIVE_PATH="${BACKUP_ROOT}/${ARCHIVE_NAME}"
readonly MANIFEST_PATH="${ARCHIVE_PATH}.sha256"
readonly FILELIST_PATH="${ARCHIVE_PATH}.list"

STAGE_ARCHIVE="$(mktemp "${BACKUP_ROOT}/.${ARCHIVE_NAME}.stage.XXXXXX")"

# 2. 安全归档（显式数组传参，排除临时与缓存文件）
tar_args=(
  --create
  --numeric-owner
  --one-file-system
  --exclude='*.tmp'
  --exclude='*.swp'
  --exclude='.git/objects/pack/*.tmp'
  -C "$SRC_PARENT"
)

# 仅在 GNU tar 上启用 ACL/XATTR 保留（保持跨平台稳健）
if tar --version 2>/dev/null | grep -qi 'GNU tar'; then
  tar_args+=(--acls --xattrs)
fi

log INFO "开始归档 ${SRC_ABS} -> ${ARCHIVE_PATH} (压缩引擎: ${COMP_CMD[0]})"
tar "${tar_args[@]}" -- "$SRC_NAME" | "${COMP_CMD[@]}" > "$STAGE_ARCHIVE"

# 原子落盘归档包，防止半成品进入备份目录
mv -f -- "$STAGE_ARCHIVE" "$ARCHIVE_PATH"
STAGE_ARCHIVE=""

# 3. 生成 SHA-256 校验清单与内部成员列表（使用相对文件名方便异地验证）
(
  cd -- "$BACKUP_ROOT"
  sha256sum -- "$ARCHIVE_NAME" > "${ARCHIVE_NAME}.sha256"
)
"${DECOMP_CMD[@]}" "$ARCHIVE_PATH" | tar --list -f - > "$FILELIST_PATH"

log INFO "已生成校验清单: $MANIFEST_PATH (共 $(wc -l < "$FILELIST_PATH") 个归档条目)"

# 4. 隔离目录恢复演练：验证摘要 -> 沙箱解压 -> 与源目录做内容 diff 核对
log INFO "开始执行自动化恢复演练..."
(
  cd -- "$BACKUP_ROOT"
  sha256sum --check --status -- "${ARCHIVE_NAME}.sha256"
)

VERIFY_DIR="$(mktemp -d "${TMPDIR:-/tmp}/restore-drill.XXXXXX")"
"${DECOMP_CMD[@]}" "$ARCHIVE_PATH" | tar --extract --numeric-owner -C "$VERIFY_DIR" -f -

# 对比源目录与恢复目录的内容一致性（排除打包时主动剔除的 *.tmp）
if ! diff -rq --exclude='*.tmp' --exclude='*.swp' -- "$SRC_ABS" "${VERIFY_DIR}/${SRC_NAME}"; then
  log ERROR "恢复演练内容比对不一致！请立即检查归档完整性或源目录并发写入情况"
  exit 1
fi

log INFO "恢复演练验证通过：摘要匹配且目录内容完全一致"

# 5. 安全留存轮转：按时间戳倒序保留最新 KEEP_COUNT 份归档及其伴随清单
# 注意：必须在演练全部成功之后才执行旧备份清理，防止新备份失败又删掉旧备份！
mapfile -t all_archives < <(
  find "$BACKUP_ROOT" -maxdepth 1 -type f \
    \( -name "${SRC_NAME}-*.tar.zst" -o -name "${SRC_NAME}-*.tar.gz" \) \
    -printf '%f\n' | LC_ALL=C sort -r
)

total_found="${#all_archives[@]}"
if (( total_found > KEEP_COUNT )); then
  for (( i = KEEP_COUNT; i < total_found; i++ )); do
    old_file="${BACKUP_ROOT}/${all_archives[$i]}"
    log INFO "清理过期归档及清单: ${all_archives[$i]}"
    rm -f -- "$old_file" "${old_file}.sha256" "${old_file}.list"
  done
fi

log INFO "归档与恢复演练任务全部完成"
```

## 生产排障与防坑要点

1. **源目录在打包期间发生动态写入（`file changed as we read it`）**：GNU `tar` 在归档活跃日志或运行中的数据库文件时，若发现文件大小在读取途中改变，会以退出码 **`1`**（警告）退出——在 `set -e` 下直接导致备份任务失败。对数据库绝对不能靠 `tar` 直接拷贝数据目录（应使用 `pg_dump` / `mysqldump` / LVM 或 ZFS 只读快照）；对纯静态日志目录，若确认容忍日志追加，则需显式检查 `tar` 退出码并在可控范围内使用 `--warning=no-file-changed`（仍建议先做硬链接或快照再归档）。
2. **严防“归档炸弹”与路径穿越（Zip Slip / Tar Slip）**：在恢复来自外部或不可信来源的归档包之前，务必先用 `tar -tzf archive.tar.gz` 检查成员路径是否包含绝对路径 `/...` 或上级跳转 `../`，并在空临时目录中解压审阅后再受控移入目标目录。
3. **清理顺序红线**：永远遵守“**先完成新备份与恢复核验，最后才删旧备份**”。如果在脚本开头先清理旧文件再打包，一旦新打包因磁盘或网络异常中途失败，整个备份历史就会瞬间清零。
