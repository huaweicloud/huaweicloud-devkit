# Issue #1227 task：审批 token 消费后置与结果回放

## T1 · token 三态生命周期（hcloud-cli.mjs）

- [ ] `claimApprovalToken(token)`：校验 + `inflightAt` 锁，不写 tombstone
- [ ] `completeApprovalToken(token, replay)`：成功后写 tombstone + 非敏感摘要
- [ ] `releaseApprovalToken(token, failure)`：失败后清 inflight、记 `lastFailure`
- [ ] `inspectApprovalToken` 增加 `inflight` 分类（其余四态不变）
- [ ] `consumeApprovalToken` 向后兼容保留

## T2 · run_approved_command / manifest（tools.mjs）

- [ ] claim 前置，args 校验失败先 release 再抛错
- [ ] 同进程 inflight promise 合并（并发同 token 只执行一次）
- [ ] 成功 complete + 进程内完整结果缓存；失败 release + `retriable:true`
- [ ] already_consumed 回放：本进程完整结果 / 跨进程非敏感摘要 + `replayUnavailable`
- [ ] manifest 全批成功才 complete，`partial` 保留 token 并注明重试会重跑整批

## T3 · auth_confirm 消费后置（tools.mjs）

- [ ] `partial` 保留 pending，允许重试
- [ ] s1 决策与不可重试判定才写 tombstone
- [ ] `consumedConfirms` 保存首次结果，重试回放

## T4 · 测试

- [ ] 失败 → 同 token 重试成功
- [ ] 成功 → 重试回放且只执行一次
- [ ] 并发同 token 只执行一次
- [ ] claim/complete/release 单元语义
- [ ] manifest 部分失败 → 重试成功
- [ ] auth_confirm 回放首次结果

## T5 · 文档与门禁

- [ ] 同步 `docs/plan-run-approval-contract.md`
- [ ] `node --test` 相关文件 → `npm test` → `npm run lint` → `npm run validate`
- [ ] 原子提交 → PR（base=dev）→ Issue 评论 → A2A QA
