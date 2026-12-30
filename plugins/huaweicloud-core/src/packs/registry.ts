import type { ToolName } from '../tools.ts';
import type { Pack, PackId, PackToolDefinition } from '../lib/pack-types.ts';
import { updatePack } from './update/pack.ts';
import { sandboxPack } from './sandbox/pack.ts';
import { authPack } from './auth/pack.ts';
import { obsPack } from './obs/pack.ts';
import { discoveryPack } from './discovery/pack.ts';
import { huaweicloudCliPack } from './huaweicloud-cli/pack.ts';
import { huaweicloudOpenMcpPack } from './huaweicloud-open-mcp/pack.ts';
import { secretsPack } from './secrets/pack.ts';
import { gaussdbPack } from './gaussdb/pack.ts';
import { GAUSSDB_TOOL_HANDLERS } from './gaussdb/tools.ts';
import { gaussdbDataPack } from './gaussdb-data/pack.ts';
import { GAUSSDB_DATA_TOOL_HANDLERS } from './gaussdb-data/tools.ts';
import { supabaseMgrPack } from './supabase-mgr/pack.ts';
import { SUPABASE_MGR_TOOL_HANDLERS } from './supabase-mgr/tools.ts';
import { supabaseDataPack } from './supabase-data/pack.ts';
import { SUPABASE_DATA_TOOL_HANDLERS } from './supabase-data/tools.ts';
import { UPDATE_TOOL_HANDLERS } from './update/tools.ts';
import { SANDBOX_TOOL_HANDLERS } from './sandbox/tools.ts';
import { AUTH_TOOL_HANDLERS } from './auth/tools.ts';
import { OBS_TOOL_HANDLERS } from './obs/tools.ts';
import { DISCOVERY_TOOL_HANDLERS } from './discovery/tools.ts';
import { HUAWEICLOUD_OPEN_MCP_TOOL_HANDLERS } from './huaweicloud-open-mcp/tools.ts';
import { HUAWEICLOUD_CLI_TOOL_HANDLERS, HUAWEICLOUD_CLI_APPROVAL_SPECS } from './huaweicloud-cli/tools.ts';
import { SANDBOX_APPROVAL_SPECS } from './sandbox/approval.ts';
import { SECRETS_TOOL_HANDLERS } from './secrets/tools.ts';
import { AUTH_APPROVAL_SPECS } from './auth/approval.ts';
import { OBS_APPROVAL_SPECS } from './obs/approval.ts';
import { UPDATE_APPROVAL_SPECS } from './update/approval.ts';
import { SECRETS_APPROVAL_SPECS } from './secrets/approval.ts';
import { PACKS_CONFIGURE_APPROVAL_SPEC } from '../packs-configure.ts';
import type { ApprovalSpec } from '../approval-types.ts';
import { APPROVAL_TOOLS } from '../approval-roster.ts';

// PackId and the Pack interface live in src/lib/pack-types.ts alongside
// PackToolDefinition, so packs and the registry share one vocabulary module.

