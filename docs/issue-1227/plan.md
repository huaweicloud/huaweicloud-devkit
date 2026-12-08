# Issue #1227 plan：审批 token 消费后置 + 结果回放

## 方案主线（a）：消费后置

`plugins/huaweicloud-core/src/hcloud-cli.mjs` 在现有 `inspectApprovalToken`
（只读分类）与 `consumeApprovalToken`（一次性消费，向后兼容）之间新增三段式 API：

| 函数                                   | 语义                                                                                               |
| -------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `claimApprovalToken(token)`            | 校验 + 置 `inflightAt`（不写 tombstone），返回 `valid/inflight/already_consumed/expired/not_found` |
| `completeApprovalToken(token, replay)` | 仅成功后调用，写 tombstone（`consumedAt` + 非敏感回放摘要）                                        |
| `releaseApprovalToken(token, failure)` | 执行失败调用，清 `inflightAt` 并记录 `lastFailure`，token 继续可用                                 |

tombstone 结构由 `{consumedAt, createdAt}` 扩展为
`{createdAt, consumedAt, outcome:'succeeded', replay:{ok, exitCode, signal, errorCode?, completedAt}}`，
保留 `argsHash` 便于排查；不写任何 stdout/stderr。

存储仍为 `~/.config/huaweicloud/approvals.json`（0600，read-modify-write + 原子 rename），
不引入新的持久化位置。

## 方案兜底（b）：幂等回放

- 进程内 `Map<token, 首次完整结果>`：同 token 成功后重试直接回放 stdout/stderr/exitCode，
  与首次结果一致。
- 跨进程只能拿到 tombstone 中的非敏感摘要，返回
  `{status:'ok', outcome:'already_processed', ok, exitCode, ... , replayUnavailable:true, note}`，
  明确告知完整输出不可跨进程回放，而不是假装成功却无内容。

## 落点改动

1. `hcloud-cli.mjs`：新增 `claimApprovalToken` / `completeApprovalToken` /
   `releaseApprovalToken`；`inspectApprovalToken` 增加 `inflight` 分类；
   `consumeApprovalToken` 保留（被 hooks/测试使用）。
2. `tools.mjs` `runApprovedCommand`：claim → args 校验（不匹配则 release 后抛错）→
   inflight 同进程 promise 合并 → 执行 → 成功 complete、失败 release（结果加
   `retriable:true`）→ 已消费则回放。
3. `tools.mjs` `runApprovedManifest`：同一顺序语义；只有全批成功才 complete，
   `partial`/失败保留 token，并在结果中注明"重试会重跑整批"。
4. `tools.mjs` `huaweicloud_auth_confirm`：s1 决策与不可重试判定才写 tombstone，
   `partial` 保留 pending；`consumedConfirms` 保存首次结果用于回放。
5. `docs/plan-run-approval-contract.md`：同步三态状态机与回放契约。

## 测试设计（node --test）

新增/加强用例：

1. `runApprovedCommand` 失败 → 同 token 重试成功，第二次拿到真实 stdout 与 exitCode 0。
2. `runApprovedCommand` 成功 → 同 token 重试回放首次结果，且 fake hcloud 的执行计数仍为 1。
3. `runApprovedCommand` 并发同 token → 两个调用者都成功、fake hcloud 只被执行一次。
4. `claim/complete/release` 单元语义：inflight 分类、tombstone 含 replay、release 后恢复 valid。
5. `run_approved_manifest` 部分失败 → 结果 `retriable:true` 且同 token 重试成功。
6. `auth_confirm` 已消费 token 回放首次结果（断言 message 一致）。

断言只用确定性字段（计数、结构），不比较时间戳毫秒值。

## 验证

`node --test test/hcloud-cli.test.mjs test/tools.test.mjs test/cred-reconcile-e2e.test.mjs`
→ `npm test` → `npm run lint` → `npm run validate`。
