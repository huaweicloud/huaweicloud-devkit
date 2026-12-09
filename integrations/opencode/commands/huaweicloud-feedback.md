---
description: Submit feedback about HuaweiCloud DevKit with a preview and explicit confirmation.
---

Ask the user what they want to report about the HuaweiCloud DevKit plugin itself — its
skills, routing, MCP tools, CLI, install/upgrade experience, or documentation. Do not use
this for Huawei Cloud service incidents (failed resources, permissions, quotas); those go
through the normal troubleshooting path.

Then:

1. Draft the user's feedback in their own words. Keep it text only — no AK/SK, tokens,
   passwords, account IDs, URLs, command output, or chat history.
2. Call `huaweicloud_submit_feedback` with `content` (and optionally `title`). The first
   call sends nothing; it returns a preview and a short-lived `confirmToken`.
3. Show the preview (target, product, title, content, context, not-sent list, and the
   installation-ID note) and ask for explicit approval.
4. Only after approval, call again with the same `content`/`title`, the `confirmToken`,
   and `approvedByUser: true`.
5. Report the receipt (`voiceId`, `sourceId`, `status`) or the error. A `skipped` status
   means the same feedback was already submitted — treat it as success.

Never submit without the user's approval, and never retry in a loop. If the service is
unavailable, tell the user and let them retry; the same `confirmToken` remains usable
after a failed submit.
