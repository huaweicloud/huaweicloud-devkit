import { DEPENDENCIES } from '../../lib/dependency-model.ts';
import { resolveDependencyCommand } from '../../lib/dep-resolve.ts';
import { createManagedSidecar, extractProxiedToolArgs, type ManagedSidecar } from '../../lib/jsonrpc-child.ts';

// Process-scope singleton for the gaussdb MCP sidecar, over the shared
// managed-sidecar family (lib/jsonrpc-child.ts). Ownership mirrors the
// open-mcp gateway sidecar: the child belongs to THIS PROCESS, never to an
// McpServer object — the remote transport constructs a server per request,
// so any lifecycle hooked on server construction would kill the child once
// per request. Registry imports are unconditional, so module scope stays
// side-effect free: the child spawns lazily on the first tool call, which
// is also what keeps a DEVKIT_PACKS-trimmed server from ever spawning it.

// Supported install paths, in resolution order: GAUSSDB_MCP_BIN (absolute
// path to the server entry; tests point it at a fake) → a persistent
// install on disk (~/.local/bin covers pip --user, pipx, and uv tool
// install; the PATH lookup covers venvs) → the uvx fallback, which runs
// mcp_huaweicloud_gaussdb with no persistent install at all. Resolution
// data lives in DEPENDENCIES ('gaussdb-mcp'.resolution), shared with
// install-time provisioning, so the binary that was installed is the
// binary that runs.
export interface GaussdbCommand {
  command: string;
  argsPrefix: string[];
}

export function resolveGaussdbCommand(env: NodeJS.ProcessEnv = process.env): GaussdbCommand | null {
  const resolved = resolveDependencyCommand(DEPENDENCIES['gaussdb-mcp'].resolution, env);
  if (!resolved) return null;
  return { command: resolved.command, argsPrefix: [...resolved.argsPrefix] };
}

// The devkit's spawn-arg policy for the gaussdb child. The server takes no
// devkit-minted flags: its behavior surface is environment variables it
// reads itself (HUAWEICLOUD_MCP_READ_ONLY, HUAWEICLOUD_MCP_GUARDRAILS_CONFIG,
// HUAWEICLOUD_MCP_AUDIT_FILE, ...). An operator who sets any of them in the
// MCP server env owns the posture; the devkit adds nothing. The child
// inherits this process's env wholesale — that is how the devkit S1 file
// path and any operator overrides reach it.
export function resolveGaussdbSpawnArgs(_env: NodeJS.ProcessEnv = process.env): { args: string[] } {
  return { args: [] };
}

const sidecar: ManagedSidecar = createManagedSidecar({
  prefix: 'gaussdb-mcp-',
  clientName: 'huaweicloud-devkit',
  resolveCommand: () => resolveGaussdbCommand(),
  notFoundError:
    'gaussdb MCP server not found. Install it with pip (`pip install mcp-huaweicloud-gaussdb`) or keep `uvx` on PATH to run it without a persistent install (`uv tool install mcp-huaweicloud-gaussdb` also works). GAUSSDB_MCP_BIN can point at the server entry directly.',
  spawnArgs: () => resolveGaussdbSpawnArgs().args,
});

export function openGaussdbSidecar(): Promise<import('../../lib/jsonrpc-child.ts').JsonRpcChild> {
  return sidecar.open();
}

// One proxied tools/call, normalized to the devkit result shape. The
// gaussdb server is the authoritative validator of its own tool inputs
// (and the owner of its confirm/READ_ONLY security model); the zod schemas
// in tools.ts are a thin boundary guard, so unexpected extras pass through
// and errors surface as {ok:false} rather than throws. Success payloads
// cross this boundary redacted; error paths redact too.
export async function callGaussdbTool(
  name: string,
  args: Record<string, unknown>,
  timeoutMs?: number,
): Promise<{ ok: boolean; tool: string; [key: string]: unknown }> {
  return sidecar.callTool(name, args, { timeoutMs });
}

// The child's tools/list, normalized for the gaussdb_list_tools face.
export async function listGaussdbTools(): Promise<
  Array<{ name: string; description?: string; inputSchema?: unknown }>
> {
  return sidecar.listTools();
}

// Test hooks, same convention as the open-mcp sidecar. lastPid records the
// most recent spawn attempt's child pid so tests can assert
// orphan-freedom after failure paths.
export function _gaussdbSidecarStats(): { spawns: number; alive: boolean; lastPid: number | null } {
  return sidecar.stats();
}

export async function _resetGaussdbSidecar(): Promise<void> {
  await sidecar.reset();
}

// First-class in-session restart: recycle the gaussdb child, e.g. after
// the host upgraded the server while the agent was live. The old child is
// stopped and its real exit awaited before the replacement spawns.
export function restartGaussdbSidecar(): Promise<{ pid: number | null; spawns: number }> {
  return sidecar.restart();
}

export { extractProxiedToolArgs };
