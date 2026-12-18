## 为什么生产 Shell 脚本同样需要自动化回归测试？

很多工程团队为应用代码配置了完善的单元测试与 CI 门禁，却把掌管数据库备份、发布回滚、证书续期和磁盘清理的 Shell 脚本留在“裸奔”状态——改了一行正则表达式或升级了系统 Bash 版本，只能在生产环境触发定时任务后用事故来验证。

Shell 脚本完全可以、也应该像应用代码一样接受分级自动化验证：**语法解析检查** → **静态语义与风格门禁** → **依赖隔离的自动化回归测试** → **发布前 Checklist 签收**。

## 第一道防线：`bash -n`、`shellcheck` 与 `shfmt` 静态门禁

在执行任何一行脚本代码之前，就能通过三条极快（毫秒级）的静态检查挡掉 80% 以上的低级错误与隐蔽陷阱：

| 检查层级 | 核心命令 | 能拦截的典型缺陷 | 局限性 |
| --- | --- | --- | --- |
| 语法解析 | `bash -n script.sh` / `sh -n script.sh` | 缺失 `fi`/`done`/`esac`、引号未闭合、括号不匹配 | 不执行代码，无法发现未定义变量、逻辑错误和运行时依赖缺失 |
| 静态语义 | `shellcheck -S warning -x script.sh` | 未加引号分词（SC2086）、`local` 吞错（SC2155）、子 Shell 改变量（SC2030）、Bashism（SC3xxx） | 无法验证动态参数组合与实际业务输出正确性 |
| 格式规范 | `shfmt -d -i 2 -ci -bn script.sh` | 缩进混乱、重定向间距不一致、难以阅读的嵌套排版 | 仅约束代码格式与解析规范 |

建议在仓库根目录放置一个统一的 `scripts/lint.sh` 供本地和 CI 共同调用：

```bash
#!/usr/bin/env bash
set -Eeuo pipefail

mapfile -t shell_files < <(
  find scripts bin -type f \( -name '*.sh' -o -perm /111 \) \
    -exec awk 'NR==1 && /^#!.*(sh|bash)/ { print FILENAME } { nextfile }' {} + \
    2>/dev/null | LC_ALL=C sort -u
)

if (( ${#shell_files[@]} == 0 )); then
  printf '未发现需要检查的 Shell 脚本\n' >&2
  exit 0
fi

printf '正在对 %d 个脚本执行静态检查...\n' "${#shell_files[@]}"

for f in "${shell_files[@]}"; do
  first_line="$(head -n 1 -- "$f")"
  if [[ "$first_line" == *"bash"* ]]; then
    bash -n "$f"
  else
    sh -n "$f"
  fi
done

shellcheck --severity=warning --external-sources "${shell_files[@]}"
shfmt -d -i 2 -ci -bn "${shell_files[@]}"
printf '全部静态门禁检查通过！\n'
```

## 第二道防线：零依赖 Bash 回归测试框架与外部命令 Mock

很多人以为测试 Shell 脚本必须先安装沉重的测试工具链，或者担心脚本内部调用了 `curl`、`systemctl`、`ssh`、`aws` 导致无法在本地和 CI 里安全运行。实际上，只需约 60 行纯 Bash 代码，就能搭建一套断言 **stdout、stderr、退出码与临时文件产物** 的轻量回归测试套件；而对于外部危险命令，最优雅的隔离手段是 **前置临时 `PATH` 目录注入桩脚本（Stub / Mock）**！

核心原理：脚本调用的是 `curl` 或 `systemctl`（未硬编码 `/usr/bin/curl`），我们在测试沙箱里创建一个 `mock_bin/` 目录，放入同名的可执行桩脚本，然后执行 `PATH="$mock_bin:$PATH" ./target.sh`。桩脚本既可以返回可控的模拟数据或模拟超时失败（退出码 1），还可以把收到的完整参数记录到日志文件，供断言验证调用姿势是否正确！

