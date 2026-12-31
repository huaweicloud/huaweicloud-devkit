import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { DEPENDENCIES, uvBootstrapHint } from '../../lib/dependency-model.ts';
import { platformHome, resolveDependencyCommand } from '../../lib/dep-resolve.ts';
import {
  createManagedSidecar,
  makeProxyListHandler,
  makeProxyRestartHandler,
  type ManagedSidecar,
} from '../../lib/jsonrpc-child.ts';
import { supabaseDataBindingsFile } from '../../lib/supabase-config-diagnostics.ts';
import { redactSecrets } from '../../safety-policy.ts';

// Process-scope singleton for the supabase-data MCP sidecar, over the shared
// managed-sidecar family. The child resolves the published PyPI package
// (mcp-huaweicloud-rds-supabase, uvx fallback) — the packages now carry the
// full tool surface, so source-mode (HUAWEICLOUD_SUPABASE_REPO checkout) is
// retired.
//
// Binding model: the data plane talks to ONE running RDS Supabase app via
// gateway URL + anon/service-role keys. The binding lives in a local
// profiles file (supabase-bindings.json under the devkit config tree, 0600
// semantics): named profiles carry the URL and key FILE references — key
// values never enter the conversation. The call face takes an optional
// `profile` argument; switching profiles recycles the child with the new
// env (the profile switch IS the isolation boundary — no binding configured
// means no data plane is reachable, the tools only return setup guidance).

export function resolveSupabaseDataCommand(env: NodeJS.ProcessEnv = process.env) {
  const resolved = resolveDependencyCommand(DEPENDENCIES['supabase-data-mcp'].resolution, env);
  if (!resolved) return null;
  return {
    command: resolved.command,
    argsPrefix: [...resolved.argsPrefix],
    // The uvx fallback needs the extended handshake window (a cold uvx
    // downloads the package before the server answers initialize).
    fallbackTier: resolved.tier === 'fallback',
  };
}

// The binding-file path derivation is shared with the read-only diagnosis
// (lib/supabase-config-diagnostics.ts): one source for the injected value and
// the reported value.
export function bindingsFilePath(env: NodeJS.ProcessEnv = process.env): string {
  return supabaseDataBindingsFile(env).path;
}

interface BindingProfile {
  url: string;
  anon_key?: string;
  service_role_key?: string;
  anon_key_file?: string;
  service_role_key_file?: string;
}

interface BindingsFile {
  default?: string;
  profiles: Record<string, BindingProfile>;
}

function readKeyRef(
  env: NodeJS.ProcessEnv,
  value: string | undefined,
  fileRef: string | undefined,
  label: string,
  profileName: string,
): string {
  const inline = (value ?? '').trim();
  if (inline) return inline;
  const ref = (fileRef ?? '').trim();
  if (!ref) {
    throw new Error(
      `supabase-data binding "${profileName}" is missing ${label}: add "${label.replace(/_/g, '_')}" (inline, discouraged) or "${label}_file" (a 0600 file holding the key) to the profile in ${bindingsFilePath(env)}.`,
    );
  }
  const expanded = ref.startsWith('~') ? join(platformHome(env), ref.slice(1)) : ref;
  if (!existsSync(expanded)) {
    throw new Error(`supabase-data binding "${profileName}": ${label} file not found: ${expanded}`);
  }
  return readFileSync(expanded, 'utf8').replace(/\r?\n$/, '');
}