// PACK_OF is the single source of truth for tool → pack ownership. The
// satisfies check turns a missing or extra key into a compile error, so this
// map always covers exactly the TOOL_DEFINITIONS registry.
export const PACK_OF = {
  huaweicloud_check_cli: 'huaweicloud-cli',
  huaweicloud_plan_cli_command: 'huaweicloud-cli',
  huaweicloud_run_readonly_command: 'huaweicloud-cli',
  huaweicloud_list_operations: 'huaweicloud-cli',
  huaweicloud_run_approved_command: 'huaweicloud-cli',
  huaweicloud_show_profile_redacted: 'huaweicloud-cli',
  huaweicloud_hook_check_command: 'core',
  huaweicloud_hook_check_artifacts: 'core',
  huaweicloud_hook_check_deploy_plan: 'core',
  huaweicloud_service_catalog: 'core',
  huaweicloud_explain_error: 'core',
  huaweicloud_search_docs: 'core',
  huaweicloud_retrieve_skill: 'core',
  huaweicloud_skill_loaded: 'core',
  huaweicloud_list_regions: 'huaweicloud-cli',
  huaweicloud_get_regional_availability: 'core',
  huaweicloud_list_packs: 'core',
  huaweicloud_pack_info: 'core',
  huaweicloud_list_skills: 'core',
  huaweicloud_packs_configure: 'core',
  huaweicloud_submit_feedback: 'core',
  huaweicloud_search_marketplace: 'discovery',
  huaweicloud_get_service_icon: 'discovery',
  huaweicloud_detect_framework: 'discovery',
  huaweicloud_setup_obs_config: 'obs',
  huaweicloud_obs_set_website_config: 'obs',
  huaweicloud_obs_set_cors: 'obs',
  huaweicloud_auth_status: 'auth',
  huaweicloud_auth_sync: 'auth',
  huaweicloud_auth_init: 'auth',
  huaweicloud_auth_switch: 'auth',
  huaweicloud_auth_confirm: 'auth',
  huaweicloud_check_account_type: 'auth',
  huaweicloud_sandbox_exec_with_session: 'sandbox',
  huaweicloud_sandbox_exec_one_shot: 'sandbox',
  huaweicloud_sandbox_exec_poll: 'sandbox',
  huaweicloud_sandbox_close_session: 'sandbox',
  huaweicloud_sandbox_upload_file: 'sandbox',
  huaweicloud_sandbox_upload_project: 'sandbox',
  huaweicloud_sandbox_deploy_nginx: 'sandbox',
  huaweicloud_sandbox_deploy_check: 'sandbox',
  huaweicloud_sandbox_expose_tunnel: 'sandbox',
  huaweicloud_sandbox_expose_poll: 'sandbox',
  huaweicloud_sandbox_renew_tunnel: 'sandbox',
  huaweicloud_sandbox_keepalive_watchdog: 'sandbox',
  huaweicloud_sandbox_check_user: 'sandbox',
  huaweicloud_sandbox_sign_agreement: 'sandbox',
  huaweicloud_sandbox_connect: 'sandbox',
  huaweicloud_sandbox_credentials: 'sandbox',
  huaweicloud_sandbox_shutdown: 'sandbox',
  huaweicloud_check_update: 'update',
  huaweicloud_upgrade: 'update',
  huaweicloud_gateway_list_tools: 'huaweicloud-open-mcp',
  huaweicloud_gateway_call: 'huaweicloud-open-mcp',
  huaweicloud_gateway_restart: 'huaweicloud-open-mcp',
  huaweicloud_secret_set: 'secrets',
  huaweicloud_secret_list: 'secrets',
  huaweicloud_secret_delete: 'secrets',
  huaweicloud_gaussdb_list_tools: 'gaussdb',
  huaweicloud_gaussdb_call: 'gaussdb',
  huaweicloud_gaussdb_restart: 'gaussdb',
  huaweicloud_gaussdb_data_list_tools: 'gaussdb-data',
  huaweicloud_gaussdb_data_call: 'gaussdb-data',
  huaweicloud_gaussdb_data_restart: 'gaussdb-data',
  huaweicloud_supabase_mgr_list_tools: 'supabase-mgr',
  huaweicloud_supabase_mgr_call: 'supabase-mgr',
  huaweicloud_supabase_mgr_restart: 'supabase-mgr',
  huaweicloud_supabase_data_list_tools: 'supabase-data',
  huaweicloud_supabase_data_call: 'supabase-data',
  huaweicloud_supabase_data_restart: 'supabase-data',
} as const satisfies Record<ToolName, PackId>;

// The pack-owned tool names: every PACK_OF key whose owner is not core.
// Derived from PACK_OF (the ownership truth) rather than hand-listed from the
// per-pack XToolName unions, so moving a tool into a pack automatically adds
// it here — and the PACK_TOOL_HANDLERS check below immediately demands its
// handler.
type NonCoreToolNames = {
  [K in keyof typeof PACK_OF]: (typeof PACK_OF)[K] extends Exclude<PackId, 'core'> ? K : never;
}[keyof typeof PACK_OF];
export type PackToolName = NonCoreToolNames;

// Central pack dispatch table: the per-pack handler maps merged once
// (DISCOVERY, OBS, AUTH, SANDBOX, UPDATE, OPENAPI, HUAWEICLOUD_CLI, SECRETS,
// GAUSSDB, GAUSSDB-DATA, SUPABASE-MGR, SUPABASE-DATA).
// The satisfies check closes the loop at compile time — a pack tool that
// exists in PACK_OF but has no merged handler entry (missing from a pack's
// X_TOOL_HANDLERS, or a whole pack's spread forgotten here) fails the build
// instead of failing at call time. Same spread-merge shape as TOOL_SCHEMAS
// in tool-schemas.ts.
export const PACK_TOOL_HANDLERS = {
  ...DISCOVERY_TOOL_HANDLERS,
  ...OBS_TOOL_HANDLERS,
  ...AUTH_TOOL_HANDLERS,
  ...SANDBOX_TOOL_HANDLERS,
  ...UPDATE_TOOL_HANDLERS,
  ...HUAWEICLOUD_OPEN_MCP_TOOL_HANDLERS,
  ...HUAWEICLOUD_CLI_TOOL_HANDLERS,
  ...SECRETS_TOOL_HANDLERS,
  ...GAUSSDB_TOOL_HANDLERS,
  ...GAUSSDB_DATA_TOOL_HANDLERS,
  ...SUPABASE_MGR_TOOL_HANDLERS,
  ...SUPABASE_DATA_TOOL_HANDLERS,
} satisfies Record<PackToolName, PackToolDefinition['handler']>;

