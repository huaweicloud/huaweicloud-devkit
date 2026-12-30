import { z } from 'zod';

import type { PackToolDefinition, LooseToolSchema } from '../../lib/pack-types.ts';
import { makeProxyListHandler, makeProxyRestartHandler, makeProxyCallHandler } from '../../lib/jsonrpc-child.ts';
import {
  callGaussdbDataTool,
  listGaussdbDataTools,
  openGaussdbDataSidecar,
  restartGaussdbDataSidecar,
} from './sidecar.ts';

// Three tools over the gaussdb-data MCP child: the generic call face (all
// eleven data-plane tools: three SQL channels, explain, schema/table browsing,
// connection probes, user-database guidance, DAS registration), the live
// surface listing, and one lifecycle tool that recycles the child in-session.
// The server is the authoritative validator of its own tool inputs and the
// owner of its security model (three-layer SQL whitelist + channel lock,
// least-privilege accounts, credentials-file separation; READ/WRITE/DANGEROUS
// channel discipline, GAUSSDB_DATA_MCP_READ_ONLY default true,
// GAUSSDB_DATA_MCP_ENABLE_DDL default false); the zod schema here only guards
// the boundary. The three handlers are the shared proxy-face factories
// (lib/jsonrpc-child.ts) — this pack adds no pre-forward logic of its own.
// Credential posture is option A: the child inherits the operator's env
// (GAUSSDB_DATA_MCP_CREDENTIALS_FILE et al.); the devkit injects nothing and
// the DB password never enters this process's conversation.

const gaussdbDataRestartSchema = z.looseObject({});

const gaussdbDataListToolsSchema = z.looseObject({});

const gaussdbDataCallSchema = z.looseObject({
  tool: z
    .string()
    .describe(
      'GaussDB data server tool name, e.g. gaussdb_execute_sql, gaussdb_list_user_databases (see huaweicloud_gaussdb_data_list_tools).',
    ),
  toolArgs: z
    .record(z.string(), z.unknown())
    .optional()
    .describe('Arguments object for the gaussdb-data tool (exact schema per tools/list).'),
});

const handleGaussdbDataCall = makeProxyCallHandler({
  open: openGaussdbDataSidecar,
  call: (name, toolArgs) => callGaussdbDataTool(name, toolArgs),
});

export const GAUSSDB_DATA_TOOLS = [
  {
    name: 'huaweicloud_gaussdb_data_list_tools',
    description:
      "REQUIRED FIRST: load skill huawei-cloud-gaussdb-data-mcp (SKILL.md) before any call; see huaweicloud_retrieve_skill. List the gaussdb-data MCP child's live tool surface (names, descriptions, input schemas) as its tools/list reports — the eleven data-plane tools across three SQL channels (READ/WRITE/DANGEROUS), execution-plan, schema/table/column browsing, connection probes, user-database guidance, and DAS connection registration. Use it to check gaussdb-data capabilities before generic calls. Read-only; needs no credentials.",
    schema: gaussdbDataListToolsSchema,
    handler: makeProxyListHandler(listGaussdbDataTools),
  },
  {
    name: 'huaweicloud_gaussdb_data_call',
    description:
      "REQUIRED FIRST: load skill huawei-cloud-gaussdb-data-mcp (SKILL.md) before any call; see huaweicloud_retrieve_skill. Call one gaussdb-data server tool generically with tool and toolArgs — the single face for in-database SQL over the DAS transport track (database port zero-exposure; Oracle-compatible A/ORA syntax first-priority). Configuration comes from the operator's environment: GAUSSDB_DATA_MCP_CREDENTIALS_FILE (credentials.json with AK/SK + per-instance DAS connection ids) and GAUSSDB_DATA_MCP_DRIVER=das; the devkit injects nothing and database passwords never enter the conversation. Channel discipline is server-side: gaussdb_execute_sql (READ) forwards immediately; WRITE (gaussdb_execute_sql_write DML, gaussdb_register_das_connection) and DANGEROUS (gaussdb_execute_sql_dangerous DDL) follow the server-side security model — blocked by GAUSSDB_DATA_MCP_READ_ONLY (default true) / GAUSSDB_DATA_MCP_ENABLE_DDL (default false), and DANGEROUS additionally carries a confirmation envelope. DAS rate-limit discipline: keep calls low-frequency; a hung request must NEVER be retried (wait or recreate the connection). First-use flow: gaussdb_is_database_connected → gaussdb_list_user_databases (pick/create a user database) → SQL in that database.",
    schema: gaussdbDataCallSchema,
    handler: handleGaussdbDataCall,
  },
  {
    name: 'huaweicloud_gaussdb_data_restart',
    description:
      'Recycle the gaussdb-data MCP child of this MCP server process, e.g. after upgrading the server on the host or editing credentials.json posture while the session was live (credentials.json itself hot-reloads; this recycles the process). In-flight gaussdb-data calls are interrupted when the old child stops. No arguments. In-process lifecycle only; needs no credentials.',
    schema: gaussdbDataRestartSchema,
    handler: makeProxyRestartHandler(
      restartGaussdbDataSidecar,
      'gaussdb-data child recycled; an upgraded binary is now active',
    ),
  },
] as const satisfies readonly PackToolDefinition[];

export type GaussdbDataToolName = (typeof GAUSSDB_DATA_TOOLS)[number]['name'];

export const GAUSSDB_DATA_TOOL_SCHEMAS: Readonly<Record<GaussdbDataToolName, LooseToolSchema>> = {
  huaweicloud_gaussdb_data_list_tools: gaussdbDataListToolsSchema,
  huaweicloud_gaussdb_data_call: gaussdbDataCallSchema,
  huaweicloud_gaussdb_data_restart: gaussdbDataRestartSchema,
};

export const GAUSSDB_DATA_TOOL_HANDLERS: Readonly<Record<GaussdbDataToolName, PackToolDefinition['handler']>> = {
  huaweicloud_gaussdb_data_list_tools: makeProxyListHandler(listGaussdbDataTools),
  huaweicloud_gaussdb_data_call: handleGaussdbDataCall,
  huaweicloud_gaussdb_data_restart: makeProxyRestartHandler(
    restartGaussdbDataSidecar,
    'gaussdb-data child recycled; an upgraded binary is now active',
  ),
};
