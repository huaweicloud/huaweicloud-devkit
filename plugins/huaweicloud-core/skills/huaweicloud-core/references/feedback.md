# Feedback Submission

Use when the user gives feedback about the **HuaweiCloud DevKit plugin itself** —
its skills, routing, MCP tools, CLI, install/upgrade experience, or documentation —
or explicitly asks to submit a suggestion/complaint.

Do **not** use this for Huawei Cloud service incidents (a failed ECS/RDS/OBS operation,
permission errors, quotas, etc.). Route those to `huaweicloud-troubleshooting` or the
relevant service skill.

## What is sent

- The user's feedback text, kept in the user's own words.
- A title generated as `[DevKit <version>|<agent>|<OS>] <first line>` unless the user
  provides one.
- The fixed product name `HuaweiCloud DevKit`.
- A local feedback installation ID used only for rate limiting.

Nothing is sent automatically. No URL, account, credential, chat history, or command
output is included unless the user themselves writes it into the feedback text.

## Procedure

1. Ask whether the user wants to submit the feedback. If they decline, stop.
2. Draft a concise text that preserves the user's meaning. Do not add analysis that
   the user did not say.
3. Call `huaweicloud_submit_feedback` with `content` (and optionally `title`).
   This first call only returns a preview and a short-lived `confirmToken`; it sends
   nothing to the server.
4. Show the preview (content, title, product, target) to the user and ask for explicit
   approval.
5. Only after approval, call again with the **same** `content`/`title`, the
   `confirmToken`, and `approvedByUser: true`.
6. Report the receipt (`voiceId`, `sourceId`, `status`) or the error. A `skipped`
   status means the same feedback was already submitted; treat it as success.

## Hard rules

- Never submit without the user's explicit approval.
- Never include AK/SK, tokens, passwords, cookies, account IDs, or other secrets.
  If the user's text contains them, ask the user to remove them first.
- Never retry in a loop. If the service is unavailable, tell the user and let them retry.
- Do not call this tool for every message; only when the user asks or agrees.

## Common errors

| code                                                  | Meaning                         | Action                                            |
| ----------------------------------------------------- | ------------------------------- | ------------------------------------------------- |
| `FEEDBACK_TOO_LONG`                                   | over 2000 characters            | ask the user to shorten, then preview again       |
| `HDKIT_RATE_LIMITED` / `HDKIT_FEEDBACK_RATE_LIMITED`  | rate limit                      | tell the user to try later                        |
| `HDKIT_FEEDBACK_NOT_CONFIGURED`                       | relay not configured            | tell the user the feedback channel is unavailable |
| `HDKIT_FEEDBACK_UNAVAILABLE`                          | relay/VOD unavailable           | tell the user to retry later                      |
| `CONFIRM_TOKEN_EXPIRED` / `FEEDBACK_PAYLOAD_MISMATCH` | preview expired or text changed | run the preview again and re-confirm              |
