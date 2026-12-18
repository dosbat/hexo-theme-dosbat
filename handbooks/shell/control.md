## 条件判断的三套语法：`[[ ]]`、`[ ]` 与 `(( ))`

Shell 中的条件控制围绕“命令退出码是否为 0”展开——`if` 后面跟的并不是布尔表达式，而是任意一条完整命令。`[` 其实是与 `test` 等价的内建命令（早期甚至是 `/usr/bin/[` 外部程序），而 `[[ ]]` 与 `(( ))` 则是 Bash/Zsh/Ksh 提供的复合关键字语法，它们在词法解析阶段就被特殊处理，从根源上消除了大量引号和运算符陷阱。

| 维度 | POSIX `[ ... ]`（`test`） | Bash `[[ ... ]]` | 算术 `(( ... ))` |
| --- | --- | --- | --- |
| 跨 Shell 兼容性 | 所有 POSIX `sh`（`dash`/`ash`） | Bash / Zsh / Ksh | Bash / Zsh / Ksh |
| 变量是否触发分词/通配 | **会**，所有变量必须加双引号 | **不会**（仍建议加双引号） | 算术上下文，无需加 `$` |
| 逻辑连接符 | `-a` / `-o`（已废弃）或拆成 `&&` / `||` | 内置 `&&`、`||`、`!` 与括号分组 `(...)` | C 风格 `&&`、`||`、`!` |
| 模式与正则匹配 | 不支持（仅精确串比较 `=` / `!=`） | `==` 支持通配符，`=~` 支持 ERE 正则 | 仅支持整数比较 `<` `<=` `==` `!=` `>` `>=` |
| 数值比较写法 | `-eq` `-ne` `-lt` `-le` `-gt` `-ge` | 支持 `-eq` 等（`<` `>` 为字典序！） | 直接使用 `<` `<=` `==` `>=` `>` |
| 常见陷阱 | 空变量未加引号导致语法错误 | `==` 右侧加引号变为字面比较；`=~` 右侧不可加引号 | 表达式结果为 `0` 时返回退出码 `1`，易触发 `set -e` |

在编写 Bash 脚本时，遵循明确的分工规范能大幅降低可读性成本与缺陷率：

- **文件属性与字符串/模式判断**：统一使用 `[[ ... ]]`。常用测试包括 `-f`（普通文件）、`-d`（目录）、`-L`（符号链接）、`-r`/`-w`/`-x`（权限）、`-s`（存在且非空）、`-z`（空串）、`-n`（非空串）。
- **整数大小比较与计数运算**：统一使用 `(( ... ))`，例如 `if (( retry_count >= max_retries )); then ... fi`，既避免把 `<` 误当成文件重定向，也避免在 `[[ ]]` 中误用 `<` 做字典序比较（在字典序下 `"10" < "2"` 为真）。
- **多分支模式分派**：优先使用 `case ... esac`，相比一长串 `if/elif`，`case` 同时兼容 POSIX `sh` 与 Bash，且原生支持 `|` 多模式合并与通配符匹配。

```bash
#!/usr/bin/env bash
set -Eeuo pipefail

classify_http_status() {
  local code="${1:?需要提供 HTTP 状态码}"

  # 先校验是否为纯 3 位数字，防止非数字进入算术上下文引发报错或被当成变量名
  if [[ ! "$code" =~ ^[0-9]{3}$ ]]; then
    printf 'invalid\n'
    return 1
  fi

  # 强制按十进制解析（10#$code），防止 080 这类前导零被当成非法八进制
  if (( 10#$code >= 200 && 10#$code < 300 )); then
    printf 'success\n'
  elif (( 10#$code >= 400 && 10#$code < 500 )); then
    printf 'client_error\n'
  elif (( 10#$code >= 500 && 10#$code < 600 )); then
    printf 'server_error\n'
  else
    printf 'other\n'
  fi
}

route_extension() {
  local file="$1"
  case "$file" in
    *.tar.gz|*.tgz)   printf 'gzip-tarball\n' ;;
    *.tar.zst|*.tzst) printf 'zstd-tarball\n' ;;
    *.json|*.yaml|*.yml) printf 'structured-config\n' ;;
    *)                printf 'unknown\n' ;;
  esac
}
```

