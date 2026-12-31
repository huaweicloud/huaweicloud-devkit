# Issue #572 — 任务拆解

1. 红：在 `test/auth-credentials.test.ts` 补 B-03 用例（`auth init` 重跑后 `.bak` 保留旧 S1 且可回滚）；在 `test/cred-reconcile-e2e.test.ts` 补 D-2 用例（memory/import 携带 `securityToken` 的 persist 直接 R3 拒绝、无 `.bak`、无 `confirmToken`、S1 不变、导入文件清理）。确认新增用例在未修复代码上失败。
2. 绿（B-03）：`auth/init-cli.ts` 在 `writeGlobalCredentials` 前调用 `backupGlobalCredentials()`。
3. 绿（D-2）：`lib/credentials.ts` 抽出 R3 拒绝契约；`packs/auth/tools.ts` 的 `persist` 分支在 region 校验/冲突判定/备份/确认前先行 R3 拒绝，并清理导入文件（`fromImport`）。
4. 回归：运行 `node --experimental-test-module-mocks --test test/auth-credentials.test.ts test/cred-reconcile-e2e.test.ts` 与相关既有 auth/审批/结构测试。
5. 文档：`docs/issue-572/spec.md`、`plan.md`、`task.md` 与实现、范围保持一致。
6. 自审查：5 轴代码审查 + 开源前置增量检查（无关内容黑名单、敏感信息增量扫描）。
7. 门禁：`npm run typecheck`、`npm run lint`、`npm run validate`、`npm run test`（含 install 家族全量）。
8. 推送 `feat/issue-572`、创建 PR（base=`dev`）、Issue 评论告知、A2A 通知 QA、`grape tasks complete` 收尾。
