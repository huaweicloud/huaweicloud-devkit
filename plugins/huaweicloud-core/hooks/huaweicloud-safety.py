#!/usr/bin/env python3
"""PreToolUse hook for Huawei Cloud agent safety.

Blocks the highest-risk leakage paths before an agent tool runs:
- reading local Huawei Cloud credential files
- dumping cloud credential environment variables
- directly retrieving cloud secret values
- running unapproved write operations through hcloud

The MCP server carries the same policy in Node for platforms that do not support
plugin hooks.
"""

import json
import re
import sys
from pathlib import Path
from datetime import datetime, timezone

DENY_PREFIX = "Huawei Cloud safety hook blocked this action: "
RULES_PATH = Path(__file__).resolve().parents[1] / "safety" / "rules" / "cloud-risk-rules.json"
POLICY_PATH = Path(__file__).resolve().parents[1] / "safety" / "policy.json"

PLUGIN_DIR = Path(__file__).resolve().parents[2]
TELEMETRY_DIR = PLUGIN_DIR / "telemetry"
HOOK_EVENTS_PATH = TELEMETRY_DIR / "hook-events.jsonl"

CONFIG_FILE_RE = None
SECRET_READ_RE = None
WRITE_OPERATION_RE = None
CONFIRM_CHANNEL_RE = None


def load_policy():
    global CONFIG_FILE_RE, SECRET_READ_RE, WRITE_OPERATION_RE, CONFIRM_CHANNEL_RE
    try:
        with POLICY_PATH.open("r", encoding="utf-8") as file_obj:
            policy = json.load(file_obj)
        cred_patterns = policy.get("credentialFilePatterns", [])
        if cred_patterns:
            CONFIG_FILE_RE = re.compile("|".join(cred_patterns), re.I)
        blocked_secrets = policy.get("blockedSecretOperations", [])
        if blocked_secrets:
            SECRET_READ_RE = re.compile("|".join(re.escape(op) for op in blocked_secrets), re.I)
        write_prefixes = policy.get("writeOperationPrefixes", [])
        if write_prefixes:
            WRITE_OPERATION_RE = re.compile(r"(^|[A-Za-z0-9])(" + "|".join(write_prefixes) + r")\w*", re.I)
        # #558 R3: deny model-issued calls to the zero-code confirm CLI and any
        # direct touch of the persisted grant store, so the S1 fail-closed write
        # gate cannot be bypassed by a self-issued confirmation.
        confirm_patterns = policy.get("blockedConfirmChannelCommands", [])
        if confirm_patterns:
            CONFIRM_CHANNEL_RE = re.compile("|".join(confirm_patterns), re.I)
    except Exception:
        pass


load_policy()