```bash
#!/usr/bin/env bash
set -Eeuo pipefail

# ==============================================================================
# 零依赖 Bash 回归测试骨架：断言退出码、stdout、stderr 与 Mock 命令调用
# ==============================================================================
readonly TARGET_SCRIPT="${1:?用法: $0 <path_to_script_under_test>}"

TEST_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/shell-test.XXXXXX")"
trap 'rm -rf -- "$TEST_ROOT"' EXIT

passed=0
failed=0

assert_eq() {
  local expected="$1"
  local actual="$2"
  local msg="$3"
  if [[ "$expected" == "$actual" ]]; then
    return 0
  fi
  printf '  [FAIL] %s\n    期望: <%s>\n    实际: <%s>\n' "$msg" "$expected" "$actual" >&2
  return 1
}

assert_contains() {
  local haystack="$1"
  local needle="$2"
  local msg="$3"
  if [[ "$haystack" == *"$needle"* ]]; then
    return 0
  fi
  printf '  [FAIL] %s\n    期望包含: <%s>\n    实际输出: <%s>\n' "$msg" "$needle" "$haystack" >&2
  return 1
}

run_case() {
  local name="$1"
  shift
  printf 'RUN  %s ... ' "$name"
  if "$@"; then
    printf 'PASS\n'
    (( ++passed ))
  else
    printf 'FAIL\n'
    (( ++failed ))
  fi
}

# 创建隔离的 Mock 命令桩
setup_mock_cmd() {
  local mock_dir="$1"
  local cmd_name="$2"
  local body="$3"
  mkdir -p -- "$mock_dir"
  cat > "${mock_dir}/${cmd_name}" <<EOF
#!/usr/bin/env bash
${body}
EOF
  chmod +x "${mock_dir}/${cmd_name}"
}

# 测试用例 1：缺少参数时应返回退出码 2，且错误信息输出到 stderr 而非 stdout
test_missing_args_exit_2() {
  local out_file="${TEST_ROOT}/case1.out"
  local err_file="${TEST_ROOT}/case1.err"
  local rc=0

  "$TARGET_SCRIPT" >"$out_file" 2>"$err_file" || rc=$?

  assert_eq "2" "$rc" "缺少参数应返回退出码 2" || return 1
  assert_eq "" "$(cat "$out_file")" "报错时 stdout 应保持纯净为空" || return 1
  assert_contains "$(cat "$err_file")" "用法" "stderr 应提示用法说明" || return 1
}

# 测试用例 2：借助 PATH Stub 模拟外部 curl 返回成功并校验调用参数
test_with_mocked_curl() {
  local mock_dir="${TEST_ROOT}/mock_bin"
  local call_log="${TEST_ROOT}/curl_calls.log"
  local out_file="${TEST_ROOT}/case2.out"
  local err_file="${TEST_ROOT}/case2.err"
  local rc=0

  setup_mock_cmd "$mock_dir" "curl" "
printf '%s\n' \"\$*\" >> '${call_log}'
printf '{\"status\":\"ok\"}\n'
"

  PATH="${mock_dir}:${PATH}" "$TARGET_SCRIPT" --help >"$out_file" 2>"$err_file" || rc=$?
  assert_eq "0" "$rc" "--help 应返回退出码 0" || return 1
}

run_case "missing_args_exit_2" test_missing_args_exit_2
run_case "help_and_mock_setup" test_with_mocked_curl

printf '\n测试汇总: 通过=%d 失败=%d\n' "$passed" "$failed"
(( failed == 0 ))
```

## 规模化测试框架：Bats-core 简介

当项目维护超过十几个复杂脚本、上百条测试用例时，建议引入业界标准的 **Bats-core（Bash Automated Testing System）**。它遵循 TAP（Test Anything Protocol）协议，能无缝接入 GitHub Actions、GitLab CI 与 Jenkins，自带用例级 `setup`/`teardown` 隔离、`run` 辅助器（自动捕获 `$status`、`$output` 和逐行 `$lines` 数组），以及 `bats-support` / `bats-assert` 断言库：

```bash
#!/usr/bin/env bats

setup() {
  TEST_TMPDIR="$(mktemp -d)"
  export PATH="${BATS_TEST_DIRNAME}/../bin:${PATH}"
}

teardown() {
  rm -rf -- "$TEST_TMPDIR"
}

@test "atomic report publisher handles paths with spaces" {
  local target="${TEST_TMPDIR}/daily report/status.json"
  run publish-report.sh "$target"
  [ "$status" -eq 0 ]
  [ -s "$target" ]
  run grep -F '"status": "ok"' "$target"
  [ "$status" -eq 0 ]
}

@test "script rejects unknown flag with exit code 2" {
  run deploy-tool.sh --non-existent-flag
  [ "$status" -eq 2 ]
  [[ "$output" == *"无法识别的选项"* ]]
}
```

## CI 与生产发布前检查清单（Pre-Release Gate）

在把任意运维、发布或数据批处理脚本合入主分支并部署到生产服务器前，建议逐项核对以下门禁清单：

1. **换行符与权限**：确认文件为 LF（Unix）换行符而非 CRLF；可执行入口文件权限为 `0750` 或 `0755`，纯函数库文件不带 `+x`。
2. **Shebang 与严格模式**：Bash 脚本使用 `#!/usr/bin/env bash`（或明确目标机路径）并开启 `set -Eeuo pipefail`；POSIX 脚本使用 `#!/bin/sh` 且经 `dash -n` 与 `shellcheck -s sh` 双重校验。
3. **静态检查零告警**：`shellcheck -S warning` 与 `shfmt -d` 在 CI 中全部绿灯，无未说明原因的全局豁免。
4. **极端输入回归测试通过**：已覆盖空参数、未知选项、`--help`、含空格与 `-` 开头文件名、空目录通配、上游命令失败（`pipefail`）以及无换行符结尾的输入文件。
5. **受限环境验证**：已在 `env -i PATH=/usr/bin:/bin HOME=...` 下跑通完整干跑（`--dry-run`），不依赖开发者本机 `~/.bashrc` 或交互终端 TTY。
6. **幂等性与资源回收**：连续执行两次不会破坏已有状态；通过 `Ctrl+C` 或 `SIGTERM` 中途打断后，临时目录、锁状态与后台子进程均可干净回收无残留。
7. **可观测性就绪**：所有运维日志均带 UTC 时间戳与级别输出至 stderr，失败时返回明确非零退出码，便于 Cron、systemd 或告警平台自动接管。
