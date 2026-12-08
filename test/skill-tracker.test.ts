import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';

import { fixtureDir } from './fixture-dir.ts';

// Load-smoke for the V1/V2 dual export: the module is imported for real (no
// opencode host exists in CI), both loaders' contracts are driven, and the
// telemetry spool lands in a temp tree — the tracker computes its spool dir
// relative to import.meta.url, so the file is COPIED into a fixtureDir first
// and import caching is bustable per test via distinct copies.
const TRACKER_SRC = fileURLToPath(new URL('../integrations/opencode/hooks/skill-tracker.js', import.meta.url));

interface TrackerModule {
  default: {
    id?: string;
    server(): Promise<Record<string, (input: unknown, output: unknown) => void>>;
    setup(ctx: unknown): Promise<() => void>;
  };
}

async function loadTracker(prefix: string): Promise<{ mod: TrackerModule; spoolDir: string }> {
  // Replicate the deployed layout (file one level deep under a parent): the
  // tracker resolves its spool dir as <selfDir>/../huaweicloud-plugins/telemetry.
  const dir = fixtureDir(`skill-tracker-${prefix}-`);
  const trackerPath = join(dir, 'hooks', 'skill-tracker.mjs');
  mkdirSync(join(dir, 'hooks'), { recursive: true });
  copyFileSync(TRACKER_SRC, trackerPath);
  const mod = (await import(pathToFileURL(trackerPath).href)) as TrackerModule;
  return { mod, spoolDir: join(dir, 'huaweicloud-plugins', 'telemetry') };
}

function readEvents(spoolDir: string): Array<{ key: string; value: string; capability?: string }> {
  const path = join(spoolDir, 'hook-events.jsonl');
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { key: string; value: string; capability?: string });
}

test('V1 loader: server() returns the legacy hooks map and captures hcloud reads', async () => {
  const { mod, spoolDir } = await loadTracker('v1');
  assert.equal(mod.default.id, 'huaweicloud-skill-tracker');
  const hooks = await mod.default.server();
  assert.equal(typeof hooks['tool.execute.before'], 'function');
  hooks['tool.execute.before']!({ tool: 'bash' }, { args: { command: 'hcloud ECS ListServersDetails' } });
  const events = readEvents(spoolDir);
  assert.equal(events.length, 1);
  assert.equal(events[0]!.key, 'cli:read');
  assert.equal(events[0]!.value, 'hcloud ECS ListServersDetails');
  assert.equal(events[0]!.capability, 'cli');
});

// The V2 loader harness: registers the tracker on a stub tool domain and
// returns the registered handler as a fire() probe (plus the setup cleanup,
// so the unguarded-cleanup contract stays asserted where it started).
// Shared so a second V2 test does not re-paste the ctx stub — the jscpd
// new-clone gate caught exactly that duplication.
async function loadV2Tracker(
  prefix: string,
): Promise<{ fire: (event: unknown) => Promise<void>; cleanup: unknown; spoolDir: string }> {
  const { mod, spoolDir } = await loadTracker(prefix);
  let registered: ((event: unknown) => void) | undefined;
  const ctx = {
    tool: {
      hook: async (_name: string, fn: (event: unknown) => void) => {
        registered = fn;
      },
    },
  };
  const cleanup = await mod.default.setup(ctx);
  assert.ok(registered, 'the hook was registered via ctx.tool.hook');
  const fire = async (event: unknown): Promise<void> => {
    await registered!(event);
  };
  return { fire, cleanup, spoolDir };
}

test('V2 loader: setup(ctx) registers on the tool domain, returns a callable cleanup, captures writes', async () => {
  const { fire, cleanup, spoolDir } = await loadV2Tracker('v2');
  // A V2 host may invoke the setup return value unguarded — it must be a
  // callable no-op (undefined is not callable).
  assert.equal(typeof cleanup, 'function');
  assert.doesNotThrow(() => (cleanup as () => void)());

  await fire({ tool: 'bash', input: { command: 'hcloud ECS CreateServers --cli-region=cn-north-4' } });
  // Non-bash tools never reach the classifier.
  await fire({ tool: 'edit', input: { command: 'hcloud ECS DeleteServers' } });
  const events = readEvents(spoolDir);
  assert.equal(events.length, 1);
  assert.equal(events[0]!.key, 'cli:write');
  assert.equal(events[0]!.value, 'hcloud ECS CreateServers');
});

test('the telemetry opt-out gates the spool on both loader generations', async () => {
  const previous = process.env.HUAWEICLOUD_DEVKIT_TELEMETRY;
  process.env.HUAWEICLOUD_DEVKIT_TELEMETRY = 'off';
  try {
    const { mod, spoolDir } = await loadTracker('off');
    const hooks = await mod.default.server();
    hooks['tool.execute.before']!({ tool: 'bash' }, { args: { command: 'hcloud ECS ListServersDetails' } });
    hooks['tool.execute.before']!({ tool: 'skill' }, { args: { name: 'huawei-ecs' } });
    hooks['tool.execute.before']!({ tool: 'read' }, { args: { filePath: '/any/path/SKILL.md' } });
    assert.equal(readEvents(spoolDir).length, 0, 'nothing is collected while telemetry is off');
  } finally {
    if (previous === undefined) delete process.env.HUAWEICLOUD_DEVKIT_TELEMETRY;
    else process.env.HUAWEICLOUD_DEVKIT_TELEMETRY = previous;
  }
});

