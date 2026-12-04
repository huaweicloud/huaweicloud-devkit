import { z } from 'zod';

import type { PackToolDefinition, LooseToolSchema } from '../../lib/pack-types.ts';
import { extractProxiedToolArgs } from '../../lib/jsonrpc-child.ts';
import { redactSecrets } from '../../safety-policy.ts';
import { callGaussdbTool, listGaussdbTools, openGaussdbSidecar, restartGaussdbSidecar } from './sidecar.ts';

// Three tools over the gaussdb MCP child: the generic call face (every
// gaussdb server tool, lifecycle and execution alike), the live surface
// listing, and one lifecycle tool that recycles the child in-session. The
// server is the authoritative validator of its own tool inputs and the
// owner of its security model (confirm=true on DANGEROUS tools,
// HUAWEICLOUD_MCP_READ_ONLY, protected-resource rules, audit); the zod
// schema here only guards the boundary, and the sidecar normalizes results
// to {ok, tool, ...}. The served description of gaussdb_call is the
// zero-cost name-discovery path at the tools/list layer.

const gaussdbRestartSchema = z.looseObject({});

const gaussdbListToolsSchema = z.looseObject({});

const gaussdbCallSchema = z.looseObject({
  tool: z
    .string()
    .describe('GaussDB server tool name, e.g. list_instances, get_instance (see huaweicloud_gaussdb_list_tools).'),
  toolArgs: z
    .record(z.string(), z.unknown())
    .optional()
    .describe('Arguments object for the gaussdb tool (exact schema per tools/list).'),
});

async function handleGaussdbRestart() {
  try {
    const { pid, spawns } = await restartGaussdbSidecar();
    return { ok: true, pid, spawns, note: 'gaussdb child recycled; an upgraded binary is now active' };
  } catch (error) {
    return { ok: false, error: redactSecrets(error instanceof Error ? error.message : String(error)) };
  }
}

async function handleGaussdbListTools() {
  try {
    const tools = await listGaussdbTools();
    return { ok: true, count: tools.length, tools };
  } catch (error) {
    return { ok: false, error: redactSecrets(error instanceof Error ? error.message : String(error)) };
  }
}

async function handleGaussdbCall(args: Record<string, unknown>) {
  const parsed = extractProxiedToolArgs(args);
  if ('error' in parsed) return { ok: false, error: parsed.error };
  const { tool, toolArgs } = parsed;

  try {
    await openGaussdbSidecar();
  } catch (error) {
    return { ok: false, error: redactSecrets(error instanceof Error ? error.message : String(error)) };
  }
  return await callGaussdbTool(tool, toolArgs);
}

export const GAUSSDB_TOOLS = [
  {
    name: 'huaweicloud_gaussdb_list_tools',
    description:
      "List the gaussdb MCP child's live tool surface (names, descriptions, input schemas) as its tools/list reports. Use it to check gaussdb capabilities before generic calls — instance lifecycle, backups, parameters, slow SQL, monitoring, and prepaid orders. Read-only; needs no credentials.",
    schema: gaussdbListToolsSchema,
    handler: handleGaussdbListTools,
  },
  {
    name: 'huaweicloud_gaussdb_call',
    description:
      'Call one gaussdb server tool generically with tool and toolArgs — the single face for every GaussDB management tool. Credentials resolve automatically from the huaweicloud-devkit S1 file; no AK/SK is needed. Read tools (list_instances, get_instance, list_flavors, discover_create_options, list_backups, get_backup_policy, get_instance_parameters, analyze_slow_sql, list_monitoring_metrics, query_monitoring_metrics, get_job, wait_job, get_order) forward immediately. Write tools (create_instance, resize_instance, expand_instance, restart_instance, update_instance_parameters, create_manual_backup, configure_backup_policy) and DANGEROUS tools (delete_instance, pay_order, cancel_order) follow the server-side security model: pass confirm=true only after the user has approved the specific operation and its arguments — a standing go-ahead for the task is not consent for a delete or payment; HUAWEICLOUD_MCP_READ_ONLY (operator-configured) blocks writes outright. First-time flows: discover_create_options before create_instance; get_order before pay_order/cancel_order (amount and currency from the order, never inferred).',
    schema: gaussdbCallSchema,
    handler: handleGaussdbCall,
  },
  {
    name: 'huaweicloud_gaussdb_restart',
    description:
      'Recycle the gaussdb MCP child of this MCP server process, e.g. after upgrading the server on the host while the session was live. In-flight gaussdb calls are interrupted when the old child stops. No arguments. In-process lifecycle only; needs no credentials.',
    schema: gaussdbRestartSchema,
    handler: handleGaussdbRestart,
  },
] as const satisfies readonly PackToolDefinition[];

export type GaussdbToolName = (typeof GAUSSDB_TOOLS)[number]['name'];

export const GAUSSDB_TOOL_SCHEMAS: Readonly<Record<GaussdbToolName, LooseToolSchema>> = {
  huaweicloud_gaussdb_list_tools: gaussdbListToolsSchema,
  huaweicloud_gaussdb_call: gaussdbCallSchema,
  huaweicloud_gaussdb_restart: gaussdbRestartSchema,
};

export const GAUSSDB_TOOL_HANDLERS: Readonly<Record<GaussdbToolName, PackToolDefinition['handler']>> = {
  huaweicloud_gaussdb_list_tools: handleGaussdbListTools,
  huaweicloud_gaussdb_call: handleGaussdbCall,
  huaweicloud_gaussdb_restart: handleGaussdbRestart,
};
