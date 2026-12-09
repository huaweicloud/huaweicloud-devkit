import assert from 'node:assert/strict';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';

import { clearRuntimePacksOverride, resolveEnabledPacks } from '../plugins/huaweicloud-core/src/packs/enable.ts';
import { DEFAULT_OFF_PACKS } from '../plugins/huaweicloud-core/src/lib/dependency-model.ts';
import { PACKS } from '../plugins/huaweicloud-core/src/packs/registry.ts';
import { callTool } from '../plugins/huaweicloud-core/src/tools.ts';
import { createLinkedDevkitServers } from '../plugins/huaweicloud-core/src/mcp-protocol.ts';
import { confirmApprovalToken } from '../plugins/huaweicloud-core/src/lib/approval-tokens.ts';
import { withTempAuthHome } from './hcloud-cli-harness.ts';
import type { PackId } from '../plugins/huaweicloud-core/src/lib/pack-types.ts';

// The packs_configure legs drive the gate through the token mint/confirm
// flow; the approval-mode flip (unset now means ask) requires the token
// posture pinned explicitly at module scope.
process.env.DEVKIT_APPROVAL_MODE = 'token';

const ALL_IDS = PACKS.map((pack) => pack.id);
const OPTIONAL_IDS = ALL_IDS.filter((id) => id !== 'core');

// node --test runs each file in its own process, so mutating process.env here
// cannot leak into the other suites; the try/finally still keeps this file's
// later tests honest.
function withDevkitPacks(value: string, fn: () => Promise<void>) {
  return async () => {
    const previous = process.env.DEVKIT_PACKS;
    process.env.DEVKIT_PACKS = value;
    try {
      await fn();
    } finally {
      if (previous === undefined) delete process.env.DEVKIT_PACKS;
      else process.env.DEVKIT_PACKS = previous;
    }
  };
}

interface ListPacksPayload {
  ok: boolean;
  count: number;
  packs: Array<{ id: PackId; enabled: boolean }>;
}

interface PackInfoPayload {
  ok: boolean;
  enabled?: boolean;
  error?: string;
}

interface SkillPayload {
  ok: boolean;
  error?: string;
}

interface ListSkillsPayload {
  ok: boolean;
  count: number;
  skills: Array<{ name: string; pack: string }>;
  skillRoot?: string;
  error?: string;
}

interface SearchDocsPayload {
  ok: boolean;
  results: Array<{ name: string }>;
}

test('unset DEVKIT_PACKS enables the default surface: every pack minus DEFAULT_OFF_PACKS', () => {
  const enabled = resolveEnabledPacks({});
  for (const id of ALL_IDS) {
    if (id === 'huaweicloud-open-mcp' || id === 'gaussdb' || id === 'supabase-mgr' || id === 'supabase-data') {
      assert.ok(!enabled.has(id), `${id} must be disabled by default (DEFAULT_OFF_PACKS)`);
    } else {
      assert.ok(enabled.has(id), `${id} must be enabled by default`);
    }
  }
});

test('blank DEVKIT_PACKS behaves like unset (default surface)', () => {
  for (const value of ['', '   ']) {
    const enabled = resolveEnabledPacks({ DEVKIT_PACKS: value });
    assert.ok(!enabled.has('huaweicloud-open-mcp'), `DEVKIT_PACKS=${JSON.stringify(value)} must keep open-mcp off`);
    assert.ok(
      !enabled.has('gaussdb') && !enabled.has('supabase-mgr') && !enabled.has('supabase-data'),
      `DEVKIT_PACKS=${JSON.stringify(value)} must keep gaussdb off`,
    );
    assert.ok(enabled.has('sandbox'), `DEVKIT_PACKS=${JSON.stringify(value)} must keep sandbox on`);
  }
});

test('DEFAULT_OFF_PACKS ids opt in through an explicit DEVKIT_PACKS entry', () => {
  const enabled = resolveEnabledPacks({ DEVKIT_PACKS: 'huaweicloud-open-mcp' });
  assert.ok(enabled.has('huaweicloud-open-mcp'), 'explicit opt-in must enable the default-off pack');
  assert.ok(enabled.has('core'), 'core is force-included alongside the opt-in');
  const gaussdbEnabled = resolveEnabledPacks({ DEVKIT_PACKS: 'gaussdb' });
  assert.ok(gaussdbEnabled.has('gaussdb'), 'explicit opt-in must enable the default-off gaussdb pack');
});

