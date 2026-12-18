## 为什么“在 macOS 跑通的脚本”上了 Linux 就崩溃？

跨平台脚本故障几乎集中在两个层面：一是 **Shell 解释器差异**（Debian/Ubuntu 的 `/bin/sh` 是极简 POSIX `dash`，Alpine 是 BusyBox `ash`，macOS 系统自带的 `/bin/bash` 则因 GPLv3 授权原因永远停留在 2007 年发布的 **Bash 3.2**）；二是 **用户态命令行工具族差异**（Linux 发行版通常搭载功能丰富的 GNU Coreutils/sed/awk/grep，而 macOS 与 FreeBSD 搭载的是历史更悠久、参数更克制的 BSD 工具集）。

### GNU（Linux）与 BSD（macOS）高频命令差异对照表

| 工具 / 能力 | GNU（常见 Linux 发行版） | BSD（macOS 默认工具） | 跨平台安全替代方案 |
| --- | --- | --- | --- |
| `sed` 原地修改 | `sed -i 's/a/b/g' file` | `sed -i '' 's/a/b/g' file`（无空串会建 `.s` 备份或报错） | 写临时文件 `sed 's/a/b/g' f > f.tmp && mv f.tmp f` |
| `date` 解析任意日期 | `date -d '2026-12-01' +%s` / `date -d '7 days ago'` | `date -j -f '%Y-%m-%d' '2026-12-01' +%s` / `date -v-7d` | 复杂日期运算改用 `python3` 或显式检测平台分派 |
| `stat` 获取文件大小/时间 | `stat -c '%s %Y' file` | `stat -f '%z %m' file` | 封装兼容辅助函数或使用 `wc -c < file` 获取字节数 |
| `readlink` 规范化路径 | `readlink -f path` | 旧版 macOS 不支持 `-f`（macOS 12.3+ 才支持） | 纯 Shell `cd -P -- "$(dirname -- "$p")" && pwd` |
| `grep` Perl 正则 | `grep -P '\d+'` | macOS `grep` 不支持 `-P`（Alpine BusyBox 也不支持） | 统一使用 POSIX 扩展正则 `grep -E '[0-9]+'` |
| `mktemp` 无参数创建 | `mktemp -d` 可省略模板 | 旧版 BSD `mktemp -d` 必须指定模板 | 统一带模板：`mktemp -d "${TMPDIR:-/tmp}/app.XXXXXX"` |
| `find` 根目录参数 | `find -name '*.log'` 可省略路径 | 必须显式给出起始路径 `find . -name '*.log'` | 永远显式写路径：`find . -name '*.log'` |
| `awk` 时间与扩展函数 | `gawk` 支持 `strftime()`、`gensub()`、三维数组 | macOS BSD `awk` 和 Debian `mawk` 缺少 `gensub()` 等 | 坚持 POSIX `awk` 子集，外部传入时间戳 `-v now=...` |
| `tar` 扩展属性噪音 | 标准打包 | macOS 默认写入 `._*` AppleDouble 隐藏文件 | 打包前设置 `COPYFILE_DISABLE=1` |

## POSIX `sh`、Bash 3.2 与 Bash 4/5 特性矩阵

在项目立项时，必须先明确脚本的目标运行环境基线，再决定使用哪一层特性集：

| 特性 | POSIX `sh`（`dash`/`ash`） | macOS Bash 3.2 | 现代 Bash 4.4 / 5.x |
| --- | --- | --- | --- |
| 条件语法 | 仅 `[ ... ]` 与 `case` | 支持 `[[ ... ]]`、`(( ... ))` | 支持 `[[ ... ]]`、`(( ... ))` |
| 数组与关联数组 | 无数组（仅 `$@`） | 仅索引数组，**无 `declare -A`** | 完整支持索引数组与关联数组 |
| `set -o pipefail` | 非 POSIX-2008（POSIX-2024 才纳入，`dash` 旧版不支持） | 支持 | 支持 |
| `mapfile` / `readarray` | 不支持 | 不支持 | 支持（4.0+；`-d ''` 需 4.4+） |
| 大小写展开 `${v,,}` `${v^^}` | 不支持 | 不支持 | 支持（4.0+） |
| `wait -n` 并发回收 | 不支持 | 不支持 | 支持（4.3+） |
| `local` 关键字 | 非严格 POSIX（但 `dash`/`ash` 普遍支持） | 支持 | 支持 |
| 进程替换 `< <(cmd)` | 不支持 | 支持 | 支持 |

如果你的脚本面向开发者本机运行（混合 macOS 与 Ubuntu/Fedora 笔记本），只有两条稳妥路线：
1. **写纯 POSIX `sh` 或兼容 Bash 3.2 的子集**：放弃 `declare -A`、`${v,,}`、`mapfile` 和 `wait -n`，换取在 macOS 裸机上开箱即用。
2. **显式声明 Bash 4+ 并在入口做版本门禁**：如果脚本高度依赖现代特性，在头部检测 `BASH_VERSINFO[0]`，不满足时给出清晰的升级提示，而不是运行到一半爆出晦涩语法错误。

