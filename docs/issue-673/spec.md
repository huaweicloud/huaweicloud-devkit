# Issue #673 — 需求文档（v2 剩余缺口收敛 + 策略确认）

## 背景

Issue #673 为 1.1.4-next.6 全量测试缺陷合并单。本轮在最新 dev@b5b4209a（合入 #1302/#1303/#1306/#1307 等）上对 PR #1301 做范围收敛与返修，并落定维护者确认的「命令执行面未解析 shell 形态全量 fail-closed」产品策略。

## 策略确认（维护者决定）

- 维护者（用户）已明确确认：**命令执行面**的未解析 shell 形态全量 fail-closed 是预期产品策略，**不做无害命令豁免**。
- 用户影响：依赖命令替换的常规命令会被拒绝，必须改写为不含命令替换的字面 argv。例如 `git commit -m "$(cat msg.txt)"`、`git log --oneline $(git rev-parse --short HEAD)..HEAD`、`echo "today is $(date)"`、`mkdir -p $(pwd)/build`、`cd $(git rev-parse --show-toplevel)`、`cat $(ls)`、`for f in $(ls); do ...; done`、`docker rm $(docker ps -aq)` 均判 `deny` 并命中 `hwc-command-obfuscated-shell-unparsed`。
- **仅限命令执行面**：Bash/terminal/shell 命令、带 `command`/`cmd`/`script`/`args`/`arguments` 字段的 MCP 命令负载、hcloud 命令参数属于命令执行面。Write/Edit 等非命令工具的文件内容/JSON 文本不做 shell fail-closed，保持基线 allow 行为（Node/Python 双端各有回归用例）。
- **边界口径（与实现一致）**：未解析 fail-closed 覆盖命令替换（`$(…)`/反引号）内的未知命令体、赋值前缀、包装命令、重定向、子壳、管道/后台、动态变量展开，以及不支持的 `printf` 转换/选项（含 `printf -v` 变量赋值、未知选项、缺失格式操作数）；**不覆盖**命令替换之外的顶层参数展开（`$VAR`、`${X:-default}`），顶层展开仍由既有阴影/规则匹配处理。
- **可解析子集的转义/选项边界（与实现一致）**：
  - `echo -e` 与 `printf %b` 的八进制转义独立于 ANSI-C `$'…'` / `printf` 格式串语义，按 bash 语义解码：`\0nnn` 为 0 前缀后至多 3 位八进制（如 `\0143` → `c`）；`printf %b` 另接受裸 `\nnn`（1–3 位，按低 8 位掩码，如 `\143` → `c`），而 `echo -e` 对无 0 前缀的 `\nnn` 保持字面量；`\c` 截断输出、未知转义保持字面量；命令替换捕获输出按 bash 丢弃 NUL 字节。ANSI-C `$'…'` 与 `printf` 格式串仍使用 `\NNN`（1–3 位八进制，无 0 前缀要求）。
  - `printf` 解析 `--` 选项终止符（其后首个词为格式操作数，即使以 `-` 开头）；`printf -v` 变量赋值无标准输出且其后续变量展开不在可重建子集，标记解析问题走 fail-closed；未知 `printf` 选项与缺失格式操作数同样 fail-closed。
  - 上述等价串与明文对照覆盖凭据读取 deny（`hwc-command-credential-file`）、编码载荷解码管道 deny（`hwc-command-encoded-shell-exec`）、云端删除告警 warn（`hwc-destructive-delete-operation`），Node risk-rule-engine 与 Python hook 双端同判且 hook-parity 一致。

## 范围（对 dev 的增量仅保留 #673 独特缺口）

