import { existsSync, lstatSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { redactSecrets } from '../safety-policy.ts';
import { huaweiConfigBase } from './state-dir.ts';

// #1256 D2: the read-only configuration diagnosis the Supabase packs expose
// through their existing list-tools faces. Issue #4 in the report: the agent
// tried `printenv HUAWEICLOUD_MCP_RDS_SUPABASE_MGR_REQUESTS_FILE`, could not
// see the sidecar-injected default, concluded "not configured", and blocked
// the flow. The diagnosis answers the same question without shell probing:
// the effective path, whether it exists, whether it parses, and what to do
// when it does not.
//
// Secrets never enter the diagnosis: the requests registry and the bindings
// file may hold credentials, so only structural facts (existence, size,
// permissions, JSON parseability, alias/profile NAMES) are returned.

export const SUPABASE_MGR_REQUESTS_FILE_ENV = 'HUAWEICLOUD_MCP_RDS_SUPABASE_MGR_REQUESTS_FILE';
export const SUPABASE_DATA_BINDINGS_FILE_ENV = 'HUAWEICLOUD_MCP_RDS_SUPABASE_BINDINGS_FILE';

const REQUESTS_MAX_BYTES = 64 * 1024;

export interface ConfigFileDiagnosis {
  path: string;
  source: 'env' | 'default';
  exists: boolean;
  valid: boolean;
  issues: string[];
  sizeBytes?: number;
  mode?: string;
  names?: string[];
}

// The effective requests-registry path: the operator override, else the
// config-tree default the sidecar injects into the child.
export function supabaseMgrRequestsFile(env: NodeJS.ProcessEnv = process.env): {
  path: string;
  source: 'env' | 'default';
} {
  const explicit = (env[SUPABASE_MGR_REQUESTS_FILE_ENV] ?? '').trim();
  if (explicit) return { path: explicit, source: 'env' };
  return { path: join(huaweiConfigBase(env), 'supabase-requests.json'), source: 'default' };
}

// The effective data-plane bindings path (the supabase-data pack's sibling
// of the requests registry).
export function supabaseDataBindingsFile(env: NodeJS.ProcessEnv = process.env): {
  path: string;
  source: 'env' | 'default';
} {
  const explicit = (env[SUPABASE_DATA_BINDINGS_FILE_ENV] ?? '').trim();
  if (explicit) return { path: explicit, source: 'env' };
  return { path: join(huaweiConfigBase(env), 'supabase-bindings.json'), source: 'default' };
}

function diagnoseJsonFile(
  resolved: { path: string; source: 'env' | 'default' },
  options: { maxBytes?: number; requirePrivateMode: boolean },
): ConfigFileDiagnosis {
  const result: ConfigFileDiagnosis = {
    path: resolved.path,
    source: resolved.source,
    exists: false,
    valid: false,
    issues: [],
  };
  if (!existsSync(resolved.path)) {
    result.issues.push('file does not exist');
    return result;
  }
  try {
    const linkStat = lstatSync(resolved.path);
    if (linkStat.isSymbolicLink()) result.issues.push('path is a symbolic link (refused: point it at a real file)');
    const stat = statSync(resolved.path);
    result.exists = stat.isFile();
    if (!stat.isFile()) {
      result.issues.push('path is not a regular file');
      return result;
    }
    result.sizeBytes = stat.size;
    result.mode = (stat.mode & 0o777).toString(8).padStart(3, '0');
    if (options.maxBytes !== undefined && stat.size > options.maxBytes) {
      result.issues.push(`file exceeds the ${options.maxBytes} byte limit`);
    }
    if (options.requirePrivateMode && process.platform !== 'win32' && (stat.mode & 0o077) !== 0) {
      result.issues.push(`file permissions are 0${result.mode}; expected 0600 (owner-only)`);
    }
    const parsed = JSON.parse(readFileSync(resolved.path, 'utf8')) as unknown;
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      result.issues.push('JSON root is not an object');
    } else {
      result.names = Object.keys(parsed);
    }
  } catch (error) {
    result.issues.push(`not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  result.valid = result.exists && result.issues.length === 0;
  return result;
}

// The list faces of both packs expose the diagnosis on every call, including
// when the underlying tools/list fails. This keeps the failure path and the
// success shape identical across packs instead of duplicating the try/catch.
export async function listToolsWithConfigDiagnosis<T, C extends object>(
  config: C,
  list: () => Promise<T[]>,
): Promise<Record<string, unknown>> {
  try {
    const tools = await list();
    return { ok: true, count: tools.length, tools, config };
  } catch (error) {
    return {
      ok: false,
      error: redactSecrets(error instanceof Error ? error.message : String(error)),
      config,
    };
  }
}

export interface SupabaseMgrConfigDiagnosis {
  pack: 'supabase-mgr';
  ready: boolean;
  requestsRegistry: ConfigFileDiagnosis;
  plans: {
    owner: 'supabase-mgr MCP server';
    path: null;
    note: string;
  };
  hint: string;
}

// The mgr diagnosis: the requests registry is devkit-side state and fully
// inspectable. The plan ledger is NOT a devkit file — the child server owns
// it in memory, so there is no path to report; the note says where to look
// instead of inventing one.
export function diagnoseSupabaseMgrConfig(env: NodeJS.ProcessEnv = process.env): SupabaseMgrConfigDiagnosis {
  const requestsRegistry = diagnoseJsonFile(supabaseMgrRequestsFile(env), {
    maxBytes: REQUESTS_MAX_BYTES,
    requirePrivateMode: true,
  });
  const hint = requestsRegistry.valid
    ? 'Requests registry is ready. Pass request_ref aliases from it; never paste secret values into tool arguments.'
    : `Requests registry is not ready: ${requestsRegistry.issues.join('; ')}. Create ${requestsRegistry.path} (0600) as {"alias":{"field":"value"}}, or point ${SUPABASE_MGR_REQUESTS_FILE_ENV} at your file. These paths are injected by the devkit sidecar — do NOT probe them with printenv or shell.`;
  return {
    pack: 'supabase-mgr',
    ready: requestsRegistry.valid,
    requestsRegistry,
    plans: {
      owner: 'supabase-mgr MCP server',
      path: null,
      note: 'Preview plans live inside the supabase-mgr child process (10-minute, single-use); devkit holds no ledger file. Inspect them through the server (list_plans/show_plan when the server exposes them) or re-run the preview — do not look for a local file.',
    },
    hint,
  };
}

export interface SupabaseDataConfigDiagnosis {
  pack: 'supabase-data';
  ready: boolean;
  bindings: ConfigFileDiagnosis;
  hint: string;
}

// The data-plane diagnosis: bindings profiles (URL + key FILE references).
// Only profile names are reported — key values stay in their referenced
// files and never cross this boundary.
export function diagnoseSupabaseDataConfig(env: NodeJS.ProcessEnv = process.env): SupabaseDataConfigDiagnosis {
  const bindings = diagnoseJsonFile(supabaseDataBindingsFile(env), {
    maxBytes: REQUESTS_MAX_BYTES,
    requirePrivateMode: true,
  });
  const hint = bindings.valid
    ? 'Bindings file is ready. Omit `profile` for the default entry; use a named profile to switch apps.'
    : `Bindings file is not ready: ${bindings.issues.join('; ')}. Create ${bindings.path} (0600) as {"default":"<name>","profiles":{"<name>":{"url":"http(s)://<eip>:8443","anon_key_file":"<file>","service_role_key_file":"<file>"}}}. These paths are injected by the devkit sidecar — do NOT probe them with printenv or shell.`;
  return {
    pack: 'supabase-data',
    ready: bindings.valid,
    bindings,
    hint,
  };
}
