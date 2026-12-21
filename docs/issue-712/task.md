# Issue #712 — 任务拆解

1. 先提交失败测试：空格/等号 `--adminPass` 均 `warn`、证据脱敏、无关命令 `allow` 回归；review 回归补 `KeystoneCreateUserToken --adminPass Secret123` / `--secret xxx` 不泄漏、无值旗标 `--password --region=...` 边界。
2. 修正 `hwc-command-secret-in-arg` 正则（空格分隔值加 `(?!-)`）。
3. 扩展 `redactEvidence` 支持空格分隔，仅限 `--` 前缀参数且值不以 `-` 开头。
4. 运行 `node --test test/risk-rule-engine.test.mjs` 与全量 `npm test`，确保通过。
