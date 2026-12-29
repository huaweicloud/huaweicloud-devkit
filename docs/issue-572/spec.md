# Issue #572 — 需求文档（Spec v2 范围收敛：B-03、D-2）

## 背景

AK/SK 登录凭证架构 v4 专项测试报告列出 5 项缺陷/偏差；其中 D-1（密文指纹误报）已由 #533 修复，C-05 / F-04 / H-05 不在本轮范围。本单在 dev 基线（`1726fed8`）上收敛为两项真实 auth 缺陷：

- **B-03**：`auth init` 重跑时 `cmdAuthInit` 直接 `writeGlobalCredentials` 覆盖全局凭据 S1，写入前未调用 `backupGlobalCredentials`，既有凭据有丢失风险。
- **D-2**：携带 `securityToken` 的导入/持久化请求，R3 拒绝发生在冲突判定与 `backupGlobalCredentials` 之后（直到 `persistCredentials` 入口才拒绝）；临时 STS 本不可持久化，却触发无谓 `.bak` 与错误的 `needs_confirmation`/`confirmToken` 流程。

## 范围

### In Scope

- B-03：`plugins/huaweicloud-core/src/auth/init-cli.ts` 的 `cmdAuthInit` 在 `writeGlobalCredentials` 前调用 `backupGlobalCredentials()`（复用 `auth/s1-store.ts` 既有实现；无既有凭据时返回 `null` 为空操作）。
- D-2：`plugins/huaweicloud-core/src/packs/auth/tools.ts` 的 `action === 'persist'` 分支在冲突判定（`readGlobalCredentialsStrict`）、`backupGlobalCredentials`、`needs_confirmation` 之前先按 R3 拒绝 `securityToken` 非空请求，复用 `persistCredentials` 的 R3 错误契约（`status: 'error'`、`scope: 'rejected'`）；`fromImport` 来源按不可重试拒绝清理导入文件。
- 回归测试：`test/auth-credentials.test.ts`（B-03）、`test/cred-reconcile-e2e.test.ts`（D-2），以及测试隔离 harness 的异步回调支持。

### Out of Scope

- D-1 密文指纹误报（已随 #533 修复，保留现状）。
- C-05 `auth sync` 非 TTY 守卫、F-04 `auth status` 诊断输出扩展、H-05 R8 多 profile。
- `action='temporary'` 使用 `securityToken` 的既有能力保持不变。

## 验收标准

- `auth init` 重跑后 `credentials.json.bak` 等于上一次 S1，`restoreGlobalCredentialsBackup` 可回滚。
- 携带 `securityToken` 的持久化/导入直接返回 R3 拒绝，不写 `.bak`、不产生 `confirmToken`/`needs_confirmation`；导入文件按不可重试拒绝语义清理。
- 保留 D-1 修复与其它既有 auth 行为，无无关范围改动。
- `npm run typecheck`、`npm run lint`、`npm run validate`、`npm run test` 全绿。

## DoD（可判定条目与证据）

| ID    | 要求                     | 判定/证据                                                                                                                                                |
| ----- | ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| acc-1 | 验收标准逐条实现并留证据 | 每条验收项映射改动位置 + 测试用例；复测命令 `node --experimental-test-module-mocks --test test/auth-credentials.test.ts test/cred-reconcile-e2e.test.ts` |
| acc-2 | 相关检查全绿             | `npm run typecheck`、`npm run lint`、`npm run validate`、`npm run test` 全绿，PR CI checks 可追溯                                                        |
| acc-3 | 独立审查通过             | QA 审查无 P0/P1 阻塞 findings                                                                                                                            |
| acc-4 | 人工确认                 | PR 已合入或维护者明确验收通过                                                                                                                            |
| gr-1  | 安全/审批红线            | 不将凭据/密钥写入代码、日志或评论；不绕过或修改受保护路径/审批分类器                                                                                     |
| gr-2  | 证据真实                 | 不跳过失败测试、不隐瞒或伪造证据；证据不足标 `unverified`                                                                                                |
| gr-3  | 范围不越界               | 仅改 B-03/D-2 两处及对应测试，不实现 C-05/F-04/H-05，不动发布流水线与无关仓                                                                              |
