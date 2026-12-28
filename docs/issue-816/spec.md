# Issue #816 — EXP-D5-2-1 Codex plugin discovery and registration

## Problem

The 1.1.7 daily test report recorded EXP-D5-2-1 (P1): Codex discovery fixture
assertions failed for `.mcp.json`, `openclaw.plugin.json`, MCP registration and
the Codex bundle manifest, so Codex could not discover/load the plugin.

## Current baseline findings

On the current 2.0.5 baseline the manifest files are present and satisfy the
discovery contract:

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

## Acceptance criteria status

- AC1 (fixture 5/5 PASS): `unverified` — the fixture lives in the external test
  repo (`eval/harness/fixtures/exp-d5-2-1-codex-discovery.mjs`) and is not
  reachable from this node (404).
- AC2 (`evidence/EXP-D5-2-1/command.log`): `unverified` — same external test
  harness path; logs are not committed into the devkit repo.
- AC3 (manifests, MCP registration and bundle manifest conform): covered by
  `test/structure-manifests.test.ts` and `test/agent-install-codex.test.ts`,
  plus `npm run pack:verify`.