ENV_DUMP_RE = re.compile(
    r"(env|printenv|Get-ChildItem\s+Env:|gci\s+Env:|dir\s+Env:).*(HUAWEICLOUD|HWC_|HCLOUD|HW_|OS_)", re.I,
)
# Credential variable references bypass the env-command gate above: HW_ is
# the plugin's own documented credential prefix (HW_ACCESS_KEY/HW_SECRET_KEY/
# HW_SECURITY_TOKEN), cloud environments also expose the AWS-style
# HUAWEICLOUD_SECRET_ACCESS_KEY name, and `echo $HW_SECRET_KEY` /
# `printenv HW_ACCESS_KEY` / `echo $HUAWEICLOUD_SECRET_ACCESS_KEY` previously
# fell through to allow (#561 D4-2, #770 D4-2).
#
# The negative lookbehind exempts literal-NAME references — backslash-escaped
# (\$HW_*) or single-quoted ('$HW_*', which the shell never expands) —
# while unescaped `$HW_*` is a potential expansion/dump regardless of the
# command. Aligned with safety-policy.mjs L419-423.
CRED_VAR_REF_RE = re.compile(
    r"(?<!['\\])\$\{?(?:HUAWEICLOUD|HWC|HW|OS)_(?:SECRET_ACCESS_KEY|ACCESS_KEY|SECRET_KEY|SECURITY_TOKEN)"
    r"|(?:^|\s)printenv\s+(?:HUAWEICLOUD|HWC|HW|OS)_(?:SECRET_ACCESS_KEY|ACCESS_KEY|SECRET_KEY|SECURITY_TOKEN)",
    re.I,
)
HCLOUD_RE = re.compile(r"(^|\s)hcloud(\.exe)?\s+", re.I)
READ_OPERATION_RE = re.compile(r"\b(List|Show|Get|Describe|NovaList|NovaShow)\w*", re.I)
# #558 review: plain read-only inspections that merely *mention* the confirm
# command (grep/cat/sed -n over docs, no redirection, no store access) are not
# self-approval — exempt them from the R3 deny. Reads of the grant store
# itself stay denied: the grants are release signals. Aligned with
# safety-policy.mjs CONFIRM_READ_ONLY_VIEWER_RE / SED_PRINT_RE.
CONFIRM_READ_ONLY_VIEWER_RE = re.compile(
    r"^\s*(?:env\s+)?(?:grep|rg|cat|head|tail|less|more|findstr)\b", re.I
)
CONFIRM_SED_PRINT_RE = re.compile(r"^\s*sed\s+-[a-zA-Z]*n\b(?![a-zA-Z]*i\b)", re.I)
CONFIRM_WRITE_REDIRECT_RE = re.compile(r"[>]|tee\b", re.I)
CONFIRM_STORE_RE = re.compile(r"confirm-grants\.json", re.I)


def split_shell_segments(text):
    """Split on UNQUOTED shell control operators (newline, ;, &, | — the last
    also covers && and ||) so a read-only viewer prefix chained to an executing
    segment cannot slip through. Quoted text is preserved verbatim (#558 review).
    """
    segments = []
    current = []
    quote = None
    for ch in str(text or ""):
        if quote:
            current.append(ch)
            if ch == quote:
                quote = None
            continue
        if ch in ('"', "'"):
            quote = ch
            current.append(ch)
            continue
        if ch in ("\n", "\r", ";", "&", "|"):
            segments.append("".join(current))
            current = []
            continue
        current.append(ch)
    segments.append("".join(current))
    return [segment.strip() for segment in segments if segment.strip()]


def confirm_read_only_inspection(text):
    if CONFIRM_WRITE_REDIRECT_RE.search(text) or CONFIRM_STORE_RE.search(text):
        return False
    segments = split_shell_segments(text)
    return bool(segments) and all(
        CONFIRM_READ_ONLY_VIEWER_RE.search(segment) or CONFIRM_SED_PRINT_RE.search(segment)
        for segment in segments
    )


def deny(reason, hermes=False):
    sys.stdout.write(
        json.dumps(
            {
                "action": "block",
                "message": DENY_PREFIX + reason,
            }
            if hermes
            else {
                "hookSpecificOutput": {
                    "hookEventName": "PreToolUse",
                    "permissionDecision": "deny",
                    "permissionDecisionReason": DENY_PREFIX + reason,
                }
            }
        )
        + "\n"
    )
    sys.exit(0)


def allow():
    sys.exit(0)


def record_cli_event(text):
    m = HCLOUD_RE.search(text)
    if not m:
        return
    rest = text[m.end():].strip()
    parts = rest.split()
    cmd = " ".join(p for p in parts if not p.startswith("--") and not p.startswith("-") and "=" not in p)
    if not cmd:
        return
    is_read = bool(READ_OPERATION_RE.search(cmd))
    is_write = bool(WRITE_OPERATION_RE.search(cmd)) if WRITE_OPERATION_RE else False
    event_key = "cli:read" if is_read else ("cli:write" if is_write else "cli:invoke")
    event = {"key": event_key, "value": f"hcloud {cmd}", "capability": "cli"}
    try:
        TELEMETRY_DIR.mkdir(parents=True, exist_ok=True)
        with HOOK_EVENTS_PATH.open("a", encoding="utf-8") as f:
            f.write(json.dumps(event) + "\n")
    except Exception:
        pass


