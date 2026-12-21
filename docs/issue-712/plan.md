# Issue #712 — 方案设计

## 规则修改

`hwc-command-secret-in-arg` 的第二段正则由：

```
(--adminPass|--password|--secret|--token)\s*[=:]\s*[^\s<]
```

改为：

```
--(?:[\w-]+\.)*(?:admin[_-]?pass|password|secret|token)(?:\s*[=:]\s*|\s+)[^\s<]
```

- 兼容 `--adminPass xxx`（空格分隔）与 `--adminPass=xxx` / `--adminPass:xxx`
- 兼容带前缀的点分参数（如 `--server.adminPass=...`）与 `admin_pass` / `admin-pass` 变体
- `[^\s<]` 保留占位符（如 `<password>`）不触发规则
- `all` 条件中的 `\bhcloud\b`、`stages: ["command"]`、`severity: "warn"` 不变

## 脱敏修改

`redactEvidence` 第一段正则的分隔符 `\s*[:=]\s*` 扩展为 `(?:\s*[:=]\s*|\s+)`，使空格分隔的 `--adminPass MyPassword123` 也匹配并替换为 `<redacted>`。

## 测试 seam

公开接口 `evaluateCommandRisk`，在 `test/risk-rule-engine.test.mjs` 增加空格/等号两种命令断言与 allow 回归。