test('DEFAULT_OFF_PACKS never contains core (disclosure invariant)', () => {
  assert.ok(!DEFAULT_OFF_PACKS.includes('core'), 'core must never be default-off');
  for (const id of DEFAULT_OFF_PACKS) assert.ok(ALL_IDS.includes(id), `${id} must be a valid pack id`);
});

test('DEVKIT_PACKS splits on commas and trims each item', () => {
  const enabled = resolveEnabledPacks({ DEVKIT_PACKS: ' sandbox , auth ' });
  assert.equal(enabled.size, 3);
  assert.ok(enabled.has('core'));
  assert.ok(enabled.has('sandbox'));
  assert.ok(enabled.has('auth'));
  for (const id of OPTIONAL_IDS) {
    if (id !== 'sandbox' && id !== 'auth') assert.ok(!enabled.has(id), `${id} must stay disabled`);
  }
});

test('core cannot be trimmed: env omitting core still gets it', () => {
  const enabled = resolveEnabledPacks({ DEVKIT_PACKS: 'obs' });
  assert.ok(enabled.has('core'), 'core is force-included even when env omits it');
  assert.ok(enabled.has('obs'));
  assert.equal(enabled.size, 2);
});

test('listing core explicitly is redundant but harmless', () => {
  const enabled = resolveEnabledPacks({ DEVKIT_PACKS: 'core,sandbox' });
  assert.equal(enabled.size, 2);
  assert.ok(enabled.has('core'));
  assert.ok(enabled.has('sandbox'));
});

test('unknown pack id throws fail-fast with the valid id list', () => {
  assert.throws(
    () => resolveEnabledPacks({ DEVKIT_PACKS: 'sandbox,bogus' }),
    (error) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /bogus/, 'the unknown id must be named');
      for (const id of ALL_IDS) {
        assert.match(error.message, new RegExp(`\\b${id}\\b`), `error must list valid id ${id}`);
      }
      return true;
    },
    'unknown DEVKIT_PACKS ids must throw',
  );
});

test('unrelated env vars never influence the resolution', () => {
  const enabled = resolveEnabledPacks({ DEVKIT_PACKS: 'voucher', HCLOUD_BIN: '/elsewhere/hcloud' });
  assert.equal(enabled.size, 2);
  assert.ok(enabled.has('voucher'));
  assert.ok(enabled.has('core'));
});

test(
  'list_packs and pack_info reflect DEVKIT_PACKS enablement',
  withDevkitPacks('sandbox', async () => {
    const listed = (await callTool('huaweicloud_list_packs', {})) as ListPacksPayload;
    assert.equal(listed.ok, true);
    assert.equal(listed.count, ALL_IDS.length, 'list_packs still discloses every pack');
    const flags = new Map(listed.packs.map((pack) => [pack.id, pack.enabled]));
    assert.equal(flags.get('core'), true);
    assert.equal(flags.get('sandbox'), true);
    for (const id of OPTIONAL_IDS) {
      if (id !== 'sandbox') assert.equal(flags.get(id), false, `${id} must report enabled:false`);
    }

    const denied = (await callTool('huaweicloud_pack_info', { pack: 'obs' })) as PackInfoPayload;
    assert.equal(denied.ok, false);
    assert.match(denied.error ?? '', /Pack "obs" is not enabled/);
    assert.match(denied.error ?? '', /DEVKIT_PACKS/, 'the error must explain how to enable the pack');

    const allowed = (await callTool('huaweicloud_pack_info', { pack: 'sandbox' })) as PackInfoPayload;
    assert.equal(allowed.ok, true);
    assert.equal(allowed.enabled, true);
  }),
);

