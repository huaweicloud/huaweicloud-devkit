import { createPipToolInstaller } from './pip-tool.ts';

// The supabase-mgr-mcp installer module: a thin wrapper over the shared
// pip-tool family (pip-tool.ts) pinned to the mcp-huaweicloud-rds-supabase-mgr
// package. The wrapper keeps the export face the composition table
// (installers/table.ts) imports; the tier chain, receipts, and
// receipt-gated uninstall live in the family. One module per installable
// dependency remains the composition rule. This module must stay zod-free:
// it compiles into the unbundled dist/setup-cli.js graph, where only undici
// exists at runtime.

const MGR_PACKAGE = 'mcp-huaweicloud-rds-supabase-mgr';

const installer = createPipToolInstaller('supabase-mgr-mcp', MGR_PACKAGE);

export async function installSupabaseMgrTool(): Promise<{ ok: boolean; tier: 'uv' | 'pipx' | 'pip3' | null }> {
  return installer.install();
}

export function uninstallSupabaseMgr(
  receipt: Parameters<typeof installer.uninstall>[0],
  dir: string,
  ctx: Parameters<typeof installer.uninstall>[2],
) {
  return installer.uninstall(receipt, dir, ctx);
}

export const SUPABASE_MGR_ESCAPE_HATCH = installer.escapeHatch;
