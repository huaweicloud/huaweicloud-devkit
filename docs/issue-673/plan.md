# Issue #673 — 方案设计（v2 剩余缺口收敛 + 返修）

## 基线与范围收敛

- 合并最新 dev@b5b4209a 进 `feat/issue-673`，保留 dev 已合入的 #1303（adminPass 空格/点分告警脱敏、`ShowServerPassword` 拦截、畸形 JSON fail-closed、Python/Node hook）与 #791（policy 派生脱敏、JSON 对象路径）等改动。
- 冲突解决：`src/safety/redact.ts` 取 dev 实现；`safety/rules/cloud-risk-rules.json` 保持 dev 现状；`risk-rule-engine.ts` 的畸形 JSON 分支采用 dev 的 `malformedJsonReason`/`artifactContent` 实现并删除重复 helper；`test/risk-rule-engine.test.ts` 保留 dev 的 #651 用例与 #673 项 2 用例，移除与 dev 重复的项 4/5/6 用例。
- 最终 PR 对 dev 仅保留项 2 规则引擎/双端 hook 改动、对应测试与 `docs/issue-673/*`（共 14 个文件，清单见 `spec.md` gr-3）。

## 策略（维护者确认）

- 维护者确认：**命令执行面**的未解析 shell 形态全量 fail-closed 是预期产品策略，**不做无害命令豁免**；不新增只读/低风险命令替换的放行白名单。
- 用户影响：常规但使用命令替换的命令（`git commit -m "$(cat msg.txt)"`、`echo "today is $(date)"`、`mkdir -p $(pwd)/build`、`cd $(git rev-parse --show-toplevel)`、`cat $(ls)`、`docker rm $(docker ps -aq)` 等）会被 deny，需改写为不含命令替换的字面 argv。该策略与用户影响同步记录于 `risk-rule-engine.ts`、`hooks/huaweicloud-safety.py` 代码注释、相关契约测试注释及本组文档。
- 口径边界：未解析 fail-closed 只针对命令执行面，且只覆盖命令替换（`$(…)`/反引号）及其内部未解析形态；顶层参数展开（`$VAR`、`${X:-default}`）不在该 gate 内，仍由既有阴影/规则匹配处理。

## 项 2 设计（`plugins/huaweicloud-core/src/risk-rule-engine.ts` + 双端 hook）

1. `ruleTextCandidates` / `conditionMatches`：command 阶段按 context 缓存候选阴影（原文优先，证据仍用原文）。
   - 候选链：去行续接 → `decodeAnsiCSpans` → 去 shell 引号 → 命令替换展开（保留替换体文本）+ 空输出副本人（`keepUnknownBodies=false`）→ 规范化。
2. 可解析子集（等价明文判定）：
   - `$(…)` 与反引号内仅简单静态 `echo`/`printf` 命令按引号感知切词并重建输出；支持多命令分隔符（`;`/`&&`/`||`/换行）、ANSI-C 空白转义/引号词边界、`printf` `%s`/`%b` 的 flags/width/precision（含 `*`）与格式复用（`%%` 不消耗参数）。
   - 转义语义按 bash 分叉（`decodeBashEscapes` / `decode_bash_escapes`）：`echo -e` 与 `printf %b` 的八进制独立于 ANSI-C/`printf` 格式串——`\0nnn` 为 0 前缀后至多 3 位八进制（`\0143` → `c`），`printf %b` 另接受裸 `\nnn`（1–3 位、低 8 位掩码），`echo -e` 对无 0 前缀 `\nnn` 保持字面量；`\c` 截断、未知转义保持字面量、命令替换捕获输出丢弃 NUL；ANSI-C `$'…'` 与 `printf` 格式串仍用 `\NNN`（1–3 位）。
   - `printf` 选项解析：`--` 终止选项（其后首个词为格式操作数，即使以 `-` 开头）按明文等价重建；`printf -v` 变量赋值（无标准输出且后续变量展开不在可重建子集）、未知选项、缺失格式操作数标记 unsupported/解析问题走 fail-closed。
   - 命令替换输出仅按 shell 语义去除尾随换行（`replace(/\n+$/, '')`），保留前导/尾随空格作为词边界，修复原 `trim()` 把相邻 token 粘连导致的绕过。