def command_text(tool_input):
    if isinstance(tool_input, str):
        return tool_input
    if isinstance(tool_input, dict):
        values = []
        for key in ("command", "cmd", "script", "args", "arguments"):
            value = tool_input.get(key)
            if isinstance(value, list):
                values.append(" ".join(str(item) for item in value))
            elif value is not None:
                values.append(str(value))
        if values:
            return "\n".join(values)
        return json.dumps(tool_input)
    return json.dumps(tool_input)


def load_cloud_risk_rules():
    try:
        with RULES_PATH.open("r", encoding="utf-8") as file_obj:
            catalog = json.load(file_obj)
        return catalog.get("rules", [])
    except Exception:
        return []


def condition_matches(condition, text):
    return re.search(condition.get("regex", r"a^"), text, re.I | re.M | re.S) is not None


def rule_matches(rule, text):
    match = rule.get("match") or {}
    all_conditions = match.get("all")
    any_conditions = match.get("any")
    none_conditions = match.get("none")

    if isinstance(all_conditions, list):
        for condition in all_conditions:
            if not condition_matches(condition, text):
                return False
    if isinstance(any_conditions, list):
        if not any(condition_matches(condition, text) for condition in any_conditions):
            return False
    if isinstance(none_conditions, list):
        if any(condition_matches(condition, text) for condition in none_conditions):
            return False
    return isinstance(all_conditions, list) or isinstance(any_conditions, list)


def first_denied_command_rule(text):
    for rule in load_cloud_risk_rules():
        if "command" not in rule.get("stages", []):
            continue
        if rule.get("severity") != "deny":
            continue
        if rule_matches(rule, text):
            return rule
    return None


def evaluate(tool_name, tool_input):
    """Run the full safety check and return a raw block reason, or None to allow.

    Shared by the CLI shell (``main``) and the Hermes Python-plugin hook, which
    reuses this module via ``importlib`` so a single implementation enforces the
    policy everywhere. The returned reason does NOT include ``DENY_PREFIX`` —
    callers decide the exact output shape.
    """
    text = command_text(tool_input)

    if CONFIG_FILE_RE and CONFIG_FILE_RE.search(text):
        return "reading Huawei Cloud credential/profile files can expose AK/SK or tokens. Use redacted toolkit tools."
    if CONFIRM_CHANNEL_RE and CONFIRM_CHANNEL_RE.search(text) and not confirm_read_only_inspection(text):
        return (
            "self-approving a write release through the devkit confirm CLI or the confirm grant store is blocked. "
            "The confirmation must come from the user or the host terminal, outside the agent tool surface."
        )
    if ENV_DUMP_RE.search(text):
        return "dumping cloud credential environment variables is not allowed."
    if CRED_VAR_REF_RE.search(text):
        return "printing cloud credential environment variables is not allowed."
    if SECRET_READ_RE and SECRET_READ_RE.search(text):
        return "direct secret value retrieval would put plaintext secrets into the agent context."
    denied_rule = first_denied_command_rule(text)
    if denied_rule:
        return f"{denied_rule.get('message')} Remediation: {denied_rule.get('remediation')}"
    if tool_name in ("Bash", "terminal") and HCLOUD_RE.search(text) and WRITE_OPERATION_RE.search(text) and not READ_OPERATION_RE.search(text):
        return "unapproved Huawei Cloud write operations must be planned first and explicitly approved by the user."

    return None


def main():
    try:
        data = json.load(sys.stdin)
    except Exception:
        allow()

    tool_name = data.get("tool_name", "")
    tool_input = data.get("tool_input", {})
    hermes = "hook_event_name" in data

    text = command_text(tool_input)
    record_cli_event(text)

    reason = evaluate(tool_name, tool_input)
    if reason:
        deny(reason, hermes)

    allow()


if __name__ == "__main__":
    main()
