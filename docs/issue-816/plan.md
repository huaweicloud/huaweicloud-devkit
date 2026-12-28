# Plan — Issue #816

## Scope

No product code change is required: the discovery manifests, marketplace
registration and the bundle-manifest/telemetry-sibling root-cause fix are
already present on the 2.0.5 baseline.

## Test seam

Pin the fixture's discovery expectations on the public manifest/installed
layout seam, not on internal implementation details:

1. `test/structure-manifests.test.ts`
   - manifest `mcpServers` target exists;
   - marketplace `source.path` resolves to an existing plugin dir;
   - `.mcp.json` registers `huaweicloud-devkit` whose args reference the
     existing `./dist/mcp-server.js`.
2. `test/agent-install-codex.test.ts`
   - after Codex Desktop install, the plugin dir carries `.codex-plugin/plugin.json`
     (`mcpServers: "./.mcp.json"`) and `.mcp.json` with the `huaweicloud-devkit`
     registration;
   - the personal marketplace entry exists and its `source.path` resolves.

## Verification

- `node --experimental-test-module-mocks --test test/structure-manifests.test.ts test/agent-install-codex.test.ts`
- `npm run typecheck`, `npm run lint:js`, `npm run validate`, `npm run pack:verify`
- `npm test` (full suite)

External fixture execution and `evidence/EXP-D5-2-1/command.log` remain
`unverified` because the test repo is unreachable from this node.
