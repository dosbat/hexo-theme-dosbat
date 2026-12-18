## 索引数组：边界保留与动态命令构建的唯一正解

在生产 Shell 脚本里，最容易引发安全漏洞（命令注入）和空白符灾难的写法，就是用普通字符串拼接命令行参数，或者企图靠 `eval` 来“修复”引号问题。**Bash 索引数组（Indexed Array）是动态组装命令参数的唯一安全手段**，因为数组的每个元素在内存中严格保持独立边界，展开 `"${arr[@]}"` 时既不会触发 `IFS` 分词，也不会触发 `*` 通配。

### 数组基础语法与核心操作速查

| 操作 | 写法 | 说明与注意事项 |
| --- | --- | --- |
| 初始化 | `arr=("a b" "c*" "d")` | 每个词元独立存储，空格与 `*` 完整保留 |
| 安全展开全部元素 | `"${arr[@]}"` | 展开为多个独立引用词元，**必须加双引号** |
| 拼接为单个字符串 | `"${arr[*]}"` | 使用 `IFS` 首字符连接为单个词，仅适合日志展示 |
| 获取元素个数 | `${#arr[@]}` | 获取第 `i` 个元素的字符串长度则是 `${#arr[i]}` |
| 获取全部有效索引 | `"${!arr[@]}"` | 稀疏数组（执行 `unset 'arr[1]'` 后）遍历必须使用索引遍历 |
| 追加元素 | `arr+=("new item")` | 注意必须是 `+=()`，漏写括号会拼接到 `arr[0]` 字符串末尾！ |
| 切片（Offset/Length） | `"${arr[@]:1:2}"` | 从索引 1 起取 2 个元素（对稀疏数组按现存元素位置计） |
| 删除单个元素 | `unset 'arr[2]'` | 给键名加引号防止 `[2]` 触发当前目录文件名通配 |

看看用数组替代字符串拼接来动态构建 `rsync` 或 `curl` 命令有多干净安全：

```bash
#!/usr/bin/env bash
set -Eeuo pipefail

src_dir="/srv/data/daily reports"
dst_host="backup@10.0.1.20:/mnt/archive"
excludes=("node_modules" "*.tmp" "cache dir/*")
dry_run=1

# 使用数组逐项追加参数，每个元素天然隔离空白与通配符
rsync_cmd=(
  rsync
  --archive
  --compress
  --delete
  --human-readable
)

if (( dry_run == 1 )); then
  rsync_cmd+=(--dry-run --itemize-changes)
fi

for pattern in "${excludes[@]}"; do
  rsync_cmd+=(--exclude="$pattern")
done

rsync_cmd+=(-- "$src_dir/" "$dst_host")

# 调试打印时使用 printf '%q' 输出可直接复制复现的精准转义命令
printf '[DEBUG] 执行命令:' >&2
printf ' %q' "${rsync_cmd[@]}" >&2
printf '\n' >&2

# 直接执行数组（零 eval、零分词风险）
# "${rsync_cmd[@]}"
```

在兼容较老的 Bash 4.3（如部分旧版容器）且开启 `set -u` 时，展开一个空数组 `"${empty_arr[@]}"` 会触发 `unbound variable` 错误。若脚本需要兼容 Bash 4.3 及以下版本，可采用防护写法 `${empty_arr[@]+"${empty_arr[@]}"}`（Bash 4.4+ 已修复此问题，可直接写 `"${empty_arr[@]}"`）。

## 关联数组（`declare -A`）与 `mapfile` 高效读入

从 Bash 4.0 开始，Bash 原生支持哈希映射结构的**关联数组（Associative Array）**，非常适合在日志聚合、配置映射、状态去重和主机清单管理中替代频繁的 `grep` 文件查找（注意：macOS 默认自带的 `/bin/bash` 为 3.2，不支持 `declare -A`，需使用 Homebrew Bash 5+）。

使用关联数组有两条铁律：

1. **必须先显式声明 `declare -A map`**（在函数内用 `local -A map`），否则 Bash 会默认把它当成索引数组，把字符串键名按算术表达式求值为 `0`，导致所有写入全部覆盖在索引 `0` 上！
2. **判断键是否存在**，应使用 `[[ -v "map[$key]" ]]`（Bash 4.2+）或 `[[ -n "${map[$key]+x}" ]]`，而不是直接 `[[ -n "${map[$key]}" ]]`（后者在 `set -u` 下读取不存在的键会报错，且无法区分“键不存在”与“键值为空字符串”）。

配合 Bash 4+ 的 `mapfile`（别名 `readarray`），还可以将命令输出或多行文件一次性安全读入索引数组，省去手写 `while read` 循环：

