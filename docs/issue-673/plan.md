# Issue #673 — 方案设计（v2 剩余子项 2/4/5/6）

## 基线复核

- 基线：dev@7c3e76d0ee75。
- 项 2（P0）：`risk-rule-engine.ts` 的 `conditionMatches` 只匹配原文与 `normalizeRuleText`（转义引号折叠），无 shell 展开阴影；`$'\x63'loud`、引号拆分、`$(echo …)`/反引号、`${…}` 与 `${IFS}` 等混淆写法可绕开文本规则。
- 项 4（P1）：`hwc-command-secret-in-arg` 仅覆盖 `=`/`:` 分隔；`redactEvidenceText` 也仅脱敏 `=`/`:` 分隔，空格分隔的 `--adminPass Secret` / `--server.1.adminPass Secret` 无告警且证据回显明文。
- 项 5（P1）：`evaluateArtifacts` / `evaluateDeployPlan` 仅做类型/空值守卫，畸形 JSON 文本（`{not-valid-json!!!`）与畸形嵌套 `plan`（`{{{{`）回到普通规则评估，可能 `allow`。
- 项 6（P1）：仓库侧 `TOOL_DEFINITIONS` 与 `TOOL_SCHEMAS` 均为 67 条；宿主/框架侧 `tools/list` 计数受 `DEVKIT_PACKS` 门控，需外部宿主复测。

## 设计

1. `risk-rule-engine.ts`
   - 引入 `src/safety/shell-text.ts` 的 `decodeAnsiCSpans` / `stripShellQuotes`，在 command 阶段为规则匹配生成候选阴影：去行续接、ANSI-C 解码、去 shell 引号、简单 `$(echo/printf …)` 与反引号内容还原、`${VAR:-default}` 取默认值、`${VAR}`/`$VAR` 去除、`${IFS}` 展开为空白；证据与展示继续使用原文。
   - 候选阴影按 context 字段缓存，避免多规则重复计算；`raw` 优先匹配，不改 hook 签名。
   - `evaluateArtifacts` 对看起来是 JSON 文档（`{`/`[` 开头）但 `JSON.parse` 失败的 `content` 返回 `invalidRiskResult`（`deny` + `risk=invalid`）。
   - `evaluateDeployPlan` 对畸形 JSON 文本及对象/数组内部嵌套的畸形 JSON 字符串返回 `invalidRiskResult`。
   - JSON 合法性校验尝试原文与 `normalizeRuleText` 规范化后的原文，保留既有转义引号 JSON 用例语义。
2. `safety/rules/cloud-risk-rules.json`
   - `hwc-command-secret-in-arg` 第二条件分隔符改为 `(?:\s*[=:]\s*|\s+(?!-))`，覆盖空格分隔与点分前缀，并保留 `[^\s<]` 的占位符豁免与 `(?!-)` 的下一参数豁免。
3. `src/safety/redact.ts`
   - 证据脱敏新增空格分隔参数分支（仅 `--` 前缀、允许点分前缀、值不以 `-` 开头），与 `#1268`（当前未合入 dev）语义对齐。
4. `test/risk-rule-engine.test.ts`
   - 补项 2 混淆/明文对照用例、项 4 warn+`<redacted>`+占位符用例、项 5 畸形 JSON/嵌套 plan 用例与项 6 仓库侧定义/模式计数一致性用例。

## 测试 seam

- 公开接口：`evaluateCommandRisk` / `evaluateArtifacts` / `evaluateDeployPlan`；不新增内部导出。
- 验收命令：`node --test test/risk-rule-engine.test.ts`、`npm run typecheck`、`npm run lint`、`npm run validate`。
