## Bash 命令展开 7 步流水线

Shell 并非像传统编译型语言那样先做抽象语法树再求值，而是以“文本词元（Word）”为核心，按严格固定的顺序对命令行执行多阶段文本展开。生产脚本中绝大多数诡异 Bug——包含空格的文件名被拆成两半、变量里的 `*` 把当前目录所有文件塞进了命令参数、单引号里的 `$VAR` 没生效——根源都在于不了解展开顺序。

![Bash 命令展开 7 步流水线与引号规则](/manual-assets/diagrams/shell-expansion-order.svg)

Bash 处理每个词元时，严格遵循以下 7 步展开流水线（按先后顺序）：

1. **花括号展开（Brace Expansion）**：最先发生，且不依赖文件系统是否存在对应文件。例如 `mkdir -p app/{bin,lib,log}` 会生成三个词元，`{01..05}` 生成零填充序列。因为花括号展开早于变量展开，所以 `{1..$n}` 无法按预期工作，必须改用 `seq` 或 C 风格 `for ((i=1; i<=n; i++))`。
2. **波浪号展开（Tilde Expansion）**：位于词首且未被引号包裹的 `~` 展开为 `$HOME`，`~user` 展开为指定用户家目录。一旦加上引号（`"~/logs"`），波浪号将退化为普通字符 `~`，因此路径拼接应优先使用 `"$HOME/logs"`。
3. **参数与变量展开（Parameter & Variable Expansion）**：解析 `$var`、`${var}`、`${var:-default}` 等表达式。与第 4、5 步处于同一扫描层级，按从左到右顺序依次完成。
4. **命令替换（Command Substitution）**：执行 `$(command)` 并在子 Shell 中捕获其标准输出，同时自动剥离**末尾所有连续换行符**（注意：文件末尾的换行符丢失可能影响精确文本处理）。永远使用 `$(...)` 替代陈旧的反引号 `` `...` ``，前者支持清晰嵌套且转义规则直观。
5. **算术展开（Arithmetic Expansion）**：求值 `$(( expression ))` 中的整数运算。内部变量无需加 `$` 前缀，且支持 C 风格运算符与三元表达式。
6. **分词（Word Splitting）与路径名展开（Pathname Expansion / Globbing）**：**仅针对第 3–5 步中未被双引号包裹的结果生效**。Shell 先按 `IFS`（默认空格、制表符、换行符）将结果切分为多个词元，再把每个词元中的 `*`、`?`、`[...]` 匹配为当前文件系统中的路径列表。
7. **引号去除（Quote Removal）**：最后一步，剥离源码中原有的反斜杠、单引号和双引号字符（但保留由变量展开产出的引号字符本身）。

## 引号语义与未加引号引发的生产事故

Shell 中有四种引用机制，各自对应不同的转义和展开控制边界：

| 引用形式 | 变量/命令展开 | 分词与通配 | 反斜杠转义 | 典型用途 |
| --- | --- | --- | --- | --- |
| 不加引号 `foo` | 是 | 是（危险源头） | 转义任意单字符 | 仅用于显式需要路径通配（如 `*.log`）或关键字 |
| 双引号 `"..."` | 是（`$var`、`$(...)`、`$((...))`） | **否**（核心保护） | 仅转义 `$` `` ` `` `"` `\` 和换行 | 几乎所有变量引用、文件路径、命令参数默认写法 |
| 单引号 `'...'` | 否 | 否 | 否（单引号内无法再包含单引号） | 正则表达式、`awk`/`sed` 程序体、固定字面量、JSON 片段 |
| ANSI-C 引号 `$'...'` | 否 | 否 | 解析 `\n` `\t` `\r` `\'` `\xHH` `\uHHHH` | 设置 `IFS=$'\n\t'`、构造控制字符或包含单引号的字面量 |

看看未加双引号在生产环境里如何制造破坏性事故：

