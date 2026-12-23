import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import test from 'node:test';

const root = fileURLToPath(new URL('..', import.meta.url));

function source(...parts: string[]): string {
  return readFileSync(join(root, ...parts), 'utf8');
}

const deleteGuide = source(
  'plugins',
  'huaweicloud-core',
  'src',
  'packs',
  'huaweicloud-cli',
  'skills',
  'huawei-ecs',
  'references',
  'delete-instance.md',
);

function between(text: string, startHeading: string, endHeading?: string): string {
  const start = text.indexOf(startHeading);
  assert.ok(start >= 0, `section heading not found: ${startHeading}`);
  const rest = text.slice(start + startHeading.length);
  if (!endHeading) return rest;
  const end = rest.indexOf(endHeading);
  assert.ok(end >= 0, `section end heading not found: ${endHeading}`);
  return rest.slice(0, end);
}

function parseSemanticsTable(markdown: string): Map<string, string> {
  const section = between(markdown, '## 1. Deletion semantics', '## 2.');
  const rows = section
    .split('\n')
    .filter((line) => line.trim().startsWith('|') && line.trim().endsWith('|'))
    .map((line) =>
      line
        .split('|')
        .slice(1, -1)
        .map((cell) => cell.trim()),
    );
  assert.ok(rows.length > 2, 'semantics table must exist');
  const [header, ...body] = rows;
  assert.deepEqual(header, [
    'Resource',
    '`delete_on_termination` policy',
    '`--delete_publicip` / `--delete_volume`',
    'Outcome',
  ]);
  const table = new Map<string, string>();
  for (const cells of body) {
    if (cells.every((cell) => /^[-:]+$/.test(cell))) continue;
    assert.equal(cells.length, 4, `unexpected semantics row: ${cells.join(' | ')}`);
    const [resource, policy, parameter, outcome] = cells;
    table.set(`${resource}|${policy}|${parameter}`, outcome);
  }
  return table;
}

// The scenario expectations are bound to the actual markdown table: flipping a
// checked row in delete-instance.md fails these assertions (the table is the
// single source of truth, not a fixture that defines its own answers).
test('delete-instance.md semantics table drives the deletion scenario outcomes (#1276)', () => {
  const table = parseSemanticsTable(deleteGuide);
  assert.equal(table.size, 15, 'semantics table should cover EIP, data disk, and system disk rows');

  const scenarios = [
    { resource: 'EIP', policy: 'true', parameter: 'omitted', expected: 'deleted' },
    { resource: 'EIP', policy: 'true', parameter: 'false', expected: 'retained' },
    { resource: 'EIP', policy: 'true', parameter: 'true', expected: 'deleted' },
    { resource: 'EIP', policy: 'false', parameter: 'omitted', expected: 'retained' },
    { resource: 'EIP', policy: 'unknown', parameter: 'omitted', expected: 'unverified' },
    { resource: 'Data disk', policy: 'true', parameter: 'omitted', expected: 'deleted' },
    { resource: 'Data disk', policy: 'true', parameter: 'false', expected: 'deleted' },
    { resource: 'Data disk', policy: 'false', parameter: 'omitted', expected: 'retained' },
    { resource: 'Data disk', policy: 'unknown', parameter: 'omitted', expected: 'unverified' },
    { resource: 'System disk', policy: 'n/a', parameter: 'omitted', expected: 'released-with-instance' },
    { resource: 'System disk', policy: 'n/a', parameter: 'false', expected: 'released-with-instance' },
  ];

  for (const { resource, policy, parameter, expected } of scenarios) {
    const key = `${resource}|${policy}|${parameter}`;
    assert.equal(table.get(key), expected, `${key} must resolve to ${expected}`);
  }
});

test('delete-instance.md documents pre-approval listing and residual-charge checks (#1276)', () => {
  const pre = between(deleteGuide, '## 2. Before approval', '## 3.');
  assert.match(pre, /list resources by ID/i);
  assert.match(pre, /per-resource-ID/i);
  assert.match(pre, /delete_on_termination/);
  assert.match(pre, /unknown/i);
  assert.match(pre, /detach\/unmount/i);

  const charges = between(deleteGuide, '## 5. Residual charges', '## 6.');
  assert.match(charges, /usage duration/i);
  assert.match(charges, /计费使用时间/);
});

test('delete-instance.md verifies EIP and EVS by record ID, only explicit 404 = deleted (#1276)', () => {
  const verify = between(deleteGuide, '## 4. After deletion', '## 5.');
  assert.match(verify, /hcloud ECS ListServersDetails[^\n]*--server_id=<instance-id>/);
  assert.match(verify, /hcloud EIP ShowPublicip[^\n]*--publicip_id=<eip-id>/);
  assert.match(verify, /hcloud EVS ShowVolume[^\n]*--volume_id=<volume-id>/);
  assert.match(verify, /explicit 404/i);
  assert.match(verify, /`unverified`/);
  assert.match(verify, /query fail/i);
  // Unfiltered list cannot be the verification command for EIP/EVS.
  assert.doesNotMatch(verify, /hcloud EIP ListPublicips/);
  assert.doesNotMatch(verify, /hcloud EVS ListVolumes/);
});

