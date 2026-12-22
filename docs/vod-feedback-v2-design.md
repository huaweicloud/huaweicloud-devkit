# DevKit v2 VOD Feedback Integration

## Goal

Let an agent submit user feedback about the HuaweiCloud DevKit plugin itself — its
skills, MCP tools, CLI, install/upgrade experience, and documentation — through
`hdkitservice` to VOD, with a preview and an explicit user confirmation before anything
leaves the machine.

This is the v2 reimplementation of the v1 (`dev`) integration (PR #1228). The v1 PR is
superseded once the v2 PR exists; the relay backend is `hdkitservice` PR #186.

## Non-goals

- The plugin does not talk to VOD directly and holds no VOD credentials.
- The tool is not on the v2 approval-gate roster: it executes no command and keeps its
  own digest-only preview/confirmToken gate. No elicitation form, no approval ledger.
- The tool never submits automatically and never creates an issue by itself. It accepts
  text only.
- Huawei Cloud service incidents (permission errors, quotas, failed resource operations)
  belong to the troubleshooting path, not to this tool.

## Flow

```
first call: content/title
  -> build preview (product/version/agent/OS/not-sent/install-ID note)
  -> mint confirmToken; the approval store holds ONLY the preview digest
  -> return preview + token; nothing is sent

second call: same content/title + confirmToken + approvedByUser=true
  -> inspect token (expired/not-found/already-consumed)
  -> compare the entry's argsHash with the recomputed preview digest
  -> POST /feedback/voices through hdkitservice
  -> consume the token only after a successful receipt
```

A failed relay/network submit leaves the same token usable, so the user-approved retry
does not need a fresh preview. VOD idempotency makes a lost-response retry safe (it
returns `skipped` with the original receipt). An expired or payload-mismatched token
requires a fresh preview.

## Preview contract

The preview shows the target (`VOD`), the fixed product (`HuaweiCloud DevKit`), the title,
the content, the context (version/agent/OS), the not-sent list (`账号`, `URL`, `命令输出`,
`聊天记录`), and the installation-ID note (`本机安装标识仅用于限流`). It does not show the
endpoint and does not mention test/production environments or issues.

## Privacy boundaries

- The approval-token store records `[--feedback-digest=<sha256>]`, never the feedback
  body or title. The digest binds endpoint/product/title/content/context.
- The tool is not on the approval roster, so it writes no consent ledger rows.
- `lib/call-trace.ts` redacts `content`, `title`, and `confirmToken` for this tool.
- `telemetry/invoke-value.ts` keeps the default `1`; no body text reaches telemetry.
- The PreToolUse hooks (Node and Python) skip this tool by name plus payload shape
  (a `content` string and no `command`/`args` keys). A stuffed command on the same name
  still classifies, and the Bash face of the same text is untouched.
- The feedback installation ID is independent of the telemetry installation ID and lives
  at `devkitStateBase()/feedback/install-id` (32 lowercase hex, file mode 0600) for
  hdkitservice rate limiting only.
- hdkitservice suppresses the feedback request body in access logs; the relay sends only
  the status/voiceId/sourceId/traceId to its logs.

## Backend contract (hdkitservice #186)

`POST {HDKITSERVICE_ENDPOINT}/feedback/voices` with `X-Install-ID`,
`X-HW-Client-Version`, `X-HW-Agent`, and `{content,title?}`. Success returns
`voiceId/sourceId/status/productRegistered/traceId`; `status=skipped` is success.
Rate/configuration/upstream failures surface as `HDKIT_*` codes and are passed through.

## Files

- `plugins/huaweicloud-core/src/lib/feedback-state.ts` — install ID/path.
- `plugins/huaweicloud-core/src/lib/hdkit/feedback-api.ts` — preview/title/digest/HTTP.
- `plugins/huaweicloud-core/src/submit-feedback.ts` — digest-only two-step handler.
- `src/tool-definitions.ts`, `src/tool-schemas.ts`, `src/tools.ts`,
  `src/packs/registry.ts` — registration (`core`), schema, dispatch, ownership.
- `src/telemetry/telemetry.ts` — `getTelemetryAgent()` for the preview/header agent.
- `src/lib/call-trace.ts` — name-scoped argument redaction.
- `src/approval-roster.ts` — `HOOK_SKIP_TOOLS` + `isHookSkipCall`.
- `hooks/huaweicloud-safety.mjs` / `.py` — name+shape skip.
- `src/packs/core/skills/huaweicloud-core/{SKILL.md,references/feedback.md}`,
  `huaweicloud-safety/references/approvals.md`.
- `integrations/opencode/commands/huaweicloud-feedback.md`.
- `README.md`, `README.zh-CN.md`.

## Verification

- Unit: `test/submit-feedback.test.ts` covers preview/no-send, digest-only approval
  storage, approval required, payload mismatch, single-use success, failure-then-retry,
  server error mapping, length/empty validation, and the install-ID path/mode.
- Wire: `test/mcp-server-tools.test.ts` lists the tool and drives the preview call.
- Trace/hook: `test/call-trace.test.ts`, `test/hook-node.test.ts`,
  `test/hook-parity.test.ts`.
- Structure: the tool stays outside `APPROVAL_TOOLS`, is in `HOOK_SKIP_TOOLS`, and the
  command entry ships.
- Counts: the registry's real total is 70 (core 14, non-core 56); README/AGENTS and the
  count-pinning tests are updated. The `plugins-e2e` roster sum is its own coverage
  invariant; a separate test commit completes that roster to 70 (the pre-existing
  sandbox expose_poll/secrets/gaussdb gap plus upstream's supabase-mgr/supabase-data).
- Local E2E: hdkitservice test profile + VOD test key, with `HDKITSERVICE_ENDPOINT` at
  `http://127.0.0.1:3101/rest/developer/server/hdkitservice/`; success returned
  `voiceId=VDBS202612080025`, `sourceId=76575`; the same token retry returned
  `already_processed`; VOD query by `sourceId` showed `status=待采纳`, `productId=671`,
  `issueId=null` (no test issue was created). The failure-then-same-token retry path is
  covered by unit tests; a live repeat was not completed.
- Production E2E: after #186 deploys with the production VOD key in app-secrets and the
  VOD product is registered, send a `[DevKit v2 生产联调]` feedback and close the test
  issue. The production key never enters the agent environment.
