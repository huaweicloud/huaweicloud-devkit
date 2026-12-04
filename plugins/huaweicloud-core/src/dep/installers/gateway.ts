import { createPipToolInstaller } from './pip-tool.ts';

// The open-mcp-gateway installer module: a thin wrapper over the shared
// pip-tool family (pip-tool.ts) pinned to the huaweicloud-open-mcp
// package. The wrapper keeps the stable export face (installGatewayTool,
// uninstallGateway, GATEWAY_ESCAPE_HATCH) the composition table
// (installers/table.ts) and tests import; the tier chain, receipts, and
// receipt-gated uninstall live in the family. One module per installable
// dependency remains the composition rule. This module must stay
// zod-free: it compiles into the unbundled dist/setup-cli.js graph, where
// only undici exists at runtime.

const GATEWAY_PACKAGE = 'huaweicloud-open-mcp';

const installer = createPipToolInstaller('open-mcp-gateway', GATEWAY_PACKAGE);

export async function installGatewayTool(): Promise<{ ok: boolean; tier: 'uv' | 'pipx' | 'pip3' | null }> {
  return installer.install();
}

export function uninstallGateway(
  receipt: Parameters<typeof installer.uninstall>[0],
  dir: string,
  ctx: Parameters<typeof installer.uninstall>[2],
) {
  return installer.uninstall(receipt, dir, ctx);
}

export const GATEWAY_ESCAPE_HATCH = installer.escapeHatch;
