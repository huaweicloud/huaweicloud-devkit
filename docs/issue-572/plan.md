# Issue #572 — 方案设计

## 基线与范围

- 开发基线：`dev`（`1726fed8`）；开发分支 `feat/issue-572`。
- 仅修改 B-03、D-2 两处实现 + 对应回归测试与测试 harness 的异步回调支持；不新增接口、不改持久化格式、不动审批门与发布流程。

## B-03 设计（`plugins/huaweicloud-core/src/auth/init-cli.ts`）

- `cmdAuthInit` 在 `const rawStored = readGlobalCredentials();` 之后、`writeGlobalCredentials(...)` 之前调用 `backupGlobalCredentials()`。
- 复用 `auth/credentials.ts` 面导出的既有实现（内部为 `auth/s1-store.ts` 的 `backupGlobalCredentials`），与 `auth_switch persist` 的备份口径一致；无既有 S1 时函数返回 `null`，为空操作，不影响首次 init。
- `writeObsConfig`、KooCLI 写入与 `#920` purge/verify 语义保持不变。

## D-2 设计（`plugins/huaweicloud-core/src/packs/auth/tools.ts` + `src/lib/credentials.ts`）

- 在 `src/lib/credentials.ts` 抽出 R3 拒绝契约 `rejectPersistedSecurityToken()`（返回 `{ status: 'error', error: 'Temporary STS credentials cannot be persisted (R3). Use action=temporary.', scope: 'rejected' }`），`persistCredentials` 与 `persist` 处理器共用同一实现，避免错误契约分叉。
- `handleAuthSwitch` 在 `action === 'temporary'` 分支返回之后、`action === 'persist'` 的 region 校验、`readGlobalCredentialsStrict()` 冲突判定、`backupGlobalCredentials()` 与 `needs_confirmation` 之前：
  - `String(securityToken || '')` 非空时直接返回 `rejectPersistedSecurityToken()`；
  - 若 `importedFromFile`，调用 `clearImportFile()`（与既有不可重试拒绝语义一致）；
  - 不写 `.bak`、不生成 `confirmToken`、不进入 `needs_confirmation`，S1 保持不变。
- `action === 'temporary'` 路径完全不变；无 `securityToken` 的 `persist` 路径维持原有 region 校验、冲突确认、备份与持久化行为。
- 审批门 `assertArgsExecutable` 已有独立的预同意 R3 拒绝，不改动（保持其既有测试与顺序）。

## 测试设计

- `test/auth-credentials.test.ts`：新增 B-03 用例——在隔离 home 中预置旧 S1，设置 `HW_ACCESS_KEY/HW_SECRET_KEY/HW_REGION` 与 fake hcloud 后调用 `cmdAuthInit()`，断言新 S1 落盘、`.bak` 等于旧 S1、`restoreGlobalCredentialsBackup()` 可回滚。
- `test/cred-reconcile-e2e.test.ts`：新增 D-2 用例（直接调用导出的 `AUTH_TOOL_HANDLERS.huaweicloud_auth_switch` 绕过审批门，覆盖处理器路径）：
  - `mode=memory`、存在冲突 S1、携带 `securityToken`：断言 `status=error`、`scope=rejected`、`/R3/`、无 `confirmToken`、无 `.bak`、S1 未变；
  - `mode=import`、导入文件携带 `securityToken`、存在冲突 S1：同上，并断言导入文件被清理。
- `test/auth-credentials-harness.ts`：`withTempHome` 支持返回 Promise 的回调（与 `cred-reconcile-harness.ts` 对齐），供 `await cmdAuthInit()` 使用；同步用例行为不变。
