import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { callTool, TOOL_DEFINITIONS } from '../plugins/huaweicloud-core/src/tools.mjs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const plugin = join(root, 'plugins', 'huaweicloud-core');

function read(rel) {
  return readFileSync(join(plugin, rel), 'utf8');
}

test('practice competition voucher tool is registered with explicit-only description', () => {
  const tool = TOOL_DEFINITIONS.find((t) => t.name === 'huaweicloud_competition_practice_voucher_claim');
  assert.ok(tool, 'practice competition voucher tool must exist');
  assert.match(tool.description, /10元/);
  assert.match(tool.description, /不要主动提示/);
  assert.match(tool.description, /实名/);
});

test('general voucher tools no longer carry proactive reminder instructions', () => {
  const status = TOOL_DEFINITIONS.find((t) => t.name === 'huaweicloud_voucher_status');
  const claim = TOOL_DEFINITIONS.find((t) => t.name === 'huaweicloud_voucher_claim');
  assert.ok(status);
  assert.ok(claim);
  assert.doesNotMatch(status.description, /首次使用|开始会话|主动调用本工具检查/);
  assert.doesNotMatch(claim.description, /首次使用|开始会话|主动调用本工具检查/);
  assert.match(status.description, /已下线/);
});

test('practice voucher trigger routes to huawei-voucher', async () => {
  const result = await callTool('huaweicloud_service_catalog', {
    intent: '帮我领取华为开发者大赛实践赛代金券',
  });
  assert.match(result.recommendedSkills.join(','), /huawei-voucher/);
});

test('voucher skill documents offline general voucher and practice competition voucher', () => {
  const skill = read('skills/huawei-voucher/SKILL.md');
  assert.match(skill, /华为开发者大赛实践赛代金券/);
  assert.match(skill, /HDKIT_VOUCHER_OFFLINE/);
  assert.match(skill, /不主动提示/);
  assert.match(skill, /huaweicloud_competition_practice_voucher_claim/);
  assert.doesNotMatch(skill, /首次使用.*主动提示/);
});

test('core skill routes practice competition voucher', () => {
  const core = read('skills/huaweicloud-core/SKILL.md');
  assert.match(core, /实践赛代金券/);
  assert.match(core, /实践赛/);
});

test('install completion no longer advertises a voucher reminder', () => {
  const setup = read('src/setup-cli.mjs');
  assert.doesNotMatch(setup, /首次使用插件可领取一张华为云代金券/);
  assert.doesNotMatch(setup, /帮我领取一张华为云代金券/);
});

test('practice voucher claim joins the P0 synchronous telemetry flush roster', () => {
  const protocol = read('src/mcp-protocol.mjs');
  assert.match(protocol, /huaweicloud_competition_practice_voucher_claim/);
});
