// AI生成
import { z } from 'zod';

import type { PackToolDefinition, LooseToolSchema } from '../../lib/pack-types.ts';
import { makeProxyListHandler, makeProxyRestartHandler, makeProxyCallHandler } from '../../lib/jsonrpc-child.ts';
import { callGaussdbTool, listGaussdbTools, openGaussdbSidecar, restartGaussdbSidecar } from './sidecar.ts';

// Three tools over the gaussdb MCP child: the generic call face (every
// gaussdb server tool, lifecycle and execution alike), the live surface
// listing, and one lifecycle tool that recycles the child in-session. The
// server is the authoritative validator of its own tool inputs and the
// owner of its security model (confirm=true on DANGEROUS tools,
// HUAWEICLOUD_MCP_READ_ONLY, protected-resource rules, audit); the zod
// schema here only guards the boundary. The three handlers are the shared
// proxy-face factories (lib/jsonrpc-child.ts) — this pack adds no
// pre-forward logic of its own.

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

const handleGaussdbCall = makeProxyCallHandler({
  open: openGaussdbSidecar,
  call: (name, toolArgs) => callGaussdbTool(name, toolArgs),
});

export const GAUSSDB_TOOLS = [
  {
    name: 'huaweicloud_gaussdb_list_tools',
    description:
      "REQUIRED FIRST: load skill huawei-cloud-gaussdb-mcp (SKILL.md) before any call; see huaweicloud_retrieve_skill. List the gaussdb MCP child's live tool surface (names, descriptions, input schemas) as its tools/list reports — instance lifecycle, backups, parameters, slow SQL, CES monitoring, prepaid orders, and the OpenAPI catalog. Use it to check gaussdb capabilities before generic calls. Read-only; needs no credentials.",
    schema: gaussdbListToolsSchema,
    handler: makeProxyListHandler(listGaussdbTools),
  },
  {
    name: 'huaweicloud_gaussdb_call',
    description:
      'REQUIRED FIRST: load skill huawei-cloud-gaussdb-mcp (SKILL.md) before any call; see huaweicloud_retrieve_skill. Call one gaussdb server tool generically with tool and toolArgs — the single face for every GaussDB management tool. Credentials resolve automatically from the devkit S1 file; no AK/SK is needed. READ tools (list_instances, get_instance, list_flavors, discover_create_options, list_backups, get_backup_policy, get_instance_parameters, analyze_slow_sql, list_monitoring_metrics, query_monitoring_metrics, get_job, wait_job, get_order) forward immediately. Write tools (create_instance, resize_instance, expand_instance, restart_instance, update_instance_parameters, create_manual_backup, configure_backup_policy) and DANGEROUS tools (delete_instance, pay_order, cancel_order) follow the server-side security model: pass confirm=true only after the user has approved the specific operation and its arguments — a standing go-ahead for the task is not consent for a delete or payment; HUAWEICLOUD_MCP_READ_ONLY (operator-configured) blocks writes outright. First-time flows: discover_create_options before create_instance; get_order before pay_order/cancel_order (amount and currency from the order, never inferred).',
    schema: gaussdbCallSchema,
    handler: handleGaussdbCall,
  },
  {
    name: 'huaweicloud_gaussdb_restart',
    description:
      'Recycle the gaussdb MCP child of this MCP server process, e.g. after upgrading the server on the host while the session was live. In-flight gaussdb calls are interrupted when the old child stops. No arguments. In-process lifecycle only; needs no credentials.',
    schema: gaussdbRestartSchema,
    handler: makeProxyRestartHandler(restartGaussdbSidecar, 'gaussdb child recycled; an upgraded binary is now active'),
  },
] as const satisfies readonly PackToolDefinition[];

export type GaussdbToolName = (typeof GAUSSDB_TOOLS)[number]['name'];

export const GAUSSDB_TOOL_SCHEMAS: Readonly<Record<GaussdbToolName, LooseToolSchema>> = {
  huaweicloud_gaussdb_list_tools: gaussdbListToolsSchema,
  huaweicloud_gaussdb_call: gaussdbCallSchema,
  huaweicloud_gaussdb_restart: gaussdbRestartSchema,
};

export const GAUSSDB_TOOL_HANDLERS: Readonly<Record<GaussdbToolName, PackToolDefinition['handler']>> = {
  huaweicloud_gaussdb_list_tools: makeProxyListHandler(listGaussdbTools),
  huaweicloud_gaussdb_call: handleGaussdbCall,
  huaweicloud_gaussdb_restart: makeProxyRestartHandler(
    restartGaussdbSidecar,
    'gaussdb child recycled; an upgraded binary is now active',
  ),
};