3. 未解析形态 fail-closed（仅命令执行面）：
   - `segmentNeedsFailClosed` / `splitCommandSegments` 识别重定向（`<`/`>`）、子壳（`(`/`)`）、命令替换内管道/后台（`|`/`&`）、命令替换内动态参数/变量展开（`$…`）等语法；
   - `evaluateCommandSubstitution` 对首词非 `echo`/`printf` 的命令（未知命令、`VAR=1` 赋值前缀、`command`/`builtin`/`env` 包装）与嵌套反引号标记不可重建原因，不再尝试“空输出/保留体”猜测；
   - `printfPass` 改为锚定匹配 `^%[flags][width][.precision][sb]`，不支持或无法锚定解析的转换（`%c`、位置参数、孤立 `%`）立即标记 `unsupportedPrintf` 并中止，不再跳字面文本去错配后续 `%s`；
   - `evaluateCommandRisk` 在存在解析问题时：**命令执行面统一 fail-closed 为 `deny`，不依赖风险上下文白名单**——直接返回 `deny` 并前置 synthetic finding `hwc-command-obfuscated-shell-unparsed`（附原因与 remediation），不新增放行例外；Python hook 双端同步对未解析形态 fail-closed（hook-parity 一致）。Python hook 同时把重建的命令替换阴影纳入 `CONFIG_FILE_RE` 凭据文件 gate 与 `first_denied_command_rule` 的 deny 规则匹配（含编码载荷解码管道），与 TS risk-rule-engine 的可解析子集候选对齐。可解析子集仍保持明文等价（同 decision/同规则）。
4. 命令执行面限定（P1-2 修复）：
   - `RiskRuleOptions.failClosedUnparsedShell`（默认 `true`，direct `evaluateCommandRisk` 调用即命令面）与 `ClassifyOptions.commandSurface`（默认 `true`）贯通 `risk-merge.ts`。
   - Node hook `huaweicloud-safety.mjs` 的 `isCommandSurface(toolName, toolInput)`：字符串负载、带 `command`/`cmd`/`script`/`args`/`arguments` 字段的负载、或工具名为 Bash/terminal/shell/local_shell 时为命令执行面；Write/Edit 等非命令工具（`file_path`+`content`）为 false → 不做 shell 未解析 fail-closed，恢复基线 allow。
   - Python hook `huaweicloud-safety.py` 的 `is_command_surface(tool_name, tool_input)` 同口径；`evaluate()` 仅在命令执行面调用 `shell_unparsed_substitution_issue`。
   - 依据：非命令工具的文件内容/JSON 文本没有 shell 执行风险（Write/Edit 写入文档、JS、shell 脚本等内容不应因文本含 `$(date)`/`$(pwd)` 被 hook 拒绝）；命令执行面则按维护者确认的全量 fail-closed 策略执行。
5. 证据与展示：仍使用原始命令文本，synthetic finding 的 evidence 经既有脱敏 `excerpt`。

## 项 4/5/6 一致性

- 项 4/5 由 dev 已合入实现与 #651 测试覆盖，本 PR 不重复实现、不回退。
- 项 6 仓库侧 `TOOL_DEFINITIONS` / `TOOL_SCHEMAS` 静态计数一致（67 对 67）；宿主/框架侧 `tools/list` 计数依赖实际运行环境，无法在仓库内验证，标 `unverified`。

## 测试 seam

- 公开接口：`evaluateCommandRisk` / `evaluateArtifacts` / `evaluateDeployPlan` / `classifyTextCommand`（`commandSurface` 选项）；不新增内部导出。
- 验收命令：`node --test test/risk-rule-engine.test.ts test/hook-parity.test.ts test/hook-node.test.ts test/hook-python.test.ts test/safety-protected-payload.test.ts`、`npm run typecheck`、`npm run lint:js`、`npm run lint:dup`、`npm run build`、`npm run validate`、prettier check。
