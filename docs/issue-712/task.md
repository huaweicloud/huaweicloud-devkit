# Issue #712 — 任务拆解

1. 先提交失败测试：空格/等号 `--adminPass` 均 `warn`、证据脱敏、无关命令 `allow` 回归。
2. 修正 `hwc-command-secret-in-arg` 正则。
3. 扩展 `redactEvidence` 支持空格分隔。
4. 运行 `node --test test/risk-rule-engine.test.mjs` 与全量 `npm test`，确保通过。