```bash
#!/usr/bin/env bash
set -Eeuo pipefail

# 使用 mapfile -t 按行读入并自动剥离行尾换行符（Bash 4.4+ 还支持 -d '' 配合 NUL 分隔符）
mapfile -t services <<'EOF'
api-gateway:8080
auth-service:8081
billing-worker:9090
EOF

declare -A service_ports=()

for entry in "${services[@]}"; do
  name="${entry%%:*}"
  port="${entry#*:}"
  service_ports["$name"]="$port"
done

# 安全检查键存在性（兼容空值与 set -u）
lookup="auth-service"
if [[ -n "${service_ports[$lookup]+x}" ]]; then
  printf '服务 %s 监听端口: %s\n' "$lookup" "${service_ports[$lookup]}"
fi

# 遍历所有键值对（注意哈希表遍历顺序是不确定的，如需稳定输出可配合 sort）
for svc in "${!service_ports[@]}"; do
  printf '  %-16s -> %s\n' "$svc" "${service_ports[$svc]}"
done | LC_ALL=C sort
```

## 模式匹配：`extglob` 通配与 `[[ =~ ]]` 正则提取

Bash 提供两套内置字符串匹配引擎，分别适用于不同复杂度的文本解析：

### 1. 扩展通配符（`extglob`）

默认通配只支持 `*`、`?`、`[...]`；开启 `shopt -s extglob` 后，在 `case`、`[[ == ]]` 以及参数展开 `${var//pat/rep}` 中可以使用类似正则量词的五种模式：`?(pat)`（0 或 1 次）、`*(pat)`（0 或多次）、`+(pat)`（1 或多次）、`@(pat1|pat2)`（精确匹配其一）、`!(pat)`（反向排除匹配）。它比调用外部 `sed` 轻快得多，例如一行去除变量首尾全部空白：

```bash
shopt -s extglob
trim() {
  local s="$1"
  s="${s##+([[:space:]])}"
  s="${s%%+([[:space:]])}"
  printf '%s\n' "$s"
}
```

### 2. 扩展正则表达式（ERE）与 `BASH_REMATCH`

在 `[[ "$str" =~ $regex ]]` 中，Bash 使用系统底层 POSIX ERE（Extended Regular Expression）引擎进行匹配，并将整串匹配结果与各个括号捕获组依次填入只读数组 `BASH_REMATCH`（`${BASH_REMATCH[0]}` 为完整匹配，`${BASH_REMATCH[1]}` 为第一个分组，以此类推）。

**实战中最常踩的坑：绝不能把 `=~` 右侧的正则表达式用引号括起来！** 从 Bash 3.2 起，给 `=~` 右侧加上双引号或单引号会强制将其降级为普通字面字符串比较，导致 `^`、`$`、`[0-9]+` 全部失效。更推荐的跨版本标准写法是**先把正则存进独立变量，再在 `=~` 右侧不加引号引用该变量**：

```bash
#!/usr/bin/env bash
set -Eeuo pipefail

# 语义化版本号解析：支持 v1.2.3-rc.1+build.45
semver_re='^v?([0-9]+)\.([0-9]+)\.([0-9]+)(-([0-9A-Za-z.-]+))?(\+([0-9A-Za-z.-]+))?$'

parse_semver() {
  local raw="$1"

  # 关键：右侧 $semver_re 不加双引号！左侧 "$raw" 照常加双引号
  if [[ "$raw" =~ $semver_re ]]; then
    local major="${BASH_REMATCH[1]}"
    local minor="${BASH_REMATCH[2]}"
    local patch="${BASH_REMATCH[3]}"
    local prerelease="${BASH_REMATCH[5]:-}"
    local build_meta="${BASH_REMATCH[7]:-}"
    printf 'major=%s minor=%s patch=%s pre=%s build=%s\n' \
      "$major" "$minor" "$patch" "${prerelease:-none}" "${build_meta:-none}"
  else
    printf '非法版本号格式: %s\n' "$raw" >&2
    return 1
  fi
}

parse_semver "v2.14.0-beta.2+20261218"
```

使用 `[[ =~ ]]` 还有两个跨平台注意事项：第一，POSIX ERE **不支持** Perl 风格简写 `\d`、`\s`、`\w` 或非贪婪量词 `.*?`，请统一使用 POSIX 字符类 `[0-9]`、`[[:space:]]`、`[[:alnum:]_]`；第二，不同系统的字符范围 `[a-z]` 会受 `LC_COLLATE` 区域设置影响（在某些 UTF-8 locale 下甚至会匹配大写字母！），因此涉及字符范围匹配时务必设置 `LC_ALL=C` 或改用标准字符类 `[[:lower:]]`。
