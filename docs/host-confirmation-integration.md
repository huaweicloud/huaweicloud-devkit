# Host Confirmation Integration (#558)

## Why this exists

Issue #558: a headless host can run the agent with `approval=ask`, but the MCP
server is a **separate process**. The PreToolUse hook only guards the host's own
tool calls, so a model-supplied `approvedByUser: true` used to release a real
`hcloud` write with no human in the loop. From this release the MCP write path
releases only on a **host/answerer one-time confirmation** bound to the
`approvalToken` and to the host session. `approvedByUser` is still accepted (and
still required by the schema) but is display/compatibility only.

Consequence to expect immediately after upgrading: every
`huaweicloud_run_approved_command` / `huaweicloud_run_approved_manifest` call
returns

```json
{ "status": "rejected", "code": "CONFIRM_CHANNEL_UNAVAILABLE" }
```

until the host is wired up (see [Migration](#migration)). This is the intended
fail-closed default, not a bug.

## Contract

### Method: `huaweicloud/confirm`

Called by the **host**, never by the model, after the user approved the exact
plan. Transport: the same MCP connection the host uses for `tools/call`.

Request:

```json
{
  "jsonrpc": "2.0",
  "id": 7,
  "method": "huaweicloud/confirm",
  "params": { "approvalToken": "<token from plan>", "kind": "command" }
}
```

- `approvalToken` (required, string) — the token returned by
  `huaweicloud_plan_cli_command` / `huaweicloud_plan_manifest`.
- `kind` (optional, `command` | `manifest`, default `command`) — recorded for
  auditability; it does not widen what the token can release.

Response:

```json
{
  "jsonrpc": "2.0",
  "id": 7,
  "result": { "acknowledged": true, "approvalToken": "<token>", "kind": "command", "expiresInMs": 120000 }
}
```

Errors: `-32602` (`approvalToken` missing). MCP `initialize` also accepts
`params.hostSessionId` so a grant and the later write share one session.

### Grant lifetime and single use

- Grant TTL is **120 s** (`CONFIRM_GRANT_TTL_MS`). A grant older than that is
  silently dead; the next call is `CONFIRM_CHANNEL_UNAVAILABLE`.
- A grant is **consumed only after the approval token is consumed**. If the token
  turns out expired / from another session, the grant survives so the user's
  approval is not burned by a failing retry (fixes the narrow race in #558 L2).
- Grants are keyed by `sha256("session:" + hostSessionId) + "|" + approvalToken`
  and persisted to `$HUAWEICLOUD_HOME/.config/huaweicloud/confirm-grants.json`
  (mode `0600`, atomic rename), next to the approval tokens. Host and MCP server
  may therefore be **different processes** (fixes #558 M1); they only have to
  agree on `HUAWEICLOUD_HOME` and on the host session id.

### Host session id (S2 / #558 M2)

Resolution order, in `resolveHostSessionId`:

1. `initialize` `params.hostSessionId` (stdio and streamable-HTTP transports)
2. the transport's own session (`mcp-session-id` header on the HTTP transport)
3. the `HUAWEICLOUD_HOST_SESSION` environment variable of the MCP server process
4. the empty marker `""`

Only the hash is stored, never the raw id. **Caveat (honest statement of what
S2 does today):** on the default stdio transport with no injected id, step 4
yields one constant marker for every session, so tokens minted in one stdio
session stay usable by another of the same user. Cross-session isolation is real
only once the host injects a per-session id (upstream DSH work, S3). Do not
describe S2 as session isolation for stdio until then.

### Trust boundary (L1)

`huaweicloud/confirm` is **not authenticated beyond the transport**:

- stdio — reachable by whatever owns the child process pipes, i.e. the host (or
  anything that can spawn the server). No token, no signature.
- streamable HTTP — reachable by anyone who can talk to the listening port;
  `mcp-session-id` is an identifier, not a credential.

Therefore: bind the HTTP transport to loopback, keep the server's auth/password
mode on for shared machines, and never expose a generic "call an arbitrary MCP
method" tool to the model — the model must be unable to reach `huaweicloud/confirm`.
The guarantee is exactly "the release signal comes from outside the model's tool
surface", not "the release signal is cryptographically attested".

The same boundary applies to the grant store: because grants are persisted
(`0600` under `$HUAWEICLOUD_HOME`) so a separate MCP process can see them, any
other process running as the same OS user can read the store or write a grant
into it. The security boundary is the OS user account — the same assumption that
already applies to the persisted approval tokens — not a per-process secret.

## Integration modes

### A. Zero-code fallback (any host, including headless)

The user (or the host's own approval UI) runs the CLI. It writes the same
persisted grant, so a separate MCP process picks it up:

```bash
# after the plan showed the exact command and the user approved it
npx huaweicloud-devkit confirm <approvalToken>
# optional: match a host that injected a session id
npx huaweicloud-devkit confirm <approvalToken> --session <hostSessionId> --kind manifest
```

`HUAWEICLOUD_HOME` and `HUAWEICLOUD_HOST_SESSION` must match the MCP server
process, otherwise the session hash differs and the write stays rejected.

### B. Host calls the MCP method

Preferred. After the host's own approval dialog returns, the host issues
`huaweicloud/confirm`, then `tools/call` for the write tool on the same session:

```js
// pseudo-adapter inside the host
const plan = await mcp.call('tools/call', {
  name: 'huaweicloud_plan_cli_command',
  arguments: { args, allowWrites: true },
});
const approved = await host.promptApproval(plan.result.command); // human gate
if (approved) {
  await mcp.call('huaweicloud/confirm', { approvalToken: plan.result.approvalToken });
  await mcp.call('tools/call', {
    name: 'huaweicloud_run_approved_command',
    arguments: { args, approvalToken: plan.result.approvalToken, approvedByUser: true },
  });
}
```

### C. In-process answerer (embedding hosts, tests)

When the MCP server is embedded in the host's own process:

```js
import { registerHostAnswerer } from './host-confirm.mjs';

registerHostAnswerer(async ({ approvalToken, hostSessionId, kind }) => host.prompt(approvalToken));
```

Returning `true` grants; anything else (or a throw) produces
`CONFIRM_REJECTED`. Not usable from a separate process — grants do not cross the
answerer boundary, use mode A or B there.

## Per-host status

No adapter in this repository calls `huaweicloud/confirm` yet; each host below
has to add it (mode B) or rely on mode A/C:

| Host                                             | Where the adapter goes                                                        | Status          |
| ------------------------------------------------ | ----------------------------------------------------------------------------- | --------------- |
| OpenCode (`integrations/opencode/`)              | host plugin hook around MCP tool calls                                        | not implemented |
| Codex (`plugins/huaweicloud-core/.codex-plugin`) | PreToolUse hook is host-side only; needs MCP method call                      | not implemented |
| Claude Code (`.claude-plugin`)                   | MCP client wrapper / slash command                                            | not implemented |
| Cursor (`.cursor-plugin`)                        | MCP client wrapper                                                            | not implemented |
| WorkBuddy (`.workbuddy-plugin`)                  | MCP client wrapper                                                            | not implemented |
| Hermes (`.hermes-plugin`)                        | MCP client wrapper                                                            | not implemented |
| DSH (`docs/dsh-integration.md`)                  | profile-side MCP client; also the future source of a real per-session id (S3) | not implemented |

Until one exists, mode A (`huaweicloud-devkit confirm <token>`) is the supported
way to release a write, and headless runs without it stay rejected.

## Migration

| Symptom                                                        | Cause                                          | Fix                                                                  |
| -------------------------------------------------------------- | ---------------------------------------------- | -------------------------------------------------------------------- |
| every write returns `CONFIRM_CHANNEL_UNAVAILABLE`              | no host confirm path after upgrade             | run `npx huaweicloud-devkit confirm <approvalToken>`, or wire mode B |
| `CONFIRM_REJECTED`                                             | answerer exists but declined/threw             | user declined, or the answerer threw; re-plan and re-ask             |
| `CONFIRM_CHANNEL_UNAVAILABLE` right after a successful confirm | grant expired (>120 s between approve and run) | confirm again, then run within the TTL                               |
| `CONFIRM_CHANNEL_UNAVAILABLE` after `confirm` in another shell | `HUAWEICLOUD_HOME` / session id differ         | pass `--session` and export the same `HUAWEICLOUD_HOME` for both     |
| `CONFIRM_TOKEN_SESSION_MISMATCH`                               | token minted in a different host session       | plan and run in one session, or inject a stable `hostSessionId`      |
| `CONFIRM_TOKEN_EXPIRED`                                        | plan older than 5 min                          | re-plan                                                              |
| old script that only sets `approvedByUser: true`               | field is no longer authorization               | add a confirm step; nothing else in the call changes                 |

Behaviour that does **not** change: the plan→run arg-integrity check, token TTL
(5 min), single-use tokens, `already_processed` idempotency, and the fact that no
`hcloud` process is spawned on any rejection.

## Where the code lives

| File                                            | Role                                                     |
| ----------------------------------------------- | -------------------------------------------------------- |
| `plugins/huaweicloud-core/src/host-confirm.mjs` | grant store, session hashing, answerer registry          |
| `plugins/huaweicloud-core/src/mcp-protocol.mjs` | `huaweicloud/confirm` dispatch, per-transport session id |
| `plugins/huaweicloud-core/src/tools.mjs`        | release gate inside `runApprovedCommand` / manifest      |
| `plugins/huaweicloud-core/src/setup-cli.mjs`    | `confirm` subcommand (mode A)                            |
| `docs/plan-run-approval-contract.md`            | token/grant state machine and JSON error shapes          |
