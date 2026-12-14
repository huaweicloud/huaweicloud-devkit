import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { TOOL_DEFINITIONS } from '../plugins/huaweicloud-core/src/tools.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));

export const TOOL_COUNT_SOURCE = 'plugins/huaweicloud-core/src/tools.mjs';
export const REMOTE_TRANSPORT = 'plugins/huaweicloud-core/src/mcp-server-remote.mjs';

// Any "<n> tools" / "<n> MCP tool definitions" statement in AGENTS.md is a claim about
// TOOL_DEFINITIONS.length. Keep a single number so the two documented spots cannot drift apart.
const TOOL_COUNT_PATTERN = /(\d+)\s+(?:MCP\s+)?tools?\b/gi;

export function declaredToolCounts(text) {
  return [...text.matchAll(TOOL_COUNT_PATTERN)].map((match) => Number(match[1]));
}

export function assertAgentsToolCount() {
  const agentsPath = join(root, 'AGENTS.md');
  assert.ok(existsSync(agentsPath), 'Missing AGENTS.md');

  const text = readFileSync(agentsPath, 'utf8');
  const counts = declaredToolCounts(text);

  assert.ok(
    counts.length > 0,
    `AGENTS.md must declare the MCP tool count of ${TOOL_COUNT_SOURCE} so it can be verified`,
  );
  assert.equal(
    new Set(counts).size,
    1,
    `AGENTS.md declares conflicting tool counts (${[...new Set(counts)].join(', ')}); keep a single number`,
  );
  assert.equal(
    counts[0],
    TOOL_DEFINITIONS.length,
    `AGENTS.md declares ${counts[0]} MCP tools but ${TOOL_COUNT_SOURCE} defines ${TOOL_DEFINITIONS.length}`,
  );

  for (const rel of [TOOL_COUNT_SOURCE, REMOTE_TRANSPORT]) {
    assert.ok(existsSync(join(root, rel)), `Missing required file: ${rel}`);
    assert.ok(text.includes(rel), `AGENTS.md must reference ${rel} by its real path`);
  }

  return { declared: counts[0], actual: TOOL_DEFINITIONS.length };
}