上例中 `10#$code` 是一个常被忽略的生产细节：在 Bash 算术求值中，以 `0` 开头的数字会被按八进制解析，因此处理日期月份 `08`、`09` 或带前导零的状态码时，直接写 `(( month > 6 ))` 会在 8 月和 9 月突然报 `value too great for base (error token is "08")`，加上 `10#` 前缀可彻底根除该定时炸弹。

## 循环结构：合理选择 `for`、`while` 与 `until`

Shell 提供三种主流循环结构，各有清晰边界：

1. **列表与通配迭代 `for item in ...`**：适合遍历数组、固定选项列表或文件系统通配结果。严禁写 `for f in $(ls *.log)`，应直接写 `for f in *.log`（配合 `shopt -s nullglob`）。
2. **C 风格计数循环 `for ((i = 0; i < n; i++))`**：适合确定次数的重试或索引遍历，完全零子进程开销，避免调用 `$(seq 1 "$n")`。
3. **条件/流式循环 `while` 与 `until`**：`while` 在条件返回 0 时继续（最常用于 `while IFS= read -r line` 逐行读入）；`until` 在条件返回非 0 时继续，非常适合编写带超时上限的健康检查等待逻辑。

```bash
#!/usr/bin/env bash
set -Eeuo pipefail

wait_for_port() {
  local host="${1:?缺少主机地址}"
  local port="${2:?缺少端口}"
  local timeout_sec="${3:-30}"
  local deadline=$(( SECONDS + timeout_sec ))

  # SECONDS 是 Bash 内置单调秒表变量，不受系统墙钟 NTP 跳变影响
  until (exec 3<>"/dev/tcp/${host}/${port}") 2>/dev/null; do
    if (( SECONDS >= deadline )); then
      printf '[ERROR] 等待 %s:%s 超时（%ds）\n' "$host" "$port" "$timeout_sec" >&2
      return 1
    fi
    sleep 1
  done

  printf '[INFO] %s:%s 已就绪\n' "$host" "$port" >&2
}
```

## 函数设计规范：作用域、返回值与日志分层

在 Bash 中，**函数内默认声明的变量全部是全局变量**，即使没有 `export` 也会覆盖调用方的同名变量。大型脚本中如果多个函数都使用未声明 `local` 的循环变量 `i` 或 `line`，在相互调用时会发生极其隐蔽的数据污染。

构建可维护的函数模块需坚持四项工程原则：

1. **变量一律 `local` 化，常量显式 `readonly`**：函数内部状态全部加 `local`，只有跨函数共享的配置才定义在脚本顶层并标记 `readonly`。
2. **数据走标准输出（stdout），日志走标准错误（stderr），状态走返回码（`return`）**：函数的 `return` 只能返回 `0–255` 的整数状态码，不能返回字符串。如果需要返回计算结果，通过 `printf '%s\n'` 输出到 stdout 供调用者用 `result="$(my_func ...)"` 捕获，而所有诊断日志必须定向到 `>&2`，防止日志混入返回值导致下游解析崩溃。
3. **避免在 `local` 声明行直接执行命令替换**：`local ver=$(get_version)` 会掩盖 `get_version` 的非零退出码；必须写成两行 `local ver; ver="$(get_version)"`。
4. **统一封装结构化日志函数**：携带时间戳、日志级别与脚本名，统一输出到 stderr。

