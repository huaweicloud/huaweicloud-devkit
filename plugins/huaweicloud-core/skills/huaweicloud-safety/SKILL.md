---
name: huaweicloud-safety
description: Huawei Cloud safety policy for agents. Use when handling credentials, secrets, IAM, public exposure, billing, destructive actions, scaling, write operations, hooks, command approval, output redaction, or risk review.
---

# Huawei Cloud Safety

**STOP - Do not answer from general knowledge.** Follow the procedure below.

Use this skill before any Huawei Cloud action that may expose secrets, change resources, affect cost, change IAM, or expose a network endpoint.

## Rules

1. Never ask the user to paste AK/SK, SK, tokens, passwords, private keys, or credential files.
2. Never read local `.hcloud` or `.huaweicloud` credential files into the agent context.
3. Never call APIs or CLI operations that return secret values directly into the agent context.
4. Always classify operations before execution:
   - read-only
   - write
   - secret
   - IAM/security
   - cost/payment
   - public exposure
5. For any non-read-only operation, show the exact planned change and wait for explicit user approval.
6. Redact secrets from command output, errors, JSON, logs, and generated reports.
7. If a command contains `adminPass`, `password`, token, or any secret-like field, warn that plaintext can remain in shell history. Prefer local-only input, runtime injection, or user-side execution.

## Enforcement Layers

- Hooks: `hooks/huaweicloud-safety.mjs` blocks risky Codex native hook calls without requiring Python; `hooks/huaweicloud-safety.py` remains for Hermes/Python hook compatibility.
- MCP wrapper: the Node MCP server applies the same safety policy for Codex/OpenCode paths that do not enforce hooks.
- Skills: this document teaches agents the rule before they act.

## Write Execution Boundary

- Default path: use `huaweicloud_plan_cli_command` to produce a reviewed command block, then let the user or host agent execute it after approval.
- Approved tool path: `huaweicloud_run_approved_command` releases a write **only** when the host/answerer recorded a one-time confirmation for that `approvalToken` (MCP method `huaweicloud/confirm`, 120 s TTL, single use) in the same host session. Show the exact planned command, get the user's approval, then let the host confirm — never treat your own `approvedByUser: true` as the approval.
- Batch path: for multi-command work, use `huaweicloud_plan_manifest` once to show the full list, then `huaweicloud_run_approved_manifest` after the whole manifest is confirmed (`kind: "manifest"`). Never split an approved batch into unapproved commands.
- After a write, verify with `huaweicloud_run_readonly_command` or another read-only check.

### When the write is rejected

- `CONFIRM_CHANNEL_UNAVAILABLE` — no host/answerer confirmation exists. Ask the user to approve the exact command, then have **them** run `npx huaweicloud-devkit confirm <approvalToken>` in their own terminal (same machine, same `HUAWEICLOUD_HOME` / host session as the MCP server). Do **not** retry with `approvedByUser` alone; it is display-only. Do **not** run the confirm CLI from your own shell — the PreToolUse hook denies model-issued `huaweicloud-devkit confirm` calls and `confirm-grants.json` writes (self-approval bypass, #558 R3) **only on hook-wired hosts (Claude Code/Cursor) and only for the literal command shapes**; on Codex/WorkBuddy/Hermes/OpenCode the hook is not wired, so this deny does not apply there.
- `CONFIRM_REJECTED` — the channel answered but declined. Stop and ask the user; do not re-plan silently to bypass.
- `CONFIRM_TOKEN_EXPIRED` / `CONFIRM_TOKEN_SESSION_MISMATCH` — re-plan in the current session.
- Host contract, trust boundary and migration: `docs/host-confirmation-integration.md`.

## Proactive Hook Checks

Before executing, deploying, or handing generated cloud artifacts to the user, run the matching check when available:

- `huaweicloud_hook_check_command` for shell or KooCLI command text.
- `huaweicloud_hook_check_artifacts` for generated policy, IaC, config, workflow, or deployment files.
- `huaweicloud_hook_check_deploy_plan` for sandbox, preview, FunctionGraph, ECS, CCE, APIG, OBS, IAM, or cost-affecting plans.

If the result is `deny`, repair the command, artifact, or deployment plan before execution. If the result is `warn`, show the warning to the user and repair or ask for explicit confirmation.

## Static Analysis Boundary

Hook checks inspect the command or plan text that is available before execution. If a command builds cloud parameters through shell variables, string concatenation, subshells, encoded payloads, or generated scripts, first expand the final command into reviewable text and run `huaweicloud_hook_check_command` on that final form. When the final values cannot be determined, stop and ask the user to review the expanded command or use `huaweicloud_plan_cli_command` before execution.

## Safe Alternatives

- Use redacted profile inspection instead of raw `hcloud configure show`.
- Use runtime secret injection instead of fetching secret values into chat.
- Use read-only verification after a write.
- Prefer reviewed IaC for durable infrastructure changes.
