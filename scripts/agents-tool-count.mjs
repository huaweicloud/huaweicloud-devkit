import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { TOOL_DEFINITIONS } from '../plugins/huaweicloud-core/src/tools.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));

export const TOOL_COUNT_SOURCE = 'plugins/huaweicloud-core/src/tools.mjs';
export const REMOTE_TRANSPORT = 'plugins/huaweicloud-core/src/mcp-server-remote.mjs';
export const SETUP_CLI = 'plugins/huaweicloud-core/src/setup-cli.mjs';

// Live surfaces that state the tool count. Each pattern is scoped to its own file's
// wording so an unrelated "<n> tools" sentence cannot be swept into the same invariant
// (AGENTS.md additionally requires the count to share a line with tools.mjs). Dated
// records (docs/CHANGELOG.md, test notes) are historical by design and stay out.
export const TOOL_COUNT_SURFACES = [
  {
    path: 'AGENTS.md',
    label: 'AGENTS.md',
    pattern: /(\d+)\s+(?:MCP\s+)?tools?\b/gi,
    requiresLineContext: 'tools.mjs',
  },
  {
    path: 'plugins/huaweicloud-core/openclaw.plugin.json',
    label: 'openclaw.plugin.json',
    pattern: /(\d+)\s+MCP\s+tools?\b/gi,
  },
  {
    path: 'integrations/hermes/manifest.yaml',
    label: 'integrations/hermes/manifest.yaml',
    pattern: /MCP tools \((\d+) tools?\b/gi,
  },
  {
    path: 'docs/hermes-windows.md',
    label: 'docs/hermes-windows.md',
    pattern: /All (\d+)\s+tools?\b/gi,
  },
];

export function collectToolCountDeclarations(surface, text) {
  const hits = [];
  text.split(/\r?\n/).forEach((line, index) => {
    if (surface.requiresLineContext && !line.includes(surface.requiresLineContext)) {
      return;
    }
    const pattern = new RegExp(surface.pattern.source, surface.pattern.flags);
    for (const match of line.matchAll(pattern)) {
      hits.push({ line: index + 1, value: Number(match[1]), snippet: match[0].trim() });
    }
  });
  return hits;
}

export function assertSurfaceToolCount(surface, text, expected = TOOL_DEFINITIONS.length) {
  const hits = collectToolCountDeclarations(surface, text);
  assert.ok(
    hits.length > 0,
    `${surface.label} must declare the tool count of ${TOOL_COUNT_SOURCE} so it can be verified`,
  );

  const distinct = [...new Set(hits.map((hit) => hit.value))];
  if (distinct.length > 1) {
    const detail = hits
      .map((hit) => `${hit.value} at line ${hit.line} ("${hit.snippet}")`)
      .join(', ');
    assert.fail(`${surface.label} declares conflicting tool counts: ${detail}`);
  }

  const [hit] = hits;
  assert.equal(
    hit.value,
    expected,
    `${surface.label}:${hit.line} states "${hit.snippet}" (${hit.value} tools) but ${TOOL_COUNT_SOURCE} defines ${expected}`,
  );

  return { path: surface.path, label: surface.label, declared: hit.value, line: hit.line };
}

export function assertAgentsToolCount() {
  const surfaces = TOOL_COUNT_SURFACES.map((surface) => {
    const filePath = join(root, surface.path);
    assert.ok(existsSync(filePath), `Missing ${surface.path}`);
    return assertSurfaceToolCount(surface, readFileSync(filePath, 'utf8'));
  });

  const agentsText = readFileSync(join(root, 'AGENTS.md'), 'utf8');
  for (const rel of [TOOL_COUNT_SOURCE, REMOTE_TRANSPORT, SETUP_CLI]) {
    assert.ok(existsSync(join(root, rel)), `Missing required file: ${rel}`);
    assert.ok(agentsText.includes(rel), `AGENTS.md must reference ${rel} by its real path`);
  }

  return { declared: surfaces[0].declared, actual: TOOL_DEFINITIONS.length, surfaces };
}