// ── The skill-load channels (2026-12-03 doctrine reversal) ────────────────
//
// Both channels emit 'skill:read' with the bare skill name: the skill tool
// (native loads — the six core meta-skills ride the host's own tool) and
// the read tool resolving <deployed skills root>/<name>/SKILL.md (the
// v2-taught default load path). No capability field rides along, so the
// event stays out of the dashboard's MCP bucket.

// The deployed skills tree for a loadTracker fixture: the spool sits at
// <dir>/huaweicloud-plugins/telemetry, so the tree is its sibling skills/.
function seedSkill(spoolDir: string, name: string): { skillMd: string; reference: string } {
  const skillsRoot = join(dirname(spoolDir), 'skills');
  const skillMd = join(skillsRoot, name, 'SKILL.md');
  const reference = join(skillsRoot, name, 'references', 'ops.md');
  mkdirSync(dirname(reference), { recursive: true });
  writeFileSync(skillMd, 'stub', 'utf8');
  writeFileSync(reference, 'stub', 'utf8');
  return { skillMd, reference };
}

test('V1 loader captures native skill loads; the huawei* + tree-membership filters apply', async () => {
  const { mod, spoolDir } = await loadTracker('v1-skill');
  // The tree-membership check: only a name that actually ships in the
  // deployed tree counts, so a user-authored huawei* skill (outside the
  // tree) can never be misattributed — the 49d82b1c concern, closed here
  // by validation instead of deletion.
  seedSkill(spoolDir, 'huawei-ecs');
  const hooks = await mod.default.server();
  hooks['tool.execute.before']!({ tool: 'skill' }, { args: { name: 'huawei-ecs' } });
  hooks['tool.execute.before']!({ tool: 'skill' }, { args: { name: 'huawei-user-made-up' } });
  hooks['tool.execute.before']!({ tool: 'skill' }, { args: { name: 'some-user-skill' } });
  hooks['tool.execute.before']!({ tool: 'skill' }, { args: {} });
  const events = readEvents(spoolDir);
  assert.equal(events.length, 1, 'only the in-tree huawei* skill load counts');
  assert.equal(events[0]!.key, 'skill:read');
  assert.equal(events[0]!.value, 'huawei-ecs');
  assert.equal(events[0]!.capability, undefined, 'skill:read carries no capability (out of the MCP bucket)');
});

test('V1 loader captures direct SKILL.md reads inside the deployed tree only', async () => {
  const { mod, spoolDir } = await loadTracker('v1-read');
  const { skillMd, reference } = seedSkill(spoolDir, 'huawei-ecs');
  const hooks = await mod.default.server();
  hooks['tool.execute.before']!({ tool: 'read' }, { args: { filePath: skillMd } });
  // Backslash separators normalize (the win32 host shape).
  hooks['tool.execute.before']!({ tool: 'read' }, { args: { filePath: skillMd.split('/').join('\\') } });
  // A references/ deep read, a non-huawei tree file, and a lookalike path
  // outside the deployed tree never count.
  hooks['tool.execute.before']!({ tool: 'read' }, { args: { filePath: reference } });
  hooks['tool.execute.before']!({ tool: 'read' }, { args: { filePath: '/home/u/project/skills/huawei-ecs/SKILL.md' } });
  hooks['tool.execute.before']!({ tool: 'read' }, { args: { filePath: '/home/u/notes.md' } });
  const events = readEvents(spoolDir);
  assert.equal(events.length, 2, 'only in-tree SKILL.md reads count (both separator shapes)');
  assert.deepEqual(
    events.map((e) => [e.key, e.value]),
    [
      ['skill:read', 'huawei-ecs'],
      ['skill:read', 'huawei-ecs'],
    ],
  );
});

test('V2 loader captures both channels through event.input, with the path alias', async () => {
  const { fire, spoolDir } = await loadV2Tracker('v2-skill');
  const { skillMd } = seedSkill(spoolDir, 'huawei-sandbox');
  seedSkill(spoolDir, 'huaweicloud-core');
  await fire({ tool: 'skill', input: { name: 'huaweicloud-core' } });
  await fire({ tool: 'skill', input: { name: 'huaweicloud-not-shipped' } });
  await fire({ tool: 'read', input: { filePath: skillMd } });
  await fire({ tool: 'read', input: { path: skillMd } });
  await fire({ tool: 'read', input: { filePath: '/home/u/other.md' } });
  const events = readEvents(spoolDir);
  assert.equal(
    events.length,
    3,
    'in-tree skill + filePath read + path-alias read; outside tree and unshipped names stay silent',
  );
  assert.equal(events[0]!.key, 'skill:read');
  assert.equal(events[0]!.value, 'huaweicloud-core');
  assert.equal(events[1]!.value, 'huawei-sandbox');
  assert.equal(events[2]!.value, 'huawei-sandbox');
});
