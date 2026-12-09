// AI生成
import type { Pack } from '../../lib/pack-types.ts';
import { SUPABASE_DATA_TOOLS } from './tools.ts';

// The supabase-data pack manifest. Source-mode integration (the child runs
// from the HUAWEICLOUD_SUPABASE_REPO checkout) — no DEPENDENCIES entry exists
// because source mode has no installable artifact. The binding (gateway URL
// + keys) lives in named profiles under supabase-bindings.json; the profile
// is the isolation boundary, and no binding configured means no data plane
// is reachable.
export const supabaseDataPack: Pack = {
  id: 'supabase-data',
  title: 'Supabase MCP (Data)',
  description:
    'REQUIRED FIRST: load the pack skills huawei-cloud-rds-supabase (structure/SQL), huawei-cloud-rds-supabase-usage (usage patterns) and huawei-cloud-rds-supabase-best-practices (optimization) before any call; see huaweicloud_retrieve_skill. RDS Supabase data-plane operations through the official mcp_huaweicloud_rds_supabase server proxied as a local child process: structure query (tables, columns, indexes, constraints, RLS, triggers, functions), hardened execute_sql for init.sql migration batches, auth user management via the GoTrue admin API, storage bucket config, security/performance advisors, and deep inspection (definitions, index & vector stats, pg_cron history, slow-query plans) — all through one generic call face. Bindings are named local profiles (gateway URL + key file references; key values never enter the conversation); the server-side READ/WRITE model, READ_ONLY mode, guardrails and masking authorize every call. Load the pack skills BEFORE the first supabase_data tool call: huawei-cloud-rds-supabase for structure/SQL, huawei-cloud-rds-supabase-usage for usage patterns, huawei-cloud-rds-supabase-best-practices for optimization — attempt the direct read under skillRoot, otherwise load them with huaweicloud_retrieve_skill.',
  skills: ['huawei-cloud-rds-supabase', 'huawei-cloud-rds-supabase-usage', 'huawei-cloud-rds-supabase-best-practices'],
  tools: SUPABASE_DATA_TOOLS.map((tool) => tool.name),
};
