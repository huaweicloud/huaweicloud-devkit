# Issue #673 — 任务拆解

1. 同步最新 dev@b5b4209a 并解冲突，保留 #1303/#791 已合入实现；范围收敛为仅保留项 2 独特缺口与必要文档。
2. 红：在 `test/risk-rule-engine.test.ts` 补无输出命令替换（`true`/`:`/重定向/子壳/反引号）与 printf flag/width/precision 等价串 + 明文对照组回归用例（断言 decision 相同且命中同一规则）。
3. 绿（项 2 空输出）：未知命令替换在空输出副本产出空串，与保留替换体文本候选并存，不注入命令名。
4. 绿（项 2 printf）：`printfOutput` 支持 flags、width、precision 与 `*`，保持格式复用与 `%%` 不消耗参数。
5. 项 4/5：与 dev 保持一致，不回退、不重复；项 6：仓库侧计数核对，宿主侧标 `unverified`。
6. 门禁：`node --test test/risk-rule-engine.test.ts`、相关 hook/safety 测试、`npm run typecheck`、`npm run lint:js`、`npm run lint:dup -- --reporters silent --baseline .jscpd-baseline.json --fail-on-new-clones 0 --fail-on-empty`、`npm run build`、`npm run validate`、prettier check。
7. 推送 `feat/issue-673`，回读 PR #1301 mergeable/diff，更新 PR 评论并 A2A 通知 QA 复审。