test(
  'retrieveSkill gates disabled-pack skills; search filters them out',
  withDevkitPacks('sandbox', async () => {
    const denied = (await callTool('huaweicloud_retrieve_skill', { name: 'huawei-obs' })) as SkillPayload;
    assert.equal(denied.ok, false);
    assert.match(denied.error ?? '', /Skill "huawei-obs" belongs to pack "obs" which is not enabled/);
    assert.match(denied.error ?? '', /DEVKIT_PACKS/, 'the error must explain how to enable the pack');

    // Service knowledge is owned by the huaweicloud-cli pack, so a pinned env
    // that omits it gates those skills too; core no longer implies service
    // coverage.
    const serviceSkill = (await callTool('huaweicloud_retrieve_skill', { name: 'huawei-ecs' })) as SkillPayload;
    assert.equal(serviceSkill.ok, false, 'service skill must be gated when huaweicloud-cli is disabled');
    assert.match(serviceSkill.error ?? '', /belongs to pack "huaweicloud-cli" which is not enabled/);

    // Core-owned knowledge (the meta-skills) stays fully available.
    const coreSkill = (await callTool('huaweicloud_retrieve_skill', { name: 'huaweicloud-core' })) as SkillPayload;
    assert.equal(coreSkill.ok, true, 'meta-skill must stay retrievable');

    const search = (await callTool('huaweicloud_search_docs', { query: 'obs' })) as SearchDocsPayload;
    assert.equal(search.ok, true);
    const names = new Set(search.results.map((entry) => entry.name));
    assert.ok(!names.has('huawei-obs'), 'disabled-pack skill must be filtered from search results');
    assert.ok(!names.has('huawei-ecs'), 'service skill must be filtered from search results');

    const coreSearch = (await callTool('huaweicloud_search_docs', { query: 'routing' })) as SearchDocsPayload;
    assert.ok(
      coreSearch.results.some((entry) => entry.name === 'huaweicloud-core'),
      'core-owned meta-skill must stay searchable',
    );
  }),
);

test(
  'enabling huaweicloud-cli loads service skills and gates other packs',
  withDevkitPacks('huaweicloud-cli', async () => {
    // Skill gating is half the pack's surface; the tools/list half (core 14, 13
    // on non-session surfaces where packs_configure is withheld, plus the seven
    // CLI execution tools) is pinned by the trimming test below.
    const listed = (await callTool('huaweicloud_list_packs', {})) as ListPacksPayload;
    assert.equal(listed.ok, true);
    const flags = new Map(listed.packs.map((pack) => [pack.id, pack.enabled]));
    assert.equal(flags.get('huaweicloud-cli'), true);
    assert.equal(flags.get('core'), true);
    for (const id of OPTIONAL_IDS) {
      if (id !== 'huaweicloud-cli') assert.equal(flags.get(id), false, `${id} must report enabled:false`);
    }

    const serviceSkill = (await callTool('huaweicloud_retrieve_skill', { name: 'huawei-ecs' })) as SkillPayload;
    assert.equal(serviceSkill.ok, true, 'service skill must load when huaweicloud-cli is enabled');

    const denied = (await callTool('huaweicloud_retrieve_skill', { name: 'huawei-sandbox' })) as SkillPayload;
    assert.equal(denied.ok, false);
    assert.match(denied.error ?? '', /belongs to pack "sandbox" which is not enabled/);
  }),
);

test(
  'enabling only huaweicloud-cli registers the seven CLI execution tools alongside core',
  withDevkitPacks('huaweicloud-cli', async () => {
    // Fail-closed trimming, positive direction: the pack carries the CLI
    // execution face and its approval tools together, so this non-session
    // surface exposes core 14 minus the session-gated packs_configure, plus
    // the seven CLI execution tools.
    const { server, transport } = await createLinkedDevkitServers();
    const client = new Client({ name: 'pack-enable-test', version: '0.0.0' });
    try {
      await client.connect(transport);
      const listed = await client.listTools();
      const names = new Set(listed.tools.map(({ name }) => name));
      assert.equal(names.size, 20, 'core 13 effective + huaweicloud-cli 7');
      for (const name of [
        'huaweicloud_check_cli',
        'huaweicloud_plan_cli_command',
        'huaweicloud_run_readonly_command',
        'huaweicloud_list_operations',
        'huaweicloud_run_approved_command',
        'huaweicloud_show_profile_redacted',
        'huaweicloud_list_regions',
      ]) {
        assert.ok(names.has(name), `${name} must be registered when huaweicloud-cli is enabled`);
      }
      assert.ok(!names.has('huaweicloud_sandbox_connect'), 'a non-cli pack tool must not be registered');
    } finally {
      await client.close();
      await server.close();
    }
  }),
);

