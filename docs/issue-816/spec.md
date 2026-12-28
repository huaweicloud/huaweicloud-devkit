# Issue #816 — EXP-D5-2-1 Codex plugin discovery and registration

## Problem

The 1.1.7 daily test report recorded EXP-D5-2-1 (P1): Codex discovery fixture
assertions failed for `.mcp.json`, `openclaw.plugin.json`, MCP registration and
the Codex bundle manifest, so Codex could not discover/load the plugin.

## Current baseline findings

On the current `dev` 2.0.5 baseline the manifest files are present and satisfy
the discovery contract:

- `plugins/huaweicloud-core/.codex-plugin/plugin.json` declares
  `mcpServers: "./.mcp.json"` and no `skills`/`hooks` surfaces.
- `plugins/huaweicloud-core/.mcp.json` registers the `huaweicloud-devkit`
  server launching `./dist/mcp-server.js`.
- `plugins/huaweicloud-core/openclaw.plugin.json` declares
  `family=bundle-plugin` and `bundleFormat=codex`.
- `.agents/plugins/marketplace.json` registers the plugin pointing at
  `./plugins/huaweicloud-core`.

The original failure signature (Codex listing the plugin as installed but not
loading its manifest/.mcp.json) was already root-caused and fixed in 2.0.5:
the esbuild bundle resolved telemetry one directory too high, writing a stray
`telemetry/` sibling into the Codex plugin cache version parent. The marker-
based `resolvePluginDir` fix plus the install-time stray sweep are in the
baseline (`d2e53853`).

## Baseline

- Target branch: `dev` (Issue Spec and devkit delivery loop fixed baseline).
  PR base was retargeted `main` → `dev` and the commit rebased onto
  `origin/dev` (`43ba3653`).

## Acceptance criteria status

- AC1 (fixture 5/5 PASS): `unverified` — the fixture lives in the external test
  repo (`eval/harness/fixtures/exp-d5-2-1-codex-discovery.mjs` in
  `huaweicloud-mate/huaweicloud-devkit-test`); `grape git-repo repo` and
  `contents` return HTTP 404 from this node. A locally reconstructed
  **equivalent** reproduction of the five Issue #816 discovery expectations
  passes `5/5 PASS` at head `0c6aebb0` (traceable command + exit code, see
  below and the PR review-response comment), but it is not the external
  fixture itself; the literal external fixture run needs either a node with
  test-repo access or a maintainer waiver.
- AC2 (`evidence/EXP-D5-2-1/command.log`): `unverified` in the external test
  repo — same 404/write-access gap. The local equivalent run log is captured
  at `$TASK_TMPDIR/coding-816/evidence/EXP-D5-2-1/command.log` (logs are not
  committed into this repo) and its contents are quoted in the PR
  review-response comment.
- AC3 (manifests, MCP registration and bundle manifest conform): covered by
  `test/structure-manifests.test.ts` and `test/agent-install-codex.test.ts`,
  plus `npm run pack:verify`.

## Local-equivalent verification log (AC1/AC2 support, not the external fixture)

```text
# EXP-D5-2-1 local-equivalent reproduction (NOT the external test-repo fixture; huaweicloud-mate/huaweicloud-devkit-test returns HTTP 404 from this node)
# date_utc: 2026-12-28T11:03:18Z
# node: v22.23.2
# head_sha: 0c6aebb08a4de420f2f0147159b5f6a4fab1174d
# command: node $TASK_TMPDIR/coding-816/EXP-D5-2-1/local-equiv.mjs
[PASS] 1/5 codex bundle manifest (.codex-plugin/plugin.json) declares mcpServers and keeps skills/hooks out
[PASS] 2/5 .mcp.json exists and registers huaweicloud-devkit MCP server
[PASS] 3/5 openclaw.plugin.json carries the Codex bundle manifest fields
[PASS] 4/5 marketplace.json resolves the huaweicloud-devkit plugin source path
[PASS] 5/5 codex-desktop install leaves a discoverable plugin dir with no stray telemetry sibling
EXP-D5-2-1 local-equivalent result: 5/5 PASS
exit_code=0
```
