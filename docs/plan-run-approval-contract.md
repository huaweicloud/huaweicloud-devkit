# Plan-Run Approval Contract

## Overview

The `planHcloudCommand` → `runApprovedCommand` workflow uses a **token-based approval** mechanism instead of string comparison. This eliminates mismatches caused by shell quoting, JSON escaping, credential redaction, and special character handling.

## Contract

### 1. `planHcloudCommand(args)` → `{ approvalToken, args, command, ... }`

The plan step returns an `approvalToken` alongside the display information. The token is a random UUID that links the plan to a stored args array.

```
plan → { approvalToken: "uuid-xxx", command: "...", args: [...], ... }
```

### 2. Agent presents the plan to the user and collects approval

The agent may show `command` to the user for review. The agent MUST NOT attempt to construct or modify the args array.

### 3. `runApprovedCommand({ approvalToken, args, approvedByUser })` → result

The run step validates:

1. `approvalToken` is valid, not expired, not consumed, and was minted in the current host session
2. `args` JSON-serialized form matches the stored args from plan
3. A host/answerer one-time confirmation exists for this exact token and host session

`approvedByUser` remains a required compatibility/display field, but it is **not** consulted for authorization. If checks 1-2 pass but no confirmation channel is reachable, the run is rejected with `CONFIRM_CHANNEL_UNAVAILABLE` and no `hcloud` process is spawned.

#### Host confirmation channel (#558 S1)

The model cannot release a write. The release signal must come from the host side:

- **Pushed grant**: the host/answerer calls the MCP method `huaweicloud/confirm` with `{ "approvalToken": "<token>" }` after the user approves. The server stores a one-time grant keyed by token + host-session hash (2-minute grant TTL).
- **In-process answerer**: an embedding host (or tests) registers an async answerer via `registerHostAnswerer(fn)` that receives `{ approvalToken, hostSessionId, kind }` and returns `true` to grant.

Both are one-time and bound to the token. If the host supports neither, the write path is fail-closed.

#### Host session binding (#558 S2)

`createApprovalToken(rawArgs, { hostSessionId })` stores `sessionHash = sha256("session:" + hostSessionId)`. The host session is resolved from, in order: the MCP `initialize` `hostSessionId` / transport session, the `HUAWEICLOUD_HOST_SESSION` environment variable, then the empty marker. Only the hash is persisted — never the raw session id.

Consuming a token whose stored `sessionHash` differs from the current session returns `CONFIRM_TOKEN_SESSION_MISMATCH`. A legitimate plan→run in the same host session still succeeds.

#### Token lifecycle states (D4-24 precise JSON contract, #745)

A token transitions through these states. Non-success states return a
structured JSON result (they do **not** throw a generic Error) so clients
can machine-assert each case:

| State              | Trigger                                                                 | Result shape                                                     |
| ------------------ | ----------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `valid`            | token exists, not expired, not consumed, session matches                | normal execution result                                          |
| `expired`          | `createdAt` is past `APPROVAL_TTL_MS` (5 min)                           | `{ status: 'rejected', code: 'CONFIRM_TOKEN_EXPIRED' }`          |
| `already_consumed` | same token submitted a second time                                      | `{ status: 'ok', outcome: 'already_processed' }`                 |
| `not_found`        | token was never created (typo / unknown / pruned past tombstone window) | `{ status: 'rejected', code: 'CONFIRM_TOKEN_NOT_FOUND' }`        |
| `session_mismatch` | token minted in a different host session (#558 S2)                      | `{ status: 'rejected', code: 'CONFIRM_TOKEN_SESSION_MISMATCH' }` |

Additional rejection codes for the confirmation gate (#558 S1):

| Situation                             | Result shape                                                  |
| ------------------------------------- | ------------------------------------------------------------- |
| no host/answerer channel is reachable | `{ status: 'rejected', code: 'CONFIRM_CHANNEL_UNAVAILABLE' }` |
| channel exists but declined the token | `{ status: 'rejected', code: 'CONFIRM_REJECTED' }`            |

A consumed token leaves a **tombstone** (`{ consumedAt, createdAt }`) in the
approval store so a second submission is classified as `already_consumed`
rather than `not_found`. Tombstones age out past `APPROVAL_TTL_MS` via the
normal prune sweep.

`huaweicloud_auth_confirm` follows the same contract: a repeat call with an
already-consumed `confirmToken` returns `{ status: 'ok', outcome: 'already_processed' }`,
and an unknown token returns `{ status: 'rejected', code: 'CONFIRM_TOKEN_NOT_FOUND' }`.

## Implementation

### Token Storage

Tokens are persisted to a per-user JSON file (`~/.config/huaweicloud/approvals.json`, overridable via `HUAWEICLOUD_HOME`) so plan and run can land in different processes (#578). The file is written `0600` with an atomic `rename`.

```js
// token → { argsHash, argsRedacted, sessionHash, createdAt }
```

- Token is a UUID v4
- Tokens are single-use (consumed on first retrieval)
- Tokens expire after 5 minutes
- Only `argsHash`, the redacted args, and `sessionHash` are stored — never raw args or the raw host session id
- Tombstones (`{ consumedAt, createdAt }`) age out past `APPROVAL_TTL_MS`

### Key Functions

| Function                            | Location           | Purpose                                           |
| ----------------------------------- | ------------------ | ------------------------------------------------- |
| `createApprovalToken(rawArgs, ctx)` | `hcloud-cli.mjs`   | Stores args + session hash, returns token         |
| `inspectApprovalToken(token, ctx)`  | `hcloud-cli.mjs`   | Classifies token state without consuming it       |
| `consumeApprovalToken(token, ctx)`  | `hcloud-cli.mjs`   | Validates session, returns args, writes tombstone |
| `requestHostConfirmation(req)`      | `host-confirm.mjs` | Consumes a host grant or asks the answerer        |
| `planHcloudCommand()`               | `hcloud-cli.mjs`   | Returns `approvalToken` in result                 |
| `runApprovedCommand()`              | `tools.mjs`        | Validates token/session/confirmation, executes    |

## Why Token Instead of String Comparison

Previous design compared `approvedCommand` string with `plan.command` string. This failed when:

1. Secrets were redacted (`<redacted>` ≠ real value)
2. JSON parameters had different escaping (`\"` vs `"`)
3. Shell quoting changed between plan and run context

Token-based approval eliminates the string round-trip entirely. Args stay in their original structured format from plan to execution.

## Anti-Patterns

❌ Do NOT add new `--key=<redacted>` normalization rules to the comparison logic.

❌ Do NOT attempt to match `approvedCommand` string against `plan.command`.

❌ Do NOT treat `approvedByUser` (a model-supplied field) as an approval signal.

❌ Do NOT persist raw args, raw host session ids, or secrets in the approval store.

## Migration

New tools using this pattern should follow the same contract:

1. Planning function returns `approvalToken`
2. Execution function accepts `approvalToken` and validates via `consumeApprovalToken`