```bash
#!/usr/bin/env bash
set -Eeuo pipefail

# 场景 1：目录名包含空格，未加引号导致拆成两个参数
backup_dir="/srv/backup/daily report"
# 错误写法：mkdir -p $backup_dir  -> 实际创建 /srv/backup/daily 与 ./report 两个目录！
mkdir -p -- "$backup_dir"

# 场景 2：变量内容包含通配符 *，未加引号触发路径名展开
filter="*.conf"
# 错误写法：printf '%s\n' $filter -> 如果当前目录有 a.conf b.conf，会展开为文件名！
printf '当前过滤模式: %s\n' "$filter"

# 场景 3：路径以短横线开头，被命令误认为选项参数
weird_file="-rf"
# 使用 -- 明确终止选项解析，确保后续参数一律视为位置参数
rm -f -- "$weird_file"
```

很多开发者习惯写 `echo $var` 来查看变量值，但这同样会触发分词和通配：连续多个空格会被压缩成一个空格，`*` 会被替换成当前目录文件列表，而如果 `$var` 恰好是 `-n` 或 `-e`，`echo` 还会把它当作自身选项吞掉。在脚本中向标准输出打印变量内容，统一改用 `printf '%s\n' "$var"` 是更可靠的工程习惯。

## 参数展开速查表与零子进程文本处理

Bash 内置的参数展开（Parameter Expansion）在当前进程内存中直接完成字符串截取、替换和默认值回退，无需 `fork` 外部 `sed`、`awk`、`cut` 或 `basename` 进程。在循环处理数万行数据时，使用内置参数展开通常能带来一个数量级以上的性能提升。

| 表达式 | 语义说明 | 当 `v` 未定义时 | 当 `v=""`（已定义为空）时 | 典型工程场景 |
| --- | --- | --- | --- | --- |
| `${v:-def}` | 未定义或为空则返回 `def` | `def` | `def` | 读取带默认值的可选环境变量 |
| `${v-def}` | 仅未定义时返回 `def` | `def` | `""` | 区分“用户显式传空”与“未传” |
| `${v:=def}` | 未定义或为空时赋值并返回 `def` | 赋值并返回 `def` | 赋值并返回 `def` | 初始化配置变量 |
| `${v:?msg}` | 未定义或为空时打印 `msg` 并退出脚本 | 报错退出 | 报错退出 | 强校验关键环境变量、防止 `rm -rf /` |
| `${v:+alt}` | 已定义且非空时返回 `alt`，否则空 | `""` | `""` | 有条件拼接附加选项 |
| `${#v}` | 字符串长度（字符数，受 `LC_CTYPE` 影响） | `0`（`-u` 报错） | `0` | 校验令牌长度、截断判断 |
| `${v#pat}` | 从**左侧**删除**最短**匹配 `pat` | — | `""` | 去除路径前缀、剥离协议头 |
| `${v##pat}` | 从**左侧**删除**最长**匹配 `pat` | — | `""` | 替代 `basename`（`${path##*/}`） |
| `${v%pat}` | 从**右侧**删除**最短**匹配 `pat` | — | `""` | 去除最后一个扩展名（`${file%.tar.gz}`） |
| `${v%%pat}` | 从**右侧**删除**最长**匹配 `pat` | — | `""` | 替代 `dirname` 雏形、去除全部后缀 |
| `${v/pat/rep}` | 替换第一个匹配的 `pat` 为 `rep` | — | `""` | 局部路径替换 |
| `${v//pat/rep}` | 替换**全部**匹配的 `pat` 为 `rep` | — | `""` | 清洗非法字符、批量分隔符转换 |
| `${v:off:len}` | 按偏移 `off`（0 起始）截取长度 `len` | — | `""` | 提取日期前缀、截取 Git 短哈希 |
| `${v,,}` / `${v^^}` | 全转小写 / 全转大写（Bash 4.0+） | — | `""` | 环境变量大小写归一化 |

记忆 `#` 和 `%` 的一个小技巧：在标准美式键盘上，`#` 位于 `$` 左侧（匹配前缀），`%` 位于 `$` 右侧（匹配后缀）；单符号表示非贪婪（最短匹配），双符号表示贪婪（最长匹配）。

下面是一个完全不派生外部子进程的路径与配置解析实战示例：

