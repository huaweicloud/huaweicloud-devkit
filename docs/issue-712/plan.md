# Issue #712 — 方案设计

## 规则修改

`hwc-command-secret-in-arg` 的第二段正则由：

```
(--adminPass|--password|--secret|--token)\s*[=:]\s*[^\s<]
```

改为：

```
--(?:[\w-]+\.)*(?:admin[_-]?pass|password|secret|token)(?:\s*[=:]\s*|\s+(?!-))[^\s<]
```

- 兼容 `--adminPass xxx`（空格分隔）与 `--adminPass=xxx` / `--adminPass:xxx`
- 空格分隔值不得以 `-` 开头，避免把下一个参数（如 `--region=...`）当作值误报
- 兼容带前缀的点分参数（如 `--server.adminPass=...`）与 `admin_pass` / `admin-pass` 变体
- `[^\s<]` 保留占位符（如 `<password>`）不触发规则
- `all` 条件中的 `\bhcloud\b`、`stages: ["command"]`、`severity: "warn"` 不变

## 脱敏修改

`redactEvidence` 保留 `\s*[:=]\s*` 分支；新增空格分隔分支仅匹配 `--` 前缀参数（允许点分前缀），且值不得以 `-` 开头：

```js
/(--(?:[\w-]+\.)*(?:access[_-]?key|...|admin[_-]?pass|credential)\s+)(?!-)(("[^"]*"|'[^']*'|[^\s,;]+))/gi;
```

- 避免 Operation 名中的裸 `token`（如 `KeystoneCreateUserToken`）命中并吞掉后续 `--adminPass`，导致真实密码残留明文
- 无值旗标后紧跟下一参数（如 `--password --region=...`）不作为值脱敏，规则侧 `\s+(?!-)` 同步收紧
- `hwc-command-secret-in-arg` 空格分隔分支同样加 `(?!-)`，避免把下一个参数当作值误报

## 测试 seam

公开接口 `evaluateCommandRisk`，在 `test/risk-rule-engine.test.mjs` 增加空格/等号两种命令断言与 allow 回归。
