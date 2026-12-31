import { DEPENDENCIES, uvBootstrapHint } from '../../lib/dependency-model.ts';
import { resolveDependencyCommand } from '../../lib/dep-resolve.ts';
import { createProxyPackSidecar, makeProxiedCaller, type ManagedSidecar } from '../../lib/jsonrpc-child.ts';

// Process-scope singleton for the gaussdb-data MCP sidecar, over the shared
// managed-sidecar family (lib/jsonrpc-child.ts). Same ownership contract as
// the gaussdb management-plane sibling: the child belongs to THIS PROCESS,
// registry imports stay side-effect free, and the child spawns lazily on the
// first tool call — which is what keeps a DEVKIT_PACKS-trimmed server from
// ever spawning it.
//
// Option-A credential posture: the devkit injects NOTHING. The child
// inherits this process's env wholesale, so an operator who sets
// GAUSSDB_DATA_MCP_CREDENTIALS_FILE (plus GAUSSDB_DATA_MCP_DRIVER=das and any
// READ_ONLY / ENABLE_DDL / AUDIT_FILE posture) in the MCP server env owns
// the configuration; absent those variables the server fails its own calls
// with a config error naming the variable — the devkit adds no binding
// layer of its own.

// Supported install paths, in resolution order: GAUSSDB_DATA_MCP_BIN
// (absolute path to the server entry; tests point it at a fake) → a
// persistent install on disk (~/.local/bin covers pip --user, pipx, and
// uv tool install; the PATH lookup covers venvs) → the uvx fallback, which
// runs mcp_server_gaussdb_data with no persistent install at all.
// Resolution data lives in DEPENDENCIES ('gaussdb-data-mcp'.resolution),
// shared with install-time provisioning, so the binary that was installed
// is the binary that runs.
export function resolveGaussdbDataCommand(env: NodeJS.ProcessEnv = process.env) {
  const resolved = resolveDependencyCommand(DEPENDENCIES['gaussdb-data-mcp'].resolution, env);
  if (!resolved) return null;
  return {
    command: resolved.command,
    argsPrefix: [...resolved.argsPrefix],
    // The uvx fallback needs the extended handshake window (a cold uvx
    // downloads the package before the server answers initialize).
    fallbackTier: resolved.tier === 'fallback',
  };
}

// The devkit's spawn-arg policy for the gaussdb-data child. The server takes
// no devkit-minted flags: its behavior surface is environment variables it
// reads itself (GAUSSDB_DATA_MCP_DRIVER, GAUSSDB_DATA_MCP_READ_ONLY,
// GAUSSDB_DATA_MCP_ENABLE_DDL, GAUSSDB_DATA_MCP_CREDENTIALS_FILE,
// GAUSSDB_DATA_MCP_AUDIT_FILE, ...). The child inherits this process's env
// wholesale — that is how the operator's credential path and posture reach it.
export function resolveGaussdbDataSpawnArgs(_env: NodeJS.ProcessEnv = process.env): { args: string[] } {
  return { args: [] };
}

export const gaussdbDataSidecar: ManagedSidecar = createProxyPackSidecar({
  prefix: 'gaussdb-data-',
  resolveCommand: () => resolveGaussdbDataCommand(),
  notFoundError: `gaussdb-data MCP server not found. Install it with pip (\`pip install mcp-server-gaussdb-data\`) or keep \`uvx\` on PATH to run it without a persistent install (\`uv tool install mcp-server-gaussdb-data\` also works). GAUSSDB_DATA_MCP_BIN can point at the server entry directly. No Python toolchain on this machine? ${uvBootstrapHint()}`,
});

// Test hooks, same convention as the gaussdb sibling. lastPid records the
// most recent spawn attempt's child pid so tests can assert orphan-freedom
// after failure paths.
export function _gaussdbDataSidecarStats(): { spawns: number; alive: boolean; lastPid: number | null } {
  return gaussdbDataSidecar.stats();
}

export async function _resetGaussdbDataSidecar(): Promise<void> {
  await gaussdbDataSidecar.reset();
}

export const callGaussdbDataTool = makeProxiedCaller(gaussdbDataSidecar);

export async function listGaussdbDataTools(): Promise<
  Array<{ name: string; description?: string; inputSchema?: unknown }>
> {
  return gaussdbDataSidecar.listTools();
}

export function openGaussdbDataSidecar(): Promise<import('../../lib/jsonrpc-child.ts').JsonRpcChild> {
  return gaussdbDataSidecar.open();
}

export function restartGaussdbDataSidecar(): Promise<{ pid: number | null; spawns: number }> {
  return gaussdbDataSidecar.restart();
}
