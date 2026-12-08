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

1. `approvedByUser === true`
2. `approvalToken` is valid and not expired (5 minute TTL)
3. `args` JSON-serialized form matches the stored args from plan

If all checks pass, the stored args are used to execute `runHcloud`.

#### Token lifecycle states (D4-24 precise JSON contract, #745; deferred consumption #1227)

A token transitions through these states. Non-success states return a
structured JSON result (they do **not** throw a generic Error) so clients
can machine-assert each case:

| State              | Trigger                                                                 | Result shape                                                                                                                                                |
| ------------------ | ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `valid`            | token exists, not expired, not yet claimed                              | normal execution result                                                                                                                                     |
| `inflight`         | the token is executing right now (concurrent submission)                | same-process: the first run's result with `outcome: 'already_processed'`; cross-process: `{ status: 'error', code: 'SUBMIT_IN_PROGRESS', retriable: true }` |
| `expired`          | `createdAt` is past `APPROVAL_TTL_MS` (5 min)                           | `{ status: 'rejected', code: 'CONFIRM_TOKEN_EXPIRED' }`                                                                                                     |
| `already_consumed` | token already succeeded; a repeat submission replays the result         | `{ status: 'ok', outcome: 'already_processed', ...first result }`                                                                                           |
| `not_found`        | token was never created (typo / unknown / pruned past tombstone window) | `{ status: 'rejected', code: 'CONFIRM_TOKEN_NOT_FOUND' }`                                                                                                   |

Consumption is **deferred until the side effect succeeded** (#1227). The run
first claims the token (an `inflightAt` lock, no tombstone), and only a
successful execution writes the tombstone (`{ consumedAt, createdAt, outcome: 'succeeded', replay }`).
A failed execution calls `releaseApprovalToken`, which clears the lock and
records `lastFailure`, so the same token stays retryable — retrying a failed
submission re-executes it instead of returning `already_processed` with no
result. Failure results carry `retriable: true` and `approvalTokenRetained: true`.

The tombstone's `replay` holds a non-sensitive summary (`ok`, `exitCode`,
`signal`, `errorCode`, `completedAt`) so a repeat never reports success with
nothing to show. Full command output is replayed from an in-process cache only:
it is never written to the approval file, which would persist credentials the
redactor does not recognise. A repeat handled by another process therefore
returns the recorded summary plus `replayUnavailable: true`.

Tombstones age out past `APPROVAL_TTL_MS` via the normal prune sweep.

`huaweicloud_auth_confirm` follows the same contract: a repeat call with an
already-consumed `confirmToken` replays the recorded result with
`outcome: 'already_processed'`, and an unknown token returns
`{ status: 'rejected', code: 'CONFIRM_TOKEN_NOT_FOUND' }`. A retryable
`partial` persist keeps the token pending (`retriable: true`) instead of
burning it.

## Implementation

### Token Storage

Tokens are stored in an in-memory `Map` in the MCP server process:

```js
const approvalStore = new Map(); // token → { rawArgs, createdAt }
const APPROVAL_TTL_MS = 5 * 60_000; // 5 minutes
```

- Token is a UUID v4
- Tokens are claimed for one execution at a time (`inflightAt`), consumed only
  after success, and released after failure so the retry path stays open
- Tokens expire after 5 minutes
- Periodic cleanup runs every 20 stored tokens

### Key Functions

| Function                       | Location         | Purpose                                               |
| ------------------------------ | ---------------- | ----------------------------------------------------- |
| `createApprovalToken(rawArgs)` | `hcloud-cli.mjs` | Stores args, returns token                            |
| `inspectApprovalToken(token)`  | `hcloud-cli.mjs` | Classifies token state without taking the lock        |
| `claimApprovalToken(token)`    | `hcloud-cli.mjs` | Validates and takes the execution lock (no tombstone) |
| `completeApprovalToken(...)`   | `hcloud-cli.mjs` | Writes the tombstone plus replay summary on success   |
| `releaseApprovalToken(...)`    | `hcloud-cli.mjs` | Clears the lock and records the failure on failure    |
| `consumeApprovalToken(token)`  | `hcloud-cli.mjs` | Legacy single-use consume, kept for back-compat       |
| `planHcloudCommand()`          | `hcloud-cli.mjs` | Returns `approvalToken` in result                     |
| `runApprovedCommand()`         | `tools.mjs`      | Claims, executes, then completes or releases          |

## Why Token Instead of String Comparison

Previous design compared `approvedCommand` string with `plan.command` string. This failed when:

1. Secrets were redacted (`<redacted>` ≠ real value)
2. JSON parameters had different escaping (`\"` vs `"`)
3. Shell quoting changed between plan and run context

Token-based approval eliminates the string round-trip entirely. Args stay in their original structured format from plan to execution.

## Anti-Patterns

❌ Do NOT add new `--key=<redacted>` normalization rules to the comparison logic.

❌ Do NOT attempt to match `approvedCommand` string against `plan.command`.

❌ Do NOT store approval tokens in files or external storage. In-memory Map is sufficient.

## Migration

New tools using this pattern should follow the same contract:

1. Planning function returns `approvalToken`
2. Execution function accepts `approvalToken` and validates via `consumeApprovalToken`