```bash
#!/usr/bin/env bash
set -Eeuo pipefail

# 明确声明最低版本要求，避免在 macOS 默认 Bash 3.2 上出现难懂的运行时报错
if (( BASH_VERSINFO[0] < 4 )); then
  printf '错误: 此脚本需要 Bash 4.0+，当前版本为 %s。\n' "$BASH_VERSION" >&2
  printf 'macOS 用户请执行: brew install bash 并确保新版 bash 位于 PATH 前列。\n' >&2
  exit 1
fi
```

## 跨平台工具封装实战范式

针对 Linux 与 macOS 差异最频繁的文件路径解析、原地替换和文件元数据读取，不要在业务代码里到处写 `if [[ "$(uname)" == "Darwin" ]]`，而是统一收口到少量无副作用的底层辅助函数中：

```bash
#!/usr/bin/env sh
set -eu

# 1. 兼容所有 POSIX sh、Linux 与 macOS 的绝对路径解析（获取脚本真实目录）
resolve_script_dir() {
  target="$1"
  while [ -L "$target" ]; do
    dir="$(CDPATH='' cd -P -- "$(dirname -- "$target")" && pwd)"
    target="$(readlink -- "$target")"
    case "$target" in
      /*) ;;
      *)  target="${dir}/${target}" ;;
    esac
  done
  CDPATH='' cd -P -- "$(dirname -- "$target")" && pwd
}

# 2. 彻底摆脱 GNU/BSD sed -i 差异的安全原地替换函数
replace_in_file() {
  sed_expr="$1"
  file_path="$2"
  file_dir="$(dirname -- "$file_path")"
  tmp_file="$(mktemp "${file_dir}/.replace.XXXXXX")"

  if sed -e "$sed_expr" -- "$file_path" > "$tmp_file"; then
    mv -f -- "$tmp_file" "$file_path"
  else
    rm -f -- "$tmp_file"
    return 1
  fi
}

# 3. 兼容 GNU stat 与 BSD stat 获取文件修改时间（Unix 时间戳）
file_mtime_epoch() {
  path="$1"
  if stat -c '%Y' -- "$path" 2>/dev/null; then
    return 0
  elif stat -f '%m' -- "$path" 2>/dev/null; then
    return 0
  else
    printf '错误: 无法读取文件修改时间: %s\n' "$path" >&2
    return 1
  fi
}

SCRIPT_DIR="$(resolve_script_dir "$0")"
printf 'script_dir=%s\n' "$SCRIPT_DIR"
```

注意上例中 `CDPATH='' cd -P -- ...` 的细节：如果用户环境中设置了 `CDPATH`，单纯执行 `cd` 可能会把跳转后的路径额外打印到 stdout，污染命令替换结果！临时清空 `CDPATH=''` 是编写可移植路径解析函数的必备习惯。

## 用 `shellcheck` 与 `shfmt` 构建自动化兼容性防线

靠人眼排查 POSIX 兼容问题与引号疏漏几乎不可能做到零遗漏。现代 Shell 工程团队都会在本地提交钩子（Git Hook）和 CI 流水线中强制接入两把瑞士军刀：

- **`shellcheck`**：静态语义分析器，能精准识别 `#!/bin/sh` 中的 Bashism（如 `SC3010` 警告 `[[ ]]` 不兼容 POSIX）、未加引号的变量（`SC2086`）、`local` 吞掉返回码（`SC2155`）、管道子 Shell 修改变量（`SC2030`/`SC2031`）以及可疑的 `rm -rf` 模式。
- **`shfmt`**：类似 `gofmt` 的 Shell 格式化器，统一缩进、重定向空格和 `case` 风格，还能用 `-p` 校验纯 POSIX 语法解析。

```bash
# 1. 在 CI 中按严格级别扫描全部脚本（推荐以 warning 为门禁，可加 -o all 启用可选严格规则）
find scripts/ -type f -name '*.sh' -print0 \
  | xargs -0 shellcheck --severity=warning --external-sources

# 2. 对明确要求兼容 /bin/sh 的脚本，强制以 dash 模式和 POSIX 规则复检
shellcheck --shell=sh --severity=style scripts/entrypoint.sh
dash -n scripts/entrypoint.sh

# 3. 使用 shfmt 检查统一排版（2 空格缩进、case 分支缩进、二元操作符换行前置）
shfmt -d -i 2 -ci -bn scripts/
```

当确实有充分理由在某一行豁免特定告警（例如需要故意利用单词拆分或动态引入路径）时，务必采用**行级精确屏蔽并附带简短原因注释**，切勿全局关闭整类检查：

```bash
# shellcheck source=/dev/null
. "$CONFIG_FILE"
```
