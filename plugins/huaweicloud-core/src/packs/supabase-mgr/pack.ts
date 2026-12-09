import type { Pack } from '../../lib/pack-types.ts';
import { SUPABASE_MGR_TOOLS } from './tools.ts';

// The supabase-mgr pack manifest. The pack's child runs from a local source
// checkout (HUAWEICLOUD_SUPABASE_REPO) — source-mode integration, the PyPI
// package lags the repository; no DEPENDENCIES/PACK_DEPENDENCIES entry exists
// because source mode has no installable artifact (no installer, no receipt).
// When the upstream package catches up, add the dep entry + pip-tool
// installer and switch the sidecar resolution to the uvx fallback.
export const supabaseMgrPack: Pack = {
  id: 'supabase-mgr',
  title: 'Supabase MCP (Mgr)',
  description:
    'RDS Supabase application lifecycle management through the official mcp_huaweicloud_rds_supabase_mgr server proxied as a local child process: creation orchestration and scenario-based creation (new or linked PostgreSQL instance), EIP purchase/bind, SSL certificates, OBS storage attach, auth/login config, API key delivery, prepaid orders, app & managed-instance start/stop/restart, security groups, deletion with four-layer protection and residual cleanup — all through one generic call face. Credentials reuse the devkit S1 store automatically; every write runs two-phase (plan_id preview → confirm) under the server-side security model. Load the pack skill huawei-cloud-rds-supabase-mgr (SKILL.md and its references) BEFORE the first supabase_mgr tool call: attempt the direct read under skillRoot, otherwise load it with huaweicloud_retrieve_skill.',
  skills: ['huawei-cloud-rds-supabase-mgr'],
  tools: SUPABASE_MGR_TOOLS.map((tool) => tool.name),
};
