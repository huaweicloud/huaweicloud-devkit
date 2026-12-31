import { createPipToolInstaller } from './pip-tool.ts';

// The gaussdb-data-mcp installer module: a thin wrapper over the shared
// pip-tool family (pip-tool.ts) pinned to the mcp-server-gaussdb-data
// package (the upstream PyPI release of the DAS-track data-plane server;
// the wheel is byte-identical to the git main tree, so no source-mode
// install exists or is needed). Same composition rule and zod-free
// contract as the siblings. This module must stay zod-free: it compiles
// into the unbundled dist/setup-cli.js graph, where only undici exists at
// runtime.

const GAUSSDB_DATA_PACKAGE = 'mcp-server-gaussdb-data';

const installer = createPipToolInstaller('gaussdb-data-mcp', GAUSSDB_DATA_PACKAGE);

export async function installGaussdbDataTool(): Promise<{ ok: boolean; tier: 'uv' | 'pipx' | 'pip3' | null }> {
  return installer.install();
}

export function uninstallGaussdbData(
  receipt: Parameters<typeof installer.uninstall>[0],
  dir: string,
  ctx: Parameters<typeof installer.uninstall>[2],
) {
  return installer.uninstall(receipt, dir, ctx);
}

export const GAUSSDB_DATA_ESCAPE_HATCH = installer.escapeHatch;