test('the EIP/EVS by-ID verification commands are not bare unfiltered lists (#1276)', () => {
  const verify = between(deleteGuide, '## 4. After deletion', '## 5.');
  for (const line of verify.split('\n').filter((entry) => entry.trim().startsWith('hcloud '))) {
    assert.doesNotMatch(line, /ListPublicips|ListVolumes/, `verification must filter by ID: ${line}`);
  }
});

test('all affected docs drop the old ECS deletion conclusions and point to delete-instance.md (#1276)', () => {
  const ecsSkill = source(
    'plugins',
    'huaweicloud-core',
    'src',
    'packs',
    'huaweicloud-cli',
    'skills',
    'huawei-ecs',
    'SKILL.md',
  );
  const createInstance = source(
    'plugins',
    'huaweicloud-core',
    'src',
    'packs',
    'huaweicloud-cli',
    'skills',
    'huawei-ecs',
    'references',
    'create-instance.md',
  );
  const troubleshooting = source(
    'plugins',
    'huaweicloud-core',
    'src',
    'packs',
    'huaweicloud-cli',
    'skills',
    'huawei-ecs',
    'references',
    'troubleshooting.md',
  );
  const evs = source(
    'plugins',
    'huaweicloud-core',
    'src',
    'packs',
    'huaweicloud-cli',
    'skills',
    'huawei-ecs',
    'references',
    'evs.md',
  );
  const hcActivity = source(
    'plugins',
    'huaweicloud-core',
    'src',
    'packs',
    'huaweicloud-cli',
    'skills',
    'huawei-ecs',
    'references',
    'hc-activity.md',
  );
  const iacSkill = source(
    'plugins',
    'huaweicloud-core',
    'src',
    'packs',
    'huaweicloud-cli',
    'skills',
    'huawei-iac',
    'SKILL.md',
  );
  const catalog = source(
    'plugins',
    'huaweicloud-core',
    'src',
    'packs',
    'huaweicloud-cli',
    'skills',
    'huawei-iac',
    'references',
    'resource-catalog.md',
  );
  const agents = source('AGENTS.md');
  const riskRules = source('plugins', 'huaweicloud-core', 'safety', 'rules', 'cloud-risk-rules.json');

  const docs: Array<{ name: string; text: string; forbidden: RegExp[]; link?: RegExp }> = [
    {
      name: ecsSkill,
      text: ecsSkill,
      forbidden: [
        /Disk survives instance delete/i,
        /Data disks ARE deleted by default/i,
        /delete_publicip=true --delete_volume=true/i,
      ],
      link: /references\/delete-instance\.md/,
    },
    {
      name: createInstance,
      text: createInstance,
      forbidden: [/delete_publicip=true --delete_volume=true/i, /set to true to avoid orphaned/i],
      link: /references\/delete-instance\.md/,
    },
    {
      name: troubleshooting,
      text: troubleshooting,
      forbidden: [
        /数据盘默认随实例删除/,
        /系统盘不随实例删除/,
        /显式 `true` 才删除/,
        /列表查询返回 404 或实例不在列表中，同样视为删除完成/,
        /delete_publicip=true --delete_volume=true/i,
      ],
      link: /references\/delete-instance\.md/,
    },
    {
      name: evs,
      text: evs,
      forbidden: [/does NOT automatically delete attached EVS volumes unless/i],
      link: /references\/delete-instance\.md/,
    },
    {
      name: hcActivity,
      text: hcActivity,
      forbidden: [/delete_publicip=true --delete_volume=true/i],
      link: /huawei-ecs\/references\/delete-instance\.md/,
    },
    {
      name: iacSkill,
      text: iacSkill,
      forbidden: [/ECS delete defaults leak resources/i, /set `true` when tearing down/i],
      link: /huawei-ecs\/references\/delete-instance\.md/,
    },
    {
      name: catalog,
      text: catalog,
      forbidden: [/delete_publicip=true --delete_volume=true/i, /Set both delete flags true on teardown/i],
      link: /delete-instance\.md/,
    },
    {
      name: agents,
      text: agents,
      forbidden: [/delete_publicip=true[^\n]*default=false leaks EIP/i],
    },
    {
      name: riskRules,
      text: riskRules,
      forbidden: [/set delete_publicip\/delete_volume to false to keep them/i],
    },
  ];

  for (const doc of docs) {
    for (const pattern of doc.forbidden) {
      assert.doesNotMatch(doc.text, pattern, `${doc.name} still carries an old deletion conclusion: ${pattern}`);
    }
    if (doc.link) assert.match(doc.text, doc.link, `${doc.name} must point to delete-instance.md`);
  }
});

test('troubleshooting post-delete verification uses by-ID commands and the unverified rule (#1276)', () => {
  const troubleshooting = source(
    'plugins',
    'huaweicloud-core',
    'src',
    'packs',
    'huaweicloud-cli',
    'skills',
    'huawei-ecs',
    'references',
    'troubleshooting.md',
  );
  const section = between(troubleshooting, '## 删除完成验证', '');
  assert.match(section, /hcloud EIP ShowPublicip[^\n]*--publicip_id=<eip-id>/);
  assert.match(section, /hcloud EVS ShowVolume[^\n]*--volume_id=<volume-id>/);
  assert.match(section, /hcloud ECS ListServersDetails[^\n]*--server_id=<instance-id>/);
  assert.match(section, /显式 404/);
  assert.match(section, /`unverified`/);
  assert.doesNotMatch(section, /--limit=50[^\n]*grep/i);
});
