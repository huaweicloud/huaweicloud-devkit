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

The zero-code CLI (mode A below) adds one more model-reachable surface: a model
with shell access could run `npx huaweicloud-devkit confirm <token>` (or write
`confirm-grants.json` directly) and self-approve the very write S1 gates. The
#558 R3 review closed the literal shapes of that surface on the agent tool
surface: `blockedConfirmChannelCommands` in `safety/policy.json` denies shell
calls that invoke the `confirm` subcommand (npx / npm exec / node on
`setup-cli.mjs` or `setup.cjs`) or write `confirm-grants.json`, in both the
Node and the Python hooks. What that deny actually buys — and what it does
not:

- It is a **literal pattern deny-list**. It intercepts the plain invocation
  shapes; obfuscated forms — string concatenation, command substitution, or a
  `node` script that assembles the file name and writes the store through the
  fs API — still pass both layers. The deny narrows the path; it does not
  close it.
- It **only runs where a PreToolUse hook is actually wired**. Of the bundled
  manifests only Claude Code (`.claude-plugin`) and Cursor (`.cursor-plugin`)
  ship the hook (`hooks` field in `plugin.json`); the Codex, WorkBuddy and
  Hermes manifests cannot carry a `hooks` field (schema constraints), and the
  OpenCode integration (`integrations/opencode/`) does not wire the safety
  hook either. On those hosts the model's shell calls to the confirm CLI are
  not intercepted at all — the host must supply its own deny (prefer mode B:
  only the host itself calls `huaweicloud/confirm`) or knowingly accept the
  residual risk.
- The residual boundary is still the OS user account: a hostile same-user
  process outside the agent tool surface can always write the store directly —
  same assumption as above.

The guarantee is therefore "the literal, model-reachable invocation shapes
are denied on hook-wired hosts", **not** "the model cannot self-approve".

## Integration modes

### A. Zero-code fallback (same-machine hosts only)

The user (or the host's own approval UI) runs the CLI **on the same machine and
as the same OS user as the MCP server**, so the persisted grant lands in the
store the server reads:

```bash
# after the plan showed the exact command and the user approved it
npx huaweicloud-devkit confirm <approvalToken>
# optional: match a host that injected a session id
npx huaweicloud-devkit confirm <approvalToken> --session <hostSessionId> --kind manifest
```

`HUAWEICLOUD_HOME` and `HUAWEICLOUD_HOST_SESSION` must match the MCP server
process, otherwise the session hash differs and the write stays rejected.

Mode A is **not** universal — scope limits:

- It only works when the CLI and the MCP server share one filesystem (same
  machine or same container). A remote streamable-HTTP server never sees a
  grant the local CLI writes.
- On the HTTP transport the server's session id is the unique
  `mcp-session-id` of each connection, which the CLI cannot know, so
  `--session` cannot line the hashes up either. Mode A is for stdio hosts (and
  same-container HTTP deployments with an id injected via
  `HUAWEICLOUD_HOST_SESSION`); over remote HTTP use mode B.
- The CLI is a **user/host terminal** tool. The agent's own shell calls to it
  are denied by the PreToolUse hook (see the R3 note under Trust boundary
  above) — it is not a model-reachable recovery path.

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

| Host                                             | Where the adapter goes                                                        | Status          | R3 hook deny                       |
| ------------------------------------------------ | ----------------------------------------------------------------------------- | --------------- | ---------------------------------- |
| OpenCode (`integrations/opencode/`)              | host plugin hook around MCP tool calls                                        | not implemented | no — safety hook not wired         |
| Codex (`plugins/huaweicloud-core/.codex-plugin`) | PreToolUse hook is host-side only; needs MCP method call                      | not implemented | no — manifest cannot carry `hooks` |
| Claude Code (`.claude-plugin`)                   | MCP client wrapper / slash command                                            | not implemented | **yes** — `hooks` in `plugin.json` |
| Cursor (`.cursor-plugin`)                        | MCP client wrapper                                                            | not implemented | **yes** — `hooks` in `plugin.json` |
| WorkBuddy (`.workbuddy-plugin`)                  | MCP client wrapper                                                            | not implemented | no — manifest cannot carry `hooks` |
| Hermes (`.hermes-plugin`)                        | MCP client wrapper                                                            | not implemented | no — manifest cannot carry `hooks` |
| DSH (`docs/dsh-integration.md`)                  | profile-side MCP client; also the future source of a real per-session id (S3) | not implemented | host-side only                     |

"R3 hook deny" says whether the model's shell calls to the confirm CLI /
grant store are intercepted on that host today (see the R3 note under Trust
boundary: the deny is literal-shape only, and only applies where the hook is
wired). On hosts marked `no`, self-approval via the shell is not blocked by
the plugin — prefer mode B so only the host calls `huaweicloud/confirm`.

Until one exists, mode A (`huaweicloud-devkit confirm <token>`, run by the user
on the same machine as the MCP server) is the supported way to release a write
on stdio, and headless runs without it stay rejected.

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
