# Issue #673 — 方案设计（v2 剩余缺口收敛 + 返修）

## 基线与范围收敛

- 合并最新 dev@b5b4209a 进 `feat/issue-673`，保留 dev 已合入的 #1303（adminPass 空格/点分告警脱敏、`ShowServerPassword` 拦截、畸形 JSON fail-closed、Python/Node hook）与 #791（policy 派生脱敏、JSON 对象路径）等改动。
- 冲突解决：`src/safety/redact.ts` 取 dev 实现；`safety/rules/cloud-risk-rules.json` 保持 dev 现状；`risk-rule-engine.ts` 的畸形 JSON 分支采用 dev 的 `malformedJsonReason`/`artifactContent` 实现并删除重复 helper；`test/risk-rule-engine.test.ts` 保留 dev 的 #651 用例与 #673 项 2 用例，移除与 dev 重复的项 4/5/6 用例。
- 最终 PR 对 dev 仅保留项 2 规则引擎改动、对应测试与 `docs/issue-673/*`。

## 项 2 设计（`plugins/huaweicloud-core/src/risk-rule-engine.ts`）

1. `ruleTextCandidates` / `conditionMatches`：command 阶段按 context 缓存候选阴影（原文优先，证据仍用原文）。
   - 候选链：去行续接 → `decodeAnsiCSpans` → 去 shell 引号 → 命令替换展开（保留替换体文本）+ 空输出副本人（`keepUnknownBodies=false`）→ 规范化。
2. 可解析子集（等价明文判定）：
   - `$(…)` 与反引号内仅简单静态 `echo`/`printf` 命令按引号感知切词并重建输出；支持多命令分隔符（`;`/`&&`/`||`/换行）、ANSI-C 空白转义/引号词边界、`printf` `%s`/`%b` 的 flags/width/precision（含 `*`）与格式复用（`%%` 不消耗参数）。
   - 命令替换输出仅按 shell 语义去除尾随换行（`replace(/\n+$/, '')`），保留前导/尾随空格作为词边界，修复原 `trim()` 把相邻 token 粘连导致的绕过。
3. 未解析形态 fail-closed：
   - `segmentNeedsFailClosed` / `splitCommandSegments` 识别重定向（`<`/`>`）、子壳（`(`/`)`）、命令替换内管道/后台（`|`/`&`）、动态参数/变量展开（`$…`）等语法；
   - `evaluateCommandSubstitution` 对首词非 `echo`/`printf` 的命令（未知命令、`VAR=1` 赋值前缀、`command`/`builtin`/`env` 包装）与嵌套反引号标记不可重建原因，不再尝试“空输出/保留体”猜测；
   - `printfPass` 改为锚定匹配 `^%[flags][width][.precision][sb]`，不支持或无法锚定解析的转换（`%c`、位置参数、孤立 `%`）立即标记 `unsupportedPrintf` 并中止，不再跳字面文本去错配后续 `%s`；
   - `evaluateCommandRisk` 在存在解析问题时：若 `unsupportedPrintf`、或任一候选已命中规则、或原始命令命中风险上下文（云 CLI/凭据路径/编码 shell/破坏性操作等 `SHELL_RISK_CONTEXT_RE`），直接返回 `deny` 并前置 synthetic finding `hwc-command-obfuscated-shell-unparsed`（附原因与 remediation）；纯常规非云展开不触碰既有 hook residual 允许契约（保持 hook-parity 电池通过）。
4. 证据与展示：仍使用原始命令文本，synthetic finding 的 evidence 经既有脱敏 `excerpt`。

## 项 4/5/6 一致性

- 项 4/5 由 dev 已合入实现与 #651 测试覆盖，本 PR 不重复实现、不回退。
- 项 6 仓库侧 `TOOL_DEFINITIONS` / `TOOL_SCHEMAS` 静态计数一致（67 对 67）；宿主/框架侧 `tools/list` 计数依赖实际运行环境，无法在仓库内验证，标 `unverified`。

## 测试 seam

- 公开接口：`evaluateCommandRisk` / `evaluateArtifacts` / `evaluateDeployPlan`；不新增内部导出。
- 验收命令：`node --test test/risk-rule-engine.test.ts`、钩子与安全测试、`npm run typecheck`、`npm run lint:js`、`npm run lint:dup`、`npm run build`、`npm run validate`、prettier check。
