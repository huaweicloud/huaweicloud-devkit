// AI生成
import type { Pack } from '../../lib/pack-types.ts';
import { GAUSSDB_TOOLS } from './tools.ts';

// The gaussdb pack manifest. registry.ts references this from PACKS; the
// tool list is derived from the pack's own definitions, and PACK_OF stays
// the tool-ownership source of truth (structure.test.ts asserts the
// lockstep). The pack's binary dependency (the gaussdb MCP server) is
// declared in lib/dependency-model.ts PACK_DEPENDENCIES, not here. The
// huawei-cloud-gaussdb-mcp skill owns the tool-face teaching (source here,
// generated into the runtime skills/ tree by scripts/sync-skills.mjs).
// The KooCLI gaussdb instance-management skill (huaweicloud-cli pack)
// remains the CLI face; this pack is the MCP face with structured results.
export const gaussdbPack: Pack = {
  id: 'gaussdb',
  title: 'GaussDB MCP',
  description:
    'REQUIRED FIRST: load skill huawei-cloud-gaussdb-mcp (SKILL.md) before any call; see huaweicloud_retrieve_skill. GaussDB management through the official mcp_huaweicloud_gaussdb server proxied as a local child process: instance lifecycle (create/resize/expand/restart/delete), backups and backup policy, parameter inspection and guarded modification, slow-SQL analysis, CES monitoring, asynchronous-job tracking, and prepaid order query/pay/cancel — all through one generic call face. Credentials reuse the devkit S1 file automatically; the server-side security model (confirm=true on dangerous tools, optional READ_ONLY, protected resources, audit) authorizes every call.',
  skills: ['huawei-cloud-gaussdb-mcp'],
  tools: GAUSSDB_TOOLS.map((tool) => tool.name),
};
