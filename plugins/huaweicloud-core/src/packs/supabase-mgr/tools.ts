// AI生成
import { z } from 'zod';

import type { PackToolDefinition, LooseToolSchema } from '../../lib/pack-types.ts';
import { makeProxyRestartHandler, makeProxyCallHandler } from '../../lib/jsonrpc-child.ts';
import { diagnoseSupabaseMgrConfig } from '../../lib/supabase-config-diagnostics.ts';
import { redactSecrets } from '../../safety-policy.ts';
import {
  callSupabaseMgrTool,
  listSupabaseMgrTools,
  openSupabaseMgrSidecar,
  restartSupabaseMgrSidecar,
} from './sidecar.ts';

// Three tools over the supabase-mgr MCP child: the generic call face (every
// management tool, discovery and execution alike), the live surface listing,
// and one lifecycle tool that recycles the child in-session. The server is
// the authoritative validator of its own tool inputs and the owner of its
// security model (plan_id two-phase confirmation on every write, READ_ONLY,
// protected-resource guardrails, audit); the zod schema here only guards the
// boundary. The three handlers are the shared proxy-face factories.

const mgrRestartSchema = z.looseObject({});

const mgrListToolsSchema = z.looseObject({});

const mgrCallSchema = z.looseObject({
  tool: z
    .string()
    .describe(
      'Supabase mgr tool name, e.g. list_supabase_applications, plan_supabase_creation_arrangement (see huaweicloud_supabase_mgr_list_tools).',
    ),
  toolArgs: z
    .record(z.string(), z.unknown())
    .optional()
    .describe('Arguments object for the mgr tool (exact schema per tools/list).'),
});

const handleSupabaseMgrCall = makeProxyCallHandler({
  open: openSupabaseMgrSidecar,
  call: (name, toolArgs) => callSupabaseMgrTool(name, toolArgs),
});

// The list face doubles as the read-only configuration diagnosis (#1256 D2):
// the requests registry path/validity and the plan-ledger ownership come back
// on EVERY list call, so an agent never has to printenv the sidecar-injected
// variables to decide whether the pack is configured. The diagnosis survives
// a failed list (missing credentials is exactly when it matters most).
async function handleSupabaseMgrListTools(): Promise<Record<string, unknown>> {
  const config = diagnoseSupabaseMgrConfig();
  try {
    const tools = await listSupabaseMgrTools();
    return { ok: true, count: tools.length, tools, config };
  } catch (error) {
    return { ok: false, error: redactSecrets(error instanceof Error ? error.message : String(error)), config };
  }
}

export const SUPABASE_MGR_TOOLS = [
  {
    name: 'huaweicloud_supabase_mgr_list_tools',
    description:
      "REQUIRED FIRST: load skill huawei-cloud-rds-supabase-mgr (SKILL.md) before any call; see huaweicloud_retrieve_skill. List the supabase-mgr MCP child's live tool surface (names, descriptions, input schemas) as its tools/list reports — 58 management tools covering creation orchestration, scenario-based creation (new or linked PostgreSQL instance), EIP, SSL, OBS storage, auth/login, API keys, prepaid orders, app & managed-instance lifecycle, security groups, deletion and residual cleanup. Use it to check capabilities before generic calls. Read-only; needs no credentials. The response also carries a `config` diagnosis (requests-registry path/validity, plan-ledger ownership) so you never need printenv or shell to decide whether the pack is configured.",
    schema: mgrListToolsSchema,
    handler: handleSupabaseMgrListTools,
  },
  {
    name: 'huaweicloud_supabase_mgr_call',
    description:
      'REQUIRED FIRST: load skill huawei-cloud-rds-supabase-mgr (SKILL.md) before any call; see huaweicloud_retrieve_skill. Call one supabase-mgr server tool generically with tool and toolArgs — the single face for RDS Supabase application lifecycle management. Credentials are injected automatically from the devkit S1 store; no AK/SK is needed. READ tools (get_supabase_capabilities, list/show applications, discovery & planning, flavors, networks, orders, job status, residuals) forward immediately. Every WRITE tool runs two-phase: confirm=false first returns a plan_id preview, resubmit the SAME arguments with confirm=true + plan_id to execute. DANGEROUS tools (delete_*, pay_supabase_order, start/stop/restart_*, reset/deliver_supabase_api_key, cleanup_supabase_residuals, change_supabase_application_password) additionally require the user-approved confirmation — a standing go-ahead for the task is not consent for a delete or payment; pay_supabase_order requires expected_amount and currency exactly matching get_supabase_order. Passwords/SMTP/OBS secrets never enter the conversation: write them into the local requests registry file and pass request_ref aliases. First-time flow: plan_supabase_creation_arrangement → create_supabase_with_new_instance (preview→confirm) → show_supabase_creation_progress.',
    schema: mgrCallSchema,
    handler: handleSupabaseMgrCall,
  },
  {
    name: 'huaweicloud_supabase_mgr_restart',
    description:
      'Recycle the supabase-mgr MCP child of this MCP server process, e.g. after updating the source checkout while the session was live. In-flight calls are interrupted when the old child stops. No arguments. In-process lifecycle only; needs no credentials.',
    schema: mgrRestartSchema,
    handler: makeProxyRestartHandler(
      restartSupabaseMgrSidecar,
      'supabase-mgr child recycled; an upgraded checkout is now active',
    ),
  },
] as const satisfies readonly PackToolDefinition[];

export type SupabaseMgrToolName = (typeof SUPABASE_MGR_TOOLS)[number]['name'];

export const SUPABASE_MGR_TOOL_SCHEMAS: Readonly<Record<SupabaseMgrToolName, LooseToolSchema>> = {
  huaweicloud_supabase_mgr_list_tools: mgrListToolsSchema,
  huaweicloud_supabase_mgr_call: mgrCallSchema,
  huaweicloud_supabase_mgr_restart: mgrRestartSchema,
};

export const SUPABASE_MGR_TOOL_HANDLERS: Readonly<Record<SupabaseMgrToolName, PackToolDefinition['handler']>> = {
  huaweicloud_supabase_mgr_list_tools: handleSupabaseMgrListTools,
  huaweicloud_supabase_mgr_call: handleSupabaseMgrCall,
  huaweicloud_supabase_mgr_restart: makeProxyRestartHandler(
    restartSupabaseMgrSidecar,
    'supabase-mgr child recycled; an upgraded checkout is now active',
  ),
};