// Resolve the binding for the CURRENT profile into child env. Throws with
// actionable guidance when the bindings file, profile, or key files are
// missing — a devkit-authored error beats a cloud-authored one.
export function supabaseDataChildEnv(
  profile: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const path = bindingsFilePath(env);
  if (!existsSync(path)) {
    throw new Error(
      `supabase-data has no binding configured. Create ${path} (0600) with named profiles — {"default":"<name>","profiles":{"<name>":{"url":"http(s)://<eip>:8443","anon_key_file":"<file>","service_role_key_file":"<file>"}}} — key values live in referenced files, never in the conversation.`,
    );
  }
  let parsed: BindingsFile;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8')) as BindingsFile;
  } catch (error) {
    throw new Error(
      `supabase-data bindings file ${path} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  const profiles = parsed.profiles ?? {};
  const names = Object.keys(profiles);
  const requested = (profile ?? '').trim() || parsed.default || names[0];
  if (!requested) {
    throw new Error(
      `supabase-data bindings file ${path} carries no profiles. Add one profile per running Supabase app.`,
    );
  }
  const binding = profiles[requested];
  if (!binding) {
    throw new Error(
      `supabase-data binding "${requested}" not found in ${path}. Available profiles: ${names.join(', ') || '(none)'}.`,
    );
  }
  if (!(binding.url ?? '').trim()) {
    throw new Error(
      `supabase-data binding "${requested}" is missing url: the Kong gateway address http(s)://<eip>:8443.`,
    );
  }
  const out: Record<string, string> = {
    HUAWEICLOUD_MCP_RDS_SUPABASE_URL: binding.url.trim(),
    HUAWEICLOUD_MCP_RDS_SUPABASE_ANON_KEY: readKeyRef(
      env,
      binding.anon_key,
      binding.anon_key_file,
      'anon_key',
      requested,
    ),
    HUAWEICLOUD_MCP_RDS_SUPABASE_SERVICE_ROLE_KEY: readKeyRef(
      env,
      binding.service_role_key,
      binding.service_role_key_file,
      'service_role_key',
      requested,
    ),
  };
  return out;
}

// The mutable current profile: the call face sets it before a restart so the
// next spawn injects the requested binding. Undefined → the bindings file's
// default.
let currentProfile: string | undefined;

const sidecar: ManagedSidecar = createManagedSidecar({
  prefix: 'supabase-data-',
  clientName: 'huaweicloud-devkit',
  resolveCommand: () => resolveSupabaseDataCommand(),
  notFoundError: `supabase-data server not found. Install it with pip (\`pip install mcp-huaweicloud-rds-supabase\`) or keep \`uvx\` on PATH to run it without a persistent install (\`uv tool install mcp-huaweicloud-rds-supabase\` also works). SUPABASE_DATA_MCP_BIN can point at the server entry directly. No Python toolchain on this machine? ${uvBootstrapHint()}`,
  spawnArgs: () => [],
  childEnv: () => supabaseDataChildEnv(currentProfile),
});

export function openSupabaseDataSidecar(): Promise<import('../../lib/jsonrpc-child.ts').JsonRpcChild> {
  return sidecar.open();
}

// One proxied tools/call. The optional `profile` argument selects the
// binding: when it differs from the live child's profile, the child is
// recycled with the new binding first (restart awaits the old child's exit,
// so two apps never interleave). A profile switch that fails binding
// resolution leaves the live child untouched — the error returns without
// interrupting the current session.
export async function callSupabaseDataTool(
  name: string,
  args: Record<string, unknown>,
  profile?: string,
  timeoutMs?: number,
): Promise<{ ok: boolean; tool: string; [key: string]: unknown }> {
  const requestedProfile = profile;
  if (requestedProfile !== undefined && requestedProfile !== currentProfile) {
    // Validate the NEW binding BEFORE tearing down the live child.
    supabaseDataChildEnv(requestedProfile);
    currentProfile = requestedProfile;
    await sidecar.restart();
  }
  return sidecar.callTool(name, args, { timeoutMs });
}

export async function listSupabaseDataTools(): Promise<
  Array<{ name: string; description?: string; inputSchema?: unknown }>
> {
  return sidecar.listTools();
}

export function _supabaseDataSidecarStats(): { spawns: number; alive: boolean; lastPid: number | null } {
  return sidecar.stats();
}

export async function _resetSupabaseDataSidecar(): Promise<void> {
  await sidecar.reset();
}

export function restartSupabaseDataSidecar(): Promise<{ pid: number | null; spawns: number }> {
  return sidecar.restart();
}

export { makeProxyListHandler, makeProxyRestartHandler };

export function redactError(message: string): string {
  return redactSecrets(message);
}