```bash
#!/usr/bin/env bash
set -Eeuo pipefail

# 强校验必需环境变量，未设置或为空立即终止并输出清晰提示
: "${DEPLOY_ENV:?必须设置 DEPLOY_ENV（例如 staging 或 prod）}"
: "${RELEASE_TARBALL:?必须设置 RELEASE_TARBALL 归档路径}"

# 带默认值的可选参数
log_level="${LOG_LEVEL:-info}"
log_level="${log_level,,}" # 统一转小写（Bash 4+）

# 高性能路径拆分（注意：若路径不含 /，${p%/*} 会返回原串，因此需判断）
filename="${RELEASE_TARBALL##*/}"
if [[ "$RELEASE_TARBALL" == */* ]]; then
  parent_dir="${RELEASE_TARBALL%/*}"
  parent_dir="${parent_dir:-/}"
else
  parent_dir="."
fi

# 去除 .tar.gz 双重后缀，仅保留发布版本号
release_name="${filename%.tar.gz}"
# 提取前 8 位作为构建日期标识
short_tag="${release_name:0:8}"

# 条件注入参数：仅当 EXTRA_CA_FILE 非空时传递 --cacert 标志
curl_args=(--fail --silent --show-error)
if [[ -n "${EXTRA_CA_FILE:-}" ]]; then
  curl_args+=(--cacert "$EXTRA_CA_FILE")
fi

printf 'env=%s level=%s dir=%s file=%s tag=%s\n' \
  "$DEPLOY_ENV" "$log_level" "$parent_dir" "$filename" "$short_tag"
```

## 防止危险路径拼接与 `--` 选项终结符

参数展开中最能救命的用法之一是 `${var:?err}` 配合 `--` 防护。想象一条清理构建产物的命令：

```bash
# 极度危险：若 BUILD_DIR 为空，展开后变成 rm -rf /*
# rm -rf "$BUILD_DIR"/*

# 安全写法：先校验非空且不为根目录，再使用 -- 终结选项解析
clean_build_dir() {
  local target="${1:?clean_build_dir 需要传入目标目录路径}"

  # 去除尾部多余斜杠后检查，防止传入 "/" 或 "///"
  while [[ "$target" != "/" && "$target" == */ ]]; do
    target="${target%/}"
  done

  if [[ "$target" == "/" || "$target" == "$HOME" ]]; then
    printf '拒绝清理高危目录: %s\n' "$target" >&2
    return 1
  fi

  if [[ -d "$target" ]]; then
    find "$target" -mindepth 1 -maxdepth 1 -exec rm -rf -- {} +
  fi
}
```

这里的 `--` 是 POSIX 命令行约定，告诉 `rm`、`mv`、`cp`、`grep`、`git` 等工具：“在此之后的所有参数都不再按 `-x` 或 `--flag` 选项解析，全部当作普通文件名或模式”。哪怕目录里存在名为 `-rf` 或 `--preserve-root` 的恶意/异常文件，也不会触发意外选项行为。

## 常见引号与展开坑点排查

1. **在变量里存放带引号的命令选项字符串**：例如 `opts='--exclude="node modules"'` 然后执行 `tar $opts`。这是最经典的误区——第 7 步引号去除只移除源码里的引号，不会解析变量展开结果里的双引号！结果 `tar` 收到的是字面量 `--exclude="node` 和 `modules"` 两个破碎参数。解决办法是永远使用 Bash 数组存放动态参数（见数组章节），切勿把带引号的选项拼进普通字符串，也不要用 `eval` 硬解。
2. **变量名紧接字母、数字或下划线**：如 `echo "$env_prod"` 会尝试读取名为 `env_prod` 的变量，而非 `$env` 拼接 `_prod`。在任何拼接场景下都应显式使用花括号 `"${env}_prod"`。
3. **验证复杂命令实际传参的终极调试法**：当不确定引号和展开究竟把参数拆成了几段时，不要用 `echo` 看，直接用 `printf '[%s]\n'` 打印逐个参数边界：

```bash
# 直观验证参数拆分结果
debug_args() {
  local i=1
  for arg in "$@"; do
    printf 'arg[%d] = <%s>\n' "$i" "$arg"
    ((i += 1))
  done
}

sample="hello world *"
debug_args "$sample"     # 输出 1 个参数：<hello world *>
debug_args $sample       # 输出多个参数，且 * 被展开为当前目录所有文件
```
