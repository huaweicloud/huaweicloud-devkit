# Issue #673 — 任务拆解

1. 文档：基于 dev@7c3e76d0ee75 复核项 2/4/5/6，产出 spec/plan/task。
2. 红：在 `test/risk-rule-engine.test.ts` 先补 shell 展开阴影、命令阶段空格/点分 `adminPass`、畸形 JSON 与项 6 计数一致性失败测试，运行单测确认当前实现失败。
3. 绿（项 2）：`risk-rule-engine.ts` 增加 command 阶段 shell 展开阴影候选匹配。
4. 绿（项 4）：`cloud-risk-rules.json` 空格/点分分隔规则 + `redact.ts` 证据空格分隔脱敏。
5. 绿（项 5）：`risk-rule-engine.ts` 对畸形 JSON artifact / 嵌套 deploy_plan 返回 `deny` + `risk=invalid`。
6. 项 6：输出仓库侧 `TOOL_DEFINITIONS`/`TOOL_SCHEMAS`/`tools/list` 计数结论；宿主框架侧标注 `unverified` 并给出复测步骤。
7. 门禁：运行 `node --test test/risk-rule-engine.test.ts`、`npm run typecheck`、`npm run lint`、`npm run validate`；自审查、增量敏感扫描、建 PR 并评论/A2A。
