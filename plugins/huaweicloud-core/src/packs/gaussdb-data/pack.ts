import type { Pack } from '../../lib/pack-types.ts';
import { GAUSSDB_DATA_TOOLS } from './tools.ts';

// The gaussdb-data pack manifest. registry.ts references this from PACKS; the
// tool list is derived from the pack's own definitions, and PACK_OF stays
// the tool-ownership source of truth (structure.test.ts asserts the
// lockstep). The pack's binary dependency (the gaussdb data-plane MCP
// server) is declared in lib/dependency-model.ts PACK_DEPENDENCIES, not
// here. The huawei-cloud-gaussdb-data-mcp skill owns the tool-face teaching
// (source here, generated into the runtime skills/ tree by
// scripts/sync-skills.mjs). The gaussdb pack is the management-plane face
// (instance lifecycle through the OpenAPI catalog); this pack is the
// data-plane face (in-database SQL through the DAS transport track). Their
// credential models differ deliberately: the management plane reuses the
// devkit S1 file, while the data plane reads the operator-provided
// GAUSSDB_DATA_MCP_CREDENTIALS_FILE — the devkit injects nothing here.
export const gaussdbDataPack: Pack = {
  id: 'gaussdb-data',
  title: 'GaussDB Data MCP',
  description:
    'REQUIRED FIRST: load skill huawei-cloud-gaussdb-data-mcp (SKILL.md) before any call; see huaweicloud_retrieve_skill. GaussDB data-plane SQL through the official mcp_server_gaussdb_data server proxied as a local child process: single-statement SQL across three server-side-guarded channels (READ / WRITE DML / DANGEROUS DDL), execution plans, schema/table/column browsing with column comments, connection probes, user-database selection guidance, and DAS connection registration. SQL executes over the DAS (Data Admin Service) control-plane HTTPS track — the database port is never publicly reachable, and Oracle-compatible (A/ORA) syntax is the first-priority scenario. Configuration is operator-owned via environment variables (GAUSSDB_DATA_MCP_CREDENTIALS_FILE + GAUSSDB_DATA_MCP_DRIVER=das); database passwords stay server-side and never enter the conversation; DAS per-connection rate limiting means a hung request must never be retried.',
  skills: ['huawei-cloud-gaussdb-data-mcp'],
  tools: GAUSSDB_DATA_TOOLS.map((tool) => tool.name),
};
