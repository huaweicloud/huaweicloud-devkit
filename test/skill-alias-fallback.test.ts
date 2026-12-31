import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { callTool } from '../plugins/huaweicloud-core/src/tools.ts';
import { SKILL_ALIASES, SKILLS_ROOT } from '../plugins/huaweicloud-core/src/skill-disclosure.ts';
import { SKILL_OWNER } from '../plugins/huaweicloud-core/src/capability-catalog.ts';

interface RetrieveSkillResult {
  ok: boolean;
  error?: string;
  name?: string;
  content?: string;
  references: Array<{ filename: string; content: string }>;
  alias?: { requested: string; canonical: string; notice: string };
}

const LEGACY_SKILL_ALIASES = {
  'huawei-gaussdb': 'huawei-cloud-gaussdb-instance-management',
  'huawei-dds-dcs': 'huawei-cloud-dds-dcs-instance-management',
  'huawei-dew': 'huawei-cloud-dew-key-management',
  'huawei-cts': 'huawei-cloud-cts-trace-management',
  'huawei-waf-aad': 'huawei-cloud-waf-aad-rule-management',
  'huawei-apig': 'huawei-cloud-apig-instance-management',
  'huawei-deployment': 'huawei-cloud-deployment-task-management',
  'huawei-smn-dms': 'huawei-cloud-smn-dms-message',
} as const;

test('retrieve_skill resolves every legacy skill name to its canonical v2 skill with a migration notice', async () => {
  for (const [legacy, canonical] of Object.entries(LEGACY_SKILL_ALIASES)) {
    const result = (await callTool('huaweicloud_retrieve_skill', { name: legacy })) as RetrieveSkillResult;
    assert.equal(result.ok, true, `${legacy}: ${result.error}`);
    assert.equal(result.name, canonical);
    assert.match(result.content!, new RegExp(`^---\\r?\\nname: ${canonical}`));
    assert.ok(result.references.length > 0, `${legacy} must carry the canonical skill references`);
    assert.equal(result.alias?.requested, legacy);
    assert.equal(result.alias?.canonical, canonical);
    assert.match(result.alias?.notice ?? '', new RegExp(legacy));
    assert.match(result.alias?.notice ?? '', new RegExp(canonical));
  }
});

test('retrieve_skill still rejects unknown skill names with a not-found error', async () => {
  const result = (await callTool('huaweicloud_retrieve_skill', { name: 'huawei-not-a-skill' })) as RetrieveSkillResult;
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /Skill "huawei-not-a-skill" not found/);
  assert.equal(result.content, undefined);
  assert.equal(result.alias, undefined);
});

test('legacy skill alias map is complete, targets exist, and no duplicate legacy directories ship', () => {
  assert.deepEqual(SKILL_ALIASES, LEGACY_SKILL_ALIASES);
  for (const [legacy, canonical] of Object.entries(SKILL_ALIASES)) {
    assert.ok(existsSync(join(SKILLS_ROOT, canonical, 'SKILL.md')), `${canonical} must exist in the skills tree`);
    assert.ok(SKILL_OWNER.has(canonical), `${canonical} must carry a pack owner`);
    assert.ok(
      !existsSync(join(SKILLS_ROOT, legacy, 'SKILL.md')),
      `${legacy} must not have a duplicate skill directory`,
    );
  }
});

test('legacy skill alias keeps the canonical skill pack-enablement gate', async () => {
  const previous = process.env.DEVKIT_PACKS;
  process.env.DEVKIT_PACKS = 'sandbox';
  try {
    const denied = (await callTool('huaweicloud_retrieve_skill', { name: 'huawei-gaussdb' })) as RetrieveSkillResult;
    assert.equal(denied.ok, false);
    assert.match(
      denied.error ?? '',
      /Skill "huawei-cloud-gaussdb-instance-management" belongs to pack "huaweicloud-cli" which is not enabled/,
    );
  } finally {
    if (previous === undefined) delete process.env.DEVKIT_PACKS;
    else process.env.DEVKIT_PACKS = previous;
  }
});

test('retrieve_skill treats prototype-key shaped names as unknown, never throwing', async () => {
  const result = (await callTool('huaweicloud_retrieve_skill', { name: 'constructor' })) as RetrieveSkillResult;
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /Skill "constructor" not found/);
  assert.equal(result.content, undefined);
  assert.equal(result.alias, undefined);
});
