import { createPipToolInstaller } from './pip-tool.ts';

// The supabase-data-mcp installer module: a thin wrapper over the shared
// pip-tool family (pip-tool.ts) pinned to the mcp-huaweicloud-rds-supabase
// package. Same composition rule and zod-free contract as the siblings.
// This module must stay zod-free: it compiles into the unbundled
// dist/setup-cli.js graph, where only undici exists at runtime.

const DATA_PACKAGE = 'mcp-huaweicloud-rds-supabase';

const installer = createPipToolInstaller('supabase-data-mcp', DATA_PACKAGE);

export async function installSupabaseDataTool(): Promise<{ ok: boolean; tier: 'uv' | 'pipx' | 'pip3' | null }> {
  return installer.install();
}

export function uninstallSupabaseData(
  receipt: Parameters<typeof installer.uninstall>[0],
  dir: string,
  ctx: Parameters<typeof installer.uninstall>[2],
) {
  return installer.uninstall(receipt, dir, ctx);
}

export const SUPABASE_DATA_ESCAPE_HATCH = installer.escapeHatch;
