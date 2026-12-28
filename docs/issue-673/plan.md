# Issue #673 — 方案设计（v2 剩余缺口收敛 + 返修）

## 基线与范围收敛

- 合并最新 dev@b5b4209a 进 `feat/issue-673`，保留 dev 已合入的 #1303（adminPass 空格/点分告警脱敏、`ShowServerPassword` 拦截、畸形 JSON fail-closed、Python/Node hook）与 #791（policy 派生脱敏、JSON 对象路径）等改动。
- 冲突解决：`src/safety/redact.ts` 取 dev 实现；`safety/rules/cloud-risk-rules.json` 保持 dev 现状；`risk-rule-engine.ts` 的畸形 JSON 分支采用 dev 的 `malformedJsonReason`/`artifactContent` 实现并删除重复 helper；`test/risk-rule-engine.test.ts` 保留 dev 的 #651 用例与 #673 项 2 用例，移除与 dev 重复的项 4/5/6 用例。
- 最终 PR 对 dev 仅保留项 2 规则引擎改动、对应测试与 `docs/issue-673/*`。

## 项 2 设计（`plugins/huaweicloud-core/src/risk-rule-engine.ts`）

1. `ruleTextCandidates` / `conditionMatches`：command 阶段按 context 缓存候选阴影（原文优先，证据仍用原文）。
   - 候选链：去行续接 → `decodeAnsiCSpans` → 去 shell 引号 → 命令替换展开（保留替换体文本）+ 空输出副本人（`keepUnknownBodies=false`）→ 规范化。
2. `evaluateCommandSubstitution` / `expandCommandSubstitutions` / `collapseShellExpansions`：
   - `$(…)` 与反引号内的 echo/printf 按引号感知切词并重建输出；支持多命令分隔符（`;`/`&&`/`||`/`|`/换行，括号深度内不拆分）、ANSI-C 空白转义、子壳 `( … )` 解包。
   - 未知/非 echo/printf 命令（`true`、`:`、重定向-only、子壳等）在空输出副本中产出空串，不把命令名注入词流；保留替换体文本的候选并存，维持 `$(env) | grep HW_ACCESS_KEY` 类检出。
3. `printfOutput`：按 bash printf 语义解析完整转换说明 `%[flags][width][.precision][sb]`（flags 含 `-+ #0'`、width/precision 支持数字与 `*`），应用精度截断与宽度填充（`-`/负宽度左对齐）；单占位符格式串循环复用直至参数耗尽，`%%` 输出 `%` 且不消耗参数。

## 项 4/5/6 一致性

- 项 4/5 由 dev 已合入实现与 #651 测试覆盖，本 PR 不重复实现、不回退。
- 项 6 仓库侧 `TOOL_DEFINITIONS` / `TOOL_SCHEMAS` 静态计数一致（67 对 67）；宿主/框架侧 `tools/list` 计数依赖实际运行环境，无法在仓库内验证，标 `unverified`。

## 测试 seam

- 公开接口：`evaluateCommandRisk` / `evaluateArtifacts` / `evaluateDeployPlan`；不新增内部导出。
- 验收命令：`node --test test/risk-rule-engine.test.ts`、钩子与安全测试、`npm run typecheck`、`npm run lint:js`、`npm run lint:dup`、`npm run build`、`npm run validate`、prettier check。