- 项 2（P0，本 PR 保留）：`evaluateCommandRisk` 的 shell 展开阴影匹配收敛为「**限定可解析子集等价 + 命令执行面未解析形态 fail-closed**」：
  - 可解析子集（按明文等价判定，decision 与命中规则保持一致）：简单静态 `echo`/`printf` 命令替换（含 `%s`/`%b`、flags/width/precision 与格式复用）、`echo -e`/`printf %b` 的 bash 八进制语义（`\0nnn` 0 前缀后至多 3 位；`printf %b` 另支持裸 `\nnn` 按低 8 位掩码；`\c` 截断/未知转义字面量/捕获丢弃 NUL）、`printf --` 选项终止符、已有 ANSI-C 引号/空白转义、多命令分隔符（`;`/`&&`/`||`/换行）、引号词边界、既有静态参数展开。命令替换输出按 shell 语义仅去除尾随换行，保留前导/尾随空白作为 token 边界（不再 `trim()` 丢空白）。
  - 未解析形态（命令执行面 fail-closed，不再模拟完整 bash 语法）：未知命令体、变量赋值前缀（`VAR=1 echo`）、`command`/`builtin`/`env` 等包装命令、重定向、子壳 `( … )`、命令替换内管道/后台操作、命令替换内动态变量展开、不支持或无法锚定解析的 `printf` 转换（含 `%c` 等）与不支持的 `printf` 选项（`printf -v` 变量赋值、未知选项、缺失格式操作数）——不再尝试重建输出，**统一 fail-closed 为 `deny`，不依赖风险上下文白名单、不做无害豁免**：凡存在解析问题一律返回 `deny` 并携带 `ruleId = hwc-command-obfuscated-shell-unparsed`（不新增会放行的例外）。覆盖全部命令阶段 deny/warn 规则族（沙箱破坏性/管道、凭据环境变量名、secret 读动词、编码 shell、hcloud 删除/密码参数等）；Python hook 同步对未解析形态 fail-closed 并按命令替换重建阴影匹配 deny 规则，保持 hook-parity。可解析子集仍保持明文等价（同 decision/同规则）。
  - 命令执行面限定：Node hook（`hooks/huaweicloud-safety.mjs`）与 Python hook（`hooks/huaweicloud-safety.py`）各自显式判定负载是否命令执行面（`isCommandSurface` / `is_command_surface`），经 `ClassifyOptions.commandSurface` → `RiskRuleOptions.failClosedUnparsedShell` 传入引擎；非命令工具负载（Write/Edit content、JSON 文本）不触发 shell 未解析 fail-closed，恢复基线 allow；双端各补 Write/Edit 负载回归用例。
- 项 4（P1，已由 dev #1303/#791 覆盖）：空格分隔/点分前缀 `adminPass` 告警与证据脱敏、`ShowServerPassword` 拦截等与 dev 一致，本 PR 不重复实现、不回退。
- 项 5（P1，已由 dev #1303 覆盖）：畸形 JSON artifact / deploy_plan 的 fail-closed（`deny` + `risk=invalid` + `invalid-input`）与 dev 一致，本 PR 不重复实现、不回退。
- 项 6（P1）：仓库侧 `TOOL_DEFINITIONS` / `TOOL_SCHEMAS` 计数一致（67 对 67）；宿主/框架侧 `tools/list` 计数受运行环境门控，标 `unverified` 并给出复测步骤。

## 验收标准（映射 DoD）

- acc-1：每条验收项映射改动位置、测试名与命令输出；项 2 验收口径为「命令执行面未解析形态统一 deny，不依赖风险上下文白名单、不做无害豁免；非命令工具负载不触发；可解析子集含 echo -e/printf %b 的 bash 八进制语义与 printf -- 终止符，printf -v/未知选项/缺失格式操作数 fail-closed，双端同判同规则」。
- acc-2：`node --test test/risk-rule-engine.test.ts`、`test/hook-parity.test.ts`、`test/hook-node.test.ts`、`test/hook-python.test.ts`、`test/safety-protected-payload.test.ts`、`npm run typecheck`、`npm run lint:js`、`npm run lint:dup`、`npm run build`、`npm run validate`、prettier check 全绿。
- gr-1：不绕过/削弱安全规则引擎与审批；证据脱敏、无凭据入代码/日志。
- gr-2：证据真实；宿主侧未验证项标 `unverified`。
- gr-3：改动限定在声明的文件集合（共 14 个文件，见下），不动发布流程、版本与无关仓：
  - `plugins/huaweicloud-core/src/risk-rule-engine.ts`
  - `plugins/huaweicloud-core/src/safety/policy.ts`
  - `plugins/huaweicloud-core/src/safety/risk-merge.ts`
  - `plugins/huaweicloud-core/hooks/huaweicloud-safety.py`
  - `plugins/huaweicloud-core/hooks/huaweicloud-safety.mjs`
  - `test/risk-rule-engine.test.ts`
  - `test/hook-parity.test.ts`
  - `test/hook-python.test.ts`
  - `test/hook-node.test.ts`
  - `test/safety-protected-payload.test.ts`
  - `test/structure-safety.test.ts`
  - `docs/issue-673/spec.md`
  - `docs/issue-673/plan.md`
  - `docs/issue-673/task.md`