```bash
#!/usr/bin/env bash
set -Eeuo pipefail

readonly SCRIPT_NAME="$(basename -- "$0")"

log_msg() {
  local level="$1"
  shift
  local ts
  ts="$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
  printf '%s [%s] [%s] %s\n' "$ts" "$level" "$SCRIPT_NAME" "$*" >&2
}

log_info()  { log_msg "INFO"  "$@"; }
log_warn()  { log_msg "WARN"  "$@"; }
log_error() { log_msg "ERROR" "$@"; }

# 返回值与日志严格分离的示例函数
resolve_release_sha() {
  local ref="${1:?需要提供 Git 引用}"
  local sha

  log_info "正在解析引用: $ref"
  if ! sha="$(git rev-parse --verify --quiet "${ref}^{commit}")"; then
    log_error "无法解析 Git 提交: $ref"
    return 1
  fi

  # 仅将纯净数据输出到 stdout
  printf '%s\n' "$sha"
}

main() {
  local target_ref="${1:-HEAD}"
  local commit_sha

  # 捕获 stdout 时，log_info 的输出依然正常显示在 stderr，不会污染 commit_sha
  commit_sha="$(resolve_release_sha "$target_ref")"
  log_info "解析成功，目标提交为: $commit_sha"
}

main "$@"
```

## `set -e` 的四大隐蔽陷阱与规避策略

开启 `set -e` 并不等于高枕无忧，它在控制流中存在几类极具迷惑性的边界行为，几乎每个团队都在生产事故中踩过至少一个：

### 陷阱一：`(( count++ ))` 在 `count=0` 时直接杀死脚本

在 C 风格的后缀自增中，`(( count++ ))` 的表达式求值结果是自增前的旧值 `0`。按照 Bash 算术求值规则，算术结果为 `0` 等价于布尔假，退出码为 `1`！在 `set -e` 下，计数器从 0 递增到 1 的瞬间脚本就直接退出了。

```bash
# 错误：count 为 0 时返回退出码 1，直接触发 set -e 退出
count=0
# (( count++ ))

# 正确写法 1：使用前缀自增或复合赋值（只要结果非零即返回 0）
(( ++count ))
(( count += 1 ))

# 正确写法 2：可能归零的递减运算显式兜底
(( remaining -= 1 )) || true
```

### 陷阱二：`if` / `&&` / `||` 上下文会递归关闭函数内部的 `set -e`

这是 POSIX 规范定义但最反直觉的一条规则：**只要某个函数调用出现在 `if` 条件、`&&`/`||` 左侧或 `!` 之后，整个函数体执行期间 `set -e` 会被完全禁用**，哪怕函数里再次写了 `set -e` 也没用！

```bash
set -e

deploy_step() {
  false            # 本该在这里立即失败退出！
  echo "继续执行了危险后续步骤！"
}

# 因为 deploy_step 处于 if 条件中，内部 false 不会中止函数！
if deploy_step; then
  echo "部署居然报告成功了"
fi
```

规避方案非常明确：任何会被调用者放入 `if` 或 `||` 条件中的函数，其内部关键步骤**不能依赖 `set -e` 自动退出**，而必须显式检查失败并 `return 1`（例如 `step_one || return 1`）。

### 陷阱三：用 `cond && cmd` 代替 `if` 导致函数末尾返回非零

很多人喜欢把简单判断简写成 `[[ "$DEBUG" == 1 ]] && log_info "debug"`。当 `DEBUG` 不等于 `1` 时，整条 `&&` 表达式的退出码是 `1`。虽然这行代码本身不会触发 `set -e`，但如果它恰好是函数的最后一行（或脚本的最后一行），函数的返回码就会意外变成 `1`，进而在调用方触发 `set -e` 崩溃。安全做法是统一使用完整的 `if ...; then ...; fi` 结构，仅把 `&&`/`||` 用于显式的错误处理兜底。

### 陷阱四：命令替换嵌入命令参数时丢失错误传播

在 Bash 中，`echo "$(failing_cmd)"` 的最终退出码由 `echo` 决定（为 `0`），从而吞掉 `failing_cmd` 的失败；而单纯的赋值语句 `out="$(failing_cmd)"`（不含 `local`/`export` 修饰符）才会正确把命令替换的退出码传递出来并触发 `set -e`。养成“先赋值到独立变量，再使用变量”的习惯，不仅代码更清晰，也能保证错误信号不被静默吞没。
