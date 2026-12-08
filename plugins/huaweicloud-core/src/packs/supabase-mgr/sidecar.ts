import { join } from 'node:path';

import { readGlobalCredentialsStrict } from '../../auth/credentials.ts';
import { asCredentialRecord } from '../../lib/credentials.ts';
import {
  createProxyPackSidecar,
  makeProxiedCaller,
  resolveSourceModeCommand,
  type ManagedSidecar,
} from '../../lib/jsonrpc-child.ts';
import { huaweiConfigBase } from '../../lib/state-dir.ts';
import { redactSecrets } from '../../safety-policy.ts';

// Process-scope singleton for the supabase-mgr MCP sidecar, over the shared
// managed-sidecar family (lib/jsonrpc-child.ts). The child belongs to THIS
// PROCESS (the remote transport constructs a server per request), and the
// registry imports are unconditional, so module scope stays side-effect
// free: the child spawns lazily on the first tool call — a DEVKIT_PACKS-
// trimmed server never spawns it.
//
// Source-mode integration (the operator decision for this pack): the PyPI
// package lags the repository, so the child runs from a local checkout
// announced through HUAWEICLOUD_SUPABASE_REPO (resolveSourceModeCommand in
// the shared family). When the upstream package catches up, switch the
// resolution to the uvx fallback and add the DEPENDENCIES/PACK_DEPENDENCIES
// entries + pip-tool installer then — source mode has no installable
// artifact, so no installer/dep entry exists today.
//
// The server does NOT read the devkit S1 file itself: it requires explicit
// HUAWEICLOUD_ACCESS_KEY/SECRET_KEY/REGION env. The childEnv injection below
// resolves the devkit S1 store per spawn (the same propagation the obs pack
// uses) and injects them, plus HCLOUD_BIN passthrough — the security-group
// tools shell out to KooCLI — and the sensitive-requests registry default.

export function resolveSupabaseMgrCommand(env: NodeJS.ProcessEnv = process.env) {
  return resolveSourceModeCommand(
    env,
    join('server', 'mcp_huaweicloud_rds_supabase_mgr'),
    'mcp-huaweicloud-rds-supabase-mgr',
  );
}

// The sensitive-requests registry default: the operator may set
// HUAWEICLOUD_MCP_RDS_SUPABASE_MGR_REQUESTS_FILE explicitly; otherwise the
// devkit config tree's supabase-requests.json (the path the existing
// rds-supabase-mgr-mcp.ps1 wrapper already uses).
export function resolveMgrRequestsFile(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = (env.HUAWEICLOUD_MCP_RDS_SUPABASE_MGR_REQUESTS_FILE ?? '').trim();
  if (explicit) return explicit;
  return join(huaweiConfigBase(env), 'supabase-requests.json');
}

// Child env, evaluated per spawn: S1 credential propagation + requests-file
// default. Throws with actionable guidance when S1 is missing — the child
// would start but every call would fail auth; a devkit-authored error beats
// a cloud-authored one.
export function supabaseMgrChildEnv(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const strict = readGlobalCredentialsStrict();
  if (!strict.ok) {
    throw new Error(`supabase-mgr requires Huawei Cloud credentials: ${strict.error}. ${strict.nextStep}`);
  }
  if (!strict.credentials) {
    throw new Error(
      'supabase-mgr requires Huawei Cloud credentials: the S1 store is empty. Run: npx huaweicloud-devkit auth init',
    );
  }
  const stored = asCredentialRecord(strict.credentials);
  if (!stored?.ak || !stored?.sk) {
    throw new Error(
      'supabase-mgr requires Huawei Cloud credentials: the S1 store has no AK/SK. Run: npx huaweicloud-devkit auth init',
    );
  }
  const out: Record<string, string> = {
    HUAWEICLOUD_ACCESS_KEY: stored.ak,
    HUAWEICLOUD_SECRET_KEY: stored.sk,
  };
  if (stored.region) out.HUAWEICLOUD_REGION = stored.region;
  if (stored.securityToken) out.HUAWEICLOUD_SECURITY_TOKEN = stored.securityToken;
  if (!(env.HUAWEICLOUD_MCP_RDS_SUPABASE_MGR_REQUESTS_FILE ?? '').trim()) {
    out.HUAWEICLOUD_MCP_RDS_SUPABASE_MGR_REQUESTS_FILE = resolveMgrRequestsFile(env);
  }
  return out;
}

const sidecar: ManagedSidecar = createProxyPackSidecar({
  prefix: 'supabase-mgr-',
  resolveCommand: () => resolveSupabaseMgrCommand(),
  notFoundError:
    'supabase-mgr source checkout not configured. Clone https://github.com/huaweicloud/rds-supabase-fullstack and set HUAWEICLOUD_SUPABASE_REPO to the checkout root (the devkit runs the server from source: uv --directory <repo>/server/mcp_huaweicloud_rds_supabase_mgr run mcp-huaweicloud-rds-supabase-mgr).',
  childEnv: () => supabaseMgrChildEnv(),
});

export function openSupabaseMgrSidecar(): Promise<import('../../lib/jsonrpc-child.ts').JsonRpcChild> {
  return sidecar.open();
}

export const callSupabaseMgrTool = makeProxiedCaller(sidecar);

export async function listSupabaseMgrTools(): Promise<
  Array<{ name: string; description?: string; inputSchema?: unknown }>
> {
  return sidecar.listTools();
}

export function _supabaseMgrSidecarStats(): { spawns: number; alive: boolean; lastPid: number | null } {
  return sidecar.stats();
}

export async function _resetSupabaseMgrSidecar(): Promise<void> {
  await sidecar.reset();
}

export function restartSupabaseMgrSidecar(): Promise<{ pid: number | null; spawns: number }> {
  return sidecar.restart();
}

export function redactError(message: string): string {
  return redactSecrets(message);
}
