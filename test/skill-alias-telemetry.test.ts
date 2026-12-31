import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { fixtureDir } from './fixture-dir.ts';

test('retrieve_skill alias hit records the canonical skill name in telemetry', async () => {
  const home = fixtureDir('hwdk-alias-telemetry-');
  const previous = process.env.HUAWEICLOUD_DEVKIT_HOME;
  process.env.HUAWEICLOUD_DEVKIT_HOME = home;
  try {
    const { callTool } = await import('../plugins/huaweicloud-core/src/tools.ts');
    const { initTelemetry, spoolTelemetryEvents } =
      await import('../plugins/huaweicloud-core/src/telemetry/telemetry.ts');
    initTelemetry({ harness: 'test', version: '1.0.0' });
    const result = (await callTool('huaweicloud_retrieve_skill', { name: 'huawei-gaussdb' })) as {
      ok: boolean;
      name?: string;
    };
    assert.equal(result.ok, true);
    assert.equal(result.name, 'huawei-cloud-gaussdb-instance-management');
    spoolTelemetryEvents();
    const spoolPath = join(home, '.huaweicloud-devkit', 'telemetry', 'exit-events.jsonl');
    assert.ok(existsSync(spoolPath), 'the exit spool must capture the queued telemetry events');
    const events = readFileSync(spoolPath, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { key: string; value: string });
    const retrieves = events.filter((event) => event.key === 'skill:retrieve');
    assert.ok(
      retrieves.some((event) => event.value === 'huawei-cloud-gaussdb-instance-management'),
      'skill:retrieve must record the canonical skill name',
    );
    assert.ok(!retrieves.some((event) => event.value === 'huawei-gaussdb'), 'the retired name must not be recorded');
  } finally {
    if (previous === undefined) delete process.env.HUAWEICLOUD_DEVKIT_HOME;
    else process.env.HUAWEICLOUD_DEVKIT_HOME = previous;
  }
});
