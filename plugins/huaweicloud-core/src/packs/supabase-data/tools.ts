// AI生成
import { z } from 'zod';

import type { PackToolDefinition, LooseToolSchema } from '../../lib/pack-types.ts';
import { extractProxiedToolArgs, makeProxyRestartHandler } from '../../lib/jsonrpc-child.ts';
import { diagnoseSupabaseDataConfig } from '../../lib/supabase-config-diagnostics.ts';
import { redactSecrets } from '../../safety-policy.ts';
import {
  callSupabaseDataTool,
  listSupabaseDataTools,
  openSupabaseDataSidecar,
  restartSupabaseDataSidecar,
} from './sidecar.ts';

// Three tools over the supabase-data MCP child: the generic call face (35
// tools: structure query, hardened execute_sql, auth users, storage config,
// advisors, deep inspection), the live surface listing, and one lifecycle
// tool. The optional `profile` argument on the call face selects the
// binding (see sidecar.ts) — this pack's call handler carries the profile
// switch, so list/restart use the shared factories while the call face is
// written out (the shared call factory has no profile hook).

const dataRestartSchema = z.looseObject({});

const dataListToolsSchema = z.looseObject({});

const dataCallSchema = z.looseObject({
  tool: z
    .string()
    .describe(
      'Supabase data tool name, e.g. list_tables, execute_sql, get_rls_status (see huaweicloud_supabase_data_list_tools).',
    ),
  toolArgs: z
    .record(z.string(), z.unknown())
    .optional()
    .describe('Arguments object for the data tool (exact schema per tools/list).'),
  profile: z
    .string()
    .optional()
    .describe(
      "Optional binding profile name from supabase-bindings.json. Omit for the default profile; switching profiles recycles the child with that app's gateway URL and keys.",
    ),
});

// The list face doubles as the read-only binding diagnosis (#1256 D2):
// bindings path/validity and profile names on every call, no shell probing.
async function handleSupabaseDataListTools(): Promise<Record<string, unknown>> {
  const config = diagnoseSupabaseDataConfig();
  try {
    const tools = await listSupabaseDataTools();
    return { ok: true, count: tools.length, tools, config };
  } catch (error) {
    return { ok: false, error: redactSecrets(error instanceof Error ? error.message : String(error)), config };
  }
}

async function handleSupabaseDataCall(args: Record<string, unknown>) {
  const parsed = extractProxiedToolArgs(args);
  if ('error' in parsed) return { ok: false, error: parsed.error };
  const { tool, toolArgs } = parsed;
  const profile = typeof args.profile === 'string' && args.profile.trim() ? args.profile.trim() : undefined;

  try {
    await openSupabaseDataSidecar();
  } catch (error) {
    return { ok: false, error: redactSecrets(error instanceof Error ? error.message : String(error)) };
  }
  return await callSupabaseDataTool(tool, toolArgs, profile);
}

export const SUPABASE_DATA_TOOLS = [
  {
    name: 'huaweicloud_supabase_data_list_tools',
    description:
      "REQUIRED FIRST: load the pack skills huawei-cloud-rds-supabase (structure/SQL), huawei-cloud-rds-supabase-usage (usage patterns) and huawei-cloud-rds-supabase-best-practices (optimization) before any call; see huaweicloud_retrieve_skill. List the supabase-data MCP child's live tool surface (names, descriptions, input schemas) as its tools/list reports. The response also carries a `config` diagnosis (bindings path/validity, profile names) so you never need printenv or shell to decide whether the pack is configured — 35 tools across six domains: structure query (tables, columns, indexes, constraints, foreign keys, RLS policies, triggers, functions), hardened SQL execution (init.sql migration batches in one transaction), auth user management (GoTrue admin API), storage config, platform advisors (security/performance checks), and deep inspection (function/trigger definitions, index & vector stats, pg_cron history, slow-query plans). Read-only; needs no credentials.",
    schema: dataListToolsSchema,
    handler: handleSupabaseDataListTools,
  },
  {
    name: 'huaweicloud_supabase_data_call',
    description:
      "REQUIRED FIRST: load the pack skills huawei-cloud-rds-supabase (structure/SQL), huawei-cloud-rds-supabase-usage (usage patterns) and huawei-cloud-rds-supabase-best-practices (optimization) before any call; see huaweicloud_retrieve_skill. Call one supabase-data server tool generically with tool and toolArgs — the single face for the running RDS Supabase app's data plane. The binding (gateway URL + anon/service-role keys) comes from the local supabase-bindings.json profiles; key values never enter the conversation. Optional profile selects the binding (switching recycles the child). READ tools (list_tables, list_rls_policies, get_advisors, explain_query, ...) forward immediately; WRITE tools (execute_sql migrations, auth user create/update/delete, storage config, rebuild_hooks) follow the server-side security model — execute_sql runs through the hardened service-role RPC with the in-database read_only whitelist. service-role keys bypass RLS: never point a profile at an untrusted app. First-time flow: get_project_url (verifies binding) → list_tables → get_rls_status.",
    schema: dataCallSchema,
    handler: handleSupabaseDataCall,
  },
  {
    name: 'huaweicloud_supabase_data_restart',
    description:
      'Recycle the supabase-data MCP child of this MCP server process, e.g. after updating the source checkout or editing the active binding while the session was live. In-flight calls are interrupted when the old child stops. No arguments. In-process lifecycle only; needs no credentials.',
    schema: dataRestartSchema,
    handler: makeProxyRestartHandler(
      restartSupabaseDataSidecar,
      'supabase-data child recycled; an upgraded checkout is now active',
    ),
  },
] as const satisfies readonly PackToolDefinition[];

export type SupabaseDataToolName = (typeof SUPABASE_DATA_TOOLS)[number]['name'];

export const SUPABASE_DATA_TOOL_SCHEMAS: Readonly<Record<SupabaseDataToolName, LooseToolSchema>> = {
  huaweicloud_supabase_data_list_tools: dataListToolsSchema,
  huaweicloud_supabase_data_call: dataCallSchema,
  huaweicloud_supabase_data_restart: dataRestartSchema,
};

export const SUPABASE_DATA_TOOL_HANDLERS: Readonly<Record<SupabaseDataToolName, PackToolDefinition['handler']>> = {
  huaweicloud_supabase_data_list_tools: handleSupabaseDataListTools,
  huaweicloud_supabase_data_call: handleSupabaseDataCall,
  huaweicloud_supabase_data_restart: makeProxyRestartHandler(
    restartSupabaseDataSidecar,
    'supabase-data child recycled; an upgraded checkout is now active',
  ),
};
