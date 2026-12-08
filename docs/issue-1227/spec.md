# Issue #1227 spec：审批 token 消费后置与结果回放

## 背景

Issue #1227 由 VOD 用户反馈自动创建：上报失败后，插件已先消费确认 token，
用户用同一 token 重试得到 `outcome=already_processed`，却拿不到首次结果
（voiceId/sourceId），即"已处理状态"与"结果不可取回"不一致。

`huaweicloud_submit_feedback` 不是本仓工具名，但同一缺陷模型在本仓 core 插件
的审批 token 链路上完整存在，且 `area/core` 标签已把修复落点定在本仓：

- `runApprovedCommand`（`tools.mjs`）：`consumeApprovalToken` 在 `runHcloud`
  之前执行 —— 命令失败/超时/空回报时 token 已落 tombstone，重试直接短路为
  `{status:'ok', outcome:'already_processed'}`，真实结果（stdout/exitCode）
  永久丢失。
- `runApprovedManifest`：同一顺序缺陷，批量中任一条失败后整批 token 被烧掉。
- `huaweicloud_auth_confirm`：`pendingConfirms` 在 `persistCredentials` 之前
  就被迁移到 `consumedConfirms`，`partial`（S1 已写、镜像失败）这种可重试结果
  重试时同样只剩 `already_processed`。

## 目标状态机

`pending`（token 已签发，未成功执行）→ `submitting`（inflight 锁，防并发重复提交）
→ `succeeded`（执行成功，此时才写 tombstone 并持久化可回放摘要）
或 `failed`（执行失败，token 保留可重试，并记录失败原因）。

## 契约

| 场景                | 返回                                                                                                                             |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| 首次成功            | 原执行结果 `{ok:true, ...}`，附加 `approved:true, plan`                                                                          |
| 成功后同 token 重试 | `{...首次结果, status:'ok', outcome:'already_processed'}`（本进程内回放完整结果；跨进程回放持久化摘要）                          |
| 执行失败（首次）    | 原失败结果 + `retriable:true, approvalTokenRetained:true`，token 仍有效                                                          |
| 失败后同 token 重试 | 正常重新执行，可成功并拿到真实结果                                                                                               |
| 并发同 token        | 同进程仅一次远端提交，两个调用者拿到同一结果；跨进程 inflight 返回 `{status:'error', code:'SUBMIT_IN_PROGRESS', retriable:true}` |
| token 不存在/过期   | 维持 `{status:'rejected', code:'CONFIRM_TOKEN_NOT_FOUND'                                                                         | 'CONFIRM_TOKEN_EXPIRED'}` |

`huaweicloud_auth_confirm` 同步收敛：`s1` 决策与不可重试判定（如 STS R3 拒绝）
写 tombstone，`partial` 保留 pending 允许重试；已消费 token 重试回放首次结果。

## 安全边界

`approvals.json` 仍只存 args 的 sha256、redacted 形式与本次新增的**非敏感摘要**
（ok/exitCode/signal/时间戳）。命令输出（stdout/stderr）只在本进程内存中回放，
不落盘，避免把可能含凭据的输出写进审批文件。

## 验收

1. 失败后同一 token 重试可成功并拿到真实结果；
2. 成功后重试返回一致结果，且远端只执行一次；
3. 并发同 token 只产生一次执行；
4. 过期/未知 token 返回精确错误码（行为不变）；
5. `node --test` 覆盖"失败→重试成功""成功→重复重试""并发同 token"三组用例。