// Runtime guard over the same table: true exactly for the PackToolName
// literals. callTool dispatches pack tools through it before the core
// switch, and the narrowing it provides is what keeps the switch's
// never-guard honest about covering only the core remainder.
export function isPackToolName(name: ToolName): name is PackToolName {
  return Object.hasOwn(PACK_TOOL_HANDLERS, name);
}

// The per-pack approval specs merged once, keyed exactly by the roster
// (approval-roster.ts). The satisfies check closes the loop at compile
// time in ONE direction — for real, because the roster is a const tuple:
// a roster entry without a spec fails the Record's required keys, and a
// spec the roster does not carry fails the excess-property check — but
// ONLY for inline object literals. A spread merge (the shape PR-3 uses
// to add its per-pack spec tables, `{ ...A, ...B }`) introduces object
// types TypeScript does not excess-check (round 10, finding 2: a
// spread-in spec for an unrostered tool typechecked, silently gated, and
// recorded an ask-mode consent no popup ever showed — a spec-only
// registration is invisible to the hook exemption, _meta, and the
// ask-rule writers the roster drives). The runtime invariant in
// test/structure.test.ts (every APPROVAL_SPECS key must be a roster
// member) closes the spread direction: a pack spec whose tool the roster
// does not carry fails the battery loud. The dispatch-layer gate
// (src/approval-gate.ts, called from tools.ts after the vendor gate)
// resolves each call's spec from this table; the roster itself stays a
// plain string tuple so the .mjs hook and PR-2's opencode writer can
// import it without the registry graph.
export type ApprovalRosterName = (typeof APPROVAL_TOOLS)[number];

export const APPROVAL_SPECS = {
  ...HUAWEICLOUD_CLI_APPROVAL_SPECS,
  ...SANDBOX_APPROVAL_SPECS,
  ...AUTH_APPROVAL_SPECS,
  ...OBS_APPROVAL_SPECS,
  ...UPDATE_APPROVAL_SPECS,
  ...SECRETS_APPROVAL_SPECS,
  huaweicloud_packs_configure: PACKS_CONFIGURE_APPROVAL_SPEC,
} satisfies Record<ApprovalRosterName, ApprovalSpec>;

// Per-pack tool lists invert PACK_OF instead of hand-writing name lists, so a
// pack can never claim an unassigned or non-existent tool.
function toolsFor(id: PackId): ToolName[] {
  return (Object.keys(PACK_OF) as ToolName[]).filter((tool) => PACK_OF[tool] === id);
}

// skills are claims over the plugin skills/ directories; the pack tests fail
// when one is claimed twice, left unclaimed, or removed. Every skill's
// authoritative source lives in its owning pack's skills/ dir — the six
// meta-skills in src/packs/core/skills/, the twenty service skills in
// src/packs/huaweicloud-cli/skills/ — generated into the runtime tree by
// scripts/sync-skills.mjs.
export const PACKS: readonly Pack[] = [
  {
    id: 'core',
    title: 'Core',
    description:
      'KooCLI command planning and execution, hook risk checks, capability catalog, documentation and skill retrieval, region discovery, and DevKit feedback submission for Huawei Cloud agent tasks.',
    skills: [
      'huaweicloud-api-and-sdk',
      'huaweicloud-capability-discovery',
      'huaweicloud-cli-and-auth',
      'huaweicloud-core',
      'huaweicloud-safety',
      'huaweicloud-troubleshooting',
    ],
    tools: toolsFor('core'),
  },
  huaweicloudCliPack,
  sandboxPack,
  authPack,
  obsPack,
  updatePack,
  discoveryPack,
  huaweicloudOpenMcpPack,
  secretsPack,
  gaussdbPack,
  gaussdbDataPack,
  supabaseMgrPack,
  supabaseDataPack,
];
