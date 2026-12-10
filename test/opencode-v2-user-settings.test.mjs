import assert from 'node:assert/strict';
import test from 'node:test';

import { mergeCommandStyle, mergeOpenCodeEntry } from '../plugins/huaweicloud-core/src/mcp-config-merge.mjs';

const MCP_PATH = '/new/devkit/src/mcp-server.mjs';

test('OpenCode V1 environment survives an in-place V2 migration', () => {
  const config = {
    theme: 'dark',
    mcp: {
      servers: { other: { type: 'local', command: ['other-tool'] } },
      'huaweicloud-devkit': {
        type: 'local',
        command: ['node', '/old/devkit/src/mcp-server.mjs', '--custom-option'],
        env: { LOG_LEVEL: 'debug', EXTRA_OPTION: 'custom' },
        enabled: true,
        note: 'keep this field',
      },
    },
  };
  const original = structuredClone(config);
  const { config: next, entry, existing, changed } = mergeOpenCodeEntry(config, { mcpPath: MCP_PATH, era: 'v2' });

  assert.equal(existing, true);
  assert.equal(changed, true);
  assert.deepEqual(entry.environment, original.mcp['huaweicloud-devkit'].env);
  assert.equal(Object.hasOwn(entry, 'env'), false);
  assert.deepEqual(entry.command, ['node', MCP_PATH, '--custom-option']);
  assert.equal(entry.note, 'keep this field');
  assert.deepEqual(next.mcp.servers.other, original.mcp.servers.other);
  assert.equal(Object.hasOwn(next.mcp, 'huaweicloud-devkit'), false);
  assert.equal(next.theme, 'dark');
  assert.deepEqual(config, original);
});

test('a disabled OpenCode V1 entry stays disabled after V2 migration', () => {
  const config = { mcp: { 'huaweicloud-devkit': { type: 'local', command: ['node', MCP_PATH], enabled: false } } };
  const { entry } = mergeOpenCodeEntry(config, { mcpPath: MCP_PATH, era: 'v2' });

  assert.equal(entry.disabled, true);
  assert.equal(Object.hasOwn(entry, 'enabled'), false);
  assert.equal(config.mcp['huaweicloud-devkit'].enabled, false);
});

test('explicit native V2 environment and disabled values remain authoritative', () => {
  const existing = {
    type: 'local',
    command: ['node', MCP_PATH],
    environment: { LOG_LEVEL: 'info' },
    env: { LOG_LEVEL: 'debug' },
    disabled: false,
    enabled: false,
    timeout: { catalog: 400000, execution: 500000 },
  };
  const { entry } = mergeCommandStyle(existing, { mcpPath: MCP_PATH, era: 'v2' });

  assert.deepEqual(entry.environment, { LOG_LEVEL: 'info' });
  assert.equal(entry.disabled, false);
  assert.deepEqual(entry.timeout, existing.timeout);
  assert.deepEqual(existing.env, { LOG_LEVEL: 'debug' });
});

test('a migrated V2 config is unchanged on a second merge', () => {
  const config = {
    mcp: {
      'huaweicloud-devkit': {
        type: 'local',
        command: ['node', MCP_PATH],
        env: { EXTRA_OPTION: 'keep' },
        enabled: false,
      },
    },
  };
  const first = mergeOpenCodeEntry(config, { mcpPath: MCP_PATH, era: 'v2' });
  const saved = JSON.parse(JSON.stringify(first.config));
  const second = mergeOpenCodeEntry(saved, { mcpPath: MCP_PATH, era: 'v2' });

  assert.equal(second.changed, false);
  assert.deepEqual(second.config, saved);
  assert.equal(second.existing, true);
});

test('V1 merges keep the original environment and disabled setting', () => {
  const existing = {
    type: 'local',
    command: ['node', MCP_PATH],
    env: { EXTRA_OPTION: 'keep' },
    enabled: false,
    timeout: 300000,
  };
  const { entry, changed } = mergeCommandStyle(existing, { mcpPath: MCP_PATH, era: 'v1' });

  assert.equal(changed, false);
  assert.deepEqual(entry, existing);
  assert.equal(Object.hasOwn(entry, 'environment'), false);
  assert.equal(Object.hasOwn(entry, 'disabled'), false);
});