test('without DEVKIT_PACKS every skill and pack is available again', async () => {
  const skill = (await callTool('huaweicloud_retrieve_skill', { name: 'huawei-obs' })) as SkillPayload;
  assert.equal(skill.ok, true, 'huawei-obs must be retrievable with no trimming');
  const info = (await callTool('huaweicloud_pack_info', { pack: 'obs' })) as PackInfoPayload;
  assert.equal(info.ok, true);
});

test(
  'list_skills follows DEVKIT_PACKS: trimmed packs are omitted from the catalog',
  withDevkitPacks('core,huaweicloud-cli', async () => {
    // Seam opts mark the stdio surface so the tree-location disclosure is
    // exercised under trimming too: gating is disclosure-level, so skillRoot
    // stays present while the trimmed packs' entries stay absent.
    const result = (await callTool('huaweicloud_list_skills', {}, { onPacksChanged: () => {} })) as ListSkillsPayload;
    assert.equal(result.ok, true);
    assert.ok(result.count > 0, 'huaweicloud-cli carries the twenty service skills');
    assert.ok(result.skillRoot, 'the tree location stays disclosed under trimming (disclosure-level gating)');
    for (const entry of result.skills) {
      assert.equal(entry.pack, 'huaweicloud-cli', 'only the enabled non-core pack may appear');
    }
    const names = new Set(result.skills.map((skill) => skill.name));
    assert.ok(names.has('huawei-ecs'), 'the enabled pack\u2019s skills stay catalogued');
    for (const absent of ['huawei-obs', 'huawei-sandbox', 'huawei-voucher', 'huawei-openapi']) {
      assert.ok(!names.has(absent), `${absent} from a disabled pack must not be catalogued`);
    }
  }),
);

test(
  'list_skills pack filter on a disabled pack returns the enablement error, not a silent empty list',
  withDevkitPacks('core,huaweicloud-cli', async () => {
    const denied = (await callTool('huaweicloud_list_skills', { pack: 'obs' })) as ListSkillsPayload;
    assert.equal(denied.ok, false);
    assert.match(denied.error ?? '', /Pack "obs" is not enabled/);
    assert.match(denied.error ?? '', /DEVKIT_PACKS/, 'the error must explain how to enable the pack');
  }),
);

test('list_skills follows the session override, not just the env posture', async () => {
  // The runtime override wins over env unconditionally (enable.ts), so this
  // is the seam a shared-file env-pinned test could silently lose to; the
  // finally restores the override before any later test reads enablement.
  // packs_configure is approval-gated (PR-3c): the mint/confirm cycle runs
  // inside an isolated auth home so the token never touches the machine's
  // real approvals store.
  await withTempAuthHome(async () => {
    try {
      const envelope = (await callTool(
        'huaweicloud_packs_configure',
        { disable: ['huaweicloud-cli'], approvedByUser: true },
        { onPacksChanged: () => {} },
      )) as { status: string; code: string; approvalToken: string };
      assert.equal(envelope.code, 'USER_CONFIRMATION_REQUIRED');
      assert.equal(confirmApprovalToken(envelope.approvalToken).status, 'confirmed');
      const configured = (await callTool(
        'huaweicloud_packs_configure',
        { disable: ['huaweicloud-cli'], approvalToken: envelope.approvalToken, approvedByUser: true },
        { onPacksChanged: () => {} },
      )) as { ok: boolean; changed: boolean };
      assert.equal(configured.ok, true);
      assert.equal(configured.changed, true);

      const result = (await callTool('huaweicloud_list_skills', {})) as ListSkillsPayload;
      assert.equal(result.ok, true);
      const names = new Set(result.skills.map((skill) => skill.name));
      assert.ok(!names.has('huawei-ecs'), 'the override must gate the catalog even with env unset');
      assert.ok(!result.skills.some((skill) => skill.pack === 'huaweicloud-cli'));
      assert.ok(names.has('huawei-obs'), 'an enabled pack\u2019s skills must stay catalogued under the override');
    } finally {
      clearRuntimePacksOverride();
    }
  });
});
