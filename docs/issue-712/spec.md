# Issue #712 — adminPass 明文参数在命令阶段告警与脱敏

## 背景

`huaweicloud_hook_check_command` / `evaluateCommandRisk` 对 `hcloud ECS CreateServers --adminPass MyPassword123` 返回 `allow`：

- `cloud-risk-rules.json` 中 `hwc-command-secret-in-arg` 的正则只匹配 `=`/`:` 分隔，空格分隔的明文参数不命中。
- `hwc-command-adminpass-exposure` 仅覆盖 `artifact`/`deploy_plan` 阶段，不覆盖 `command`。
- `risk-rule-engine.mjs` 的 `redactEvidence` 仅识别 `=`/`:` 分隔，空格分隔的密码不会脱敏，会在告警证据中回显。

## 需求

1. `hwc-command-secret-in-arg` 同时支持空格分隔与 `=`/`:` 分隔，severity 维持 `warn`，不误阻断合法 ECS CreateServers。
2. `redactEvidence` 支持空格分隔的密码脱敏（替换为 `<redacted>`）；空格分隔分支仅对 `--` 前缀参数生效，且值不得以 `-` 开头（避免 Operation 名中的 `token` 误吞后续 `--adminPass`，或把下一参数当值）。
3. 测试断言：两种写法均返回 `warn`，返回 JSON 不含明文且含 `<redacted>`；无关命令回归 `allow`。

## 变更范围

- `plugins/huaweicloud-core/safety/rules/cloud-risk-rules.json`
- `plugins/huaweicloud-core/src/risk-rule-engine.mjs`
- `test/risk-rule-engine.test.mjs`
