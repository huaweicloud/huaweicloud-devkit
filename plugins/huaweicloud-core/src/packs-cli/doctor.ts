// The doctor pack-status section, extracted from cmdDoctor: the per-target
// DEVKIT_PACKS lines, the codex attribution, the secrets discoverability
// note, and the pack-dependency availability block — all rendered from the
// SAME packUnionReport() derivation (packs-cli/report.ts) provisioning,
// `dep status`, and `dep uninstall` use.

import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { sep } from 'node:path';

import type { DoctorReporter } from '../doctor-report.ts';
import {
  DEPENDENCY_IDS,
  DEPENDENCIES,
  PACK_USES,
  requiredDependencies,
  uvBootstrapHint,
} from '../lib/dependency-model.ts';
import type { PackId } from '../lib/pack-types.ts';
import { anyPipToolchain, resolveDependencyCommand } from '../lib/dep-resolve.ts';
import {
  diagnoseSupabaseDataConfig,
  diagnoseSupabaseMgrConfig,
  type ConfigFileDiagnosis,
} from '../lib/supabase-config-diagnostics.ts';
import { renderCodexPacksLine, renderSecretsPackNote, type PackUnionReport } from './report.ts';

// Doctor's pack face. DEVKIT_PACKS is read from each installed target's MCP
// config file, not the process env: the value reaches the server process
// only after the agent harness injects the config env. Unknown ids warn
// because the server boot fail-fasts on them (src/packs/enable.ts).
// The per-target lines render from the report's per-target parse results,
// so no config file is read twice in one doctor run and each unknown id
// warns exactly once, counted through the reporter. hcloud is deliberately
// absent here — the dedicated hcloud block in the doctor shell owns it as
// the explicit plugin-level rule (deriving it was rejected: a core⇒hcloud
// edge would auto-provision CLI-less trims, and the union is empty on
// zero-target machines, exactly where the check matters most). devbridge is
// sandbox-resident and never probed host-side; the gateway renders through
// the shared resolution chain. PACK_USES soft edges warn once per pair when
// a used pack sits disabled in the union.
export function renderPacksDoctorSection(ctx: DoctorReporter, packReport: PackUnionReport): void {
  for (const target of packReport.targets) {
    if (target.raw === null || target.raw.trim() === '') {
      ctx.info(`Packs (${target.label}): default surface — DEVKIT_PACKS not set`);
      continue;
    }
    if (target.unknown.length > 0) {
      ctx.warn(`Packs (${target.label}): unknown id(s) in DEVKIT_PACKS="${target.raw}": ${target.unknown.join(', ')}`);
      ctx.raw(
        `        The MCP server will refuse to start until the value is fixed. Clear it: npx huaweicloud-devkit packs all --target <agent>`,
      );
      continue;
    }
    ctx.info(`Packs (${target.label}): ${[...target.enabled].join(', ')}`);
  }
  // Attribution for the codex contribution to the union above: a widened
  // union with no explaining line reads as a phantom.
  if (packReport.codex) {
    renderCodexPacksLine(true, packReport.codex.reason === 'plugin-installed');
  }
  // Discoverability for the secrets pack on pinned-seed installs; a real
  // mismatch (vault in use, pack trimmed) warns here and counts like the
  // other inline warns above.
  ctx.countWarn(renderSecretsPackNote(packReport));
  const { union: enabledPacksUnion, carriers } = packReport;
  if (carriers.length > 0) {
    const requiredDeps = requiredDependencies(enabledPacksUnion);
    if (requiredDeps.size === 0) {
      ctx.info('Pack dependencies: none required');
    } else {
      for (const id of DEPENDENCY_IDS.filter((entry) => requiredDeps.has(entry))) {
        if (id === 'hcloud') continue; // the dedicated hcloud block in the shell owns this check
        if (DEPENDENCIES[id].kind === 'sandbox-resident') {
          ctx.info(`${id}: sandbox-resident, not probed host-side`);
          continue;
        }
        const resolved = resolveDependencyCommand(DEPENDENCIES[id].resolution);
        if (resolved && resolved.tier !== 'fallback') {
          ctx.pass(`${id} available (${resolved.tier}: ${resolved.command})`);
        } else if (resolved) {
          ctx.warn(
            `${id} resolves only via ${resolved.command} (no persistent install) — npx huaweicloud-devkit dep install ${id}`,
          );
        } else {
          // A machine with no uv/pipx/pip3 at all cannot run either path the
          // plain hint names, so the hint upgrades to the zero-Python
          // bootstrap sentence (uv installs without Python and brings its
          // own interpreter). Probed once per not-found id via the shared
          // dep-resolve probe — the same fact pip-tool's WARN reports.
          const toolchain = anyPipToolchain();
          ctx.warn(
            `${id} not found — npx huaweicloud-devkit dep install ${id}${toolchain ? '' : `. ${uvBootstrapHint()}`}`,
          );
        }
      }
    }
    renderSupabaseConfigLines(ctx, enabledPacksUnion);
    renderGaussdbDataConfigLine(ctx, enabledPacksUnion);
    for (const [user, used] of Object.entries(PACK_USES)) {
      if (!enabledPacksUnion.has(user as PackId)) continue;
      for (const dep of used) {
        if (enabledPacksUnion.has(dep)) continue;
        ctx.warn(
          `Pack ${user} uses ${dep} (soft dependency) but it is disabled — its tools fall back to manual paths (npx huaweicloud-devkit install --packs <ids> to enable)`,
        );
      }
    }
  }
}

// #1256 D2: the read-only Supabase configuration face. The agent-facing
// diagnosis rides the packs' list-tools responses; doctor renders the same
// facts for the operator so the sidecar-injected paths are discoverable
// without printenv. Missing files are INFO (a first-use machine is not
// broken); an existing-but-unusable file is WARN.
function friendlyConfigPath(path: string): string {
  const home = homedir();
  if (!home) return path;
  // Doctor output is pinned byte-for-byte by the goldens; render with forward
  // slashes and a `~` home prefix so the line is identical on Windows too.
  const posix = (value: string) => value.split(sep).join('/');
  const homePosix = posix(home).replace(/\/+$/, '');
  const pathPosix = posix(path);
  return pathPosix === homePosix || pathPosix.startsWith(`${homePosix}/`)
    ? `~${pathPosix.slice(homePosix.length)}`
    : path;
}

function configStateLine(state: ConfigFileDiagnosis): string {
  const where = friendlyConfigPath(state.path);
  const source = state.source === 'env' ? 'env override' : 'sidecar default';
  if (!state.exists) return `${where} (missing; ${source})`;
  const detail = state.valid
    ? `ready; ${state.names?.length ?? 0} entr${(state.names?.length ?? 0) === 1 ? 'y' : 'ies'}`
    : `unusable — ${state.issues.join('; ')}`;
  return `${where} (${detail}; ${source})`;
}

function renderSupabaseConfigLines(ctx: DoctorReporter, enabled: ReadonlySet<PackId>): void {
  if (enabled.has('supabase-mgr')) {
    const mgr = diagnoseSupabaseMgrConfig();
    const state = configStateLine(mgr.requestsRegistry);
    if (mgr.requestsRegistry.exists && !mgr.requestsRegistry.valid) {
      ctx.warn(`supabase-mgr requests registry: ${state}. ${mgr.hint}`);
    } else {
      ctx.info(
        `supabase-mgr requests registry: ${state}. Paths are injected by the sidecar — do not probe them with printenv.`,
      );
    }
  }
  if (enabled.has('supabase-data')) {
    const data = diagnoseSupabaseDataConfig();
    const state = configStateLine(data.bindings);
    if (data.bindings.exists && !data.bindings.valid) {
      ctx.warn(`supabase-data bindings: ${state}. ${data.hint}`);
    } else {
      ctx.info(
        `supabase-data bindings: ${state}. Paths are injected by the sidecar — do not probe them with printenv.`,
      );
    }
  }
}

// The gaussdb-data face's operator-credentials hint, following the Supabase
// precedent: the pack injects nothing (the child inherits the server env),
// so the only configuration surface is the operator's own environment.
// Doctor reads the doctor process's env — the same semantics the MCP server
// process sees when the operator exports the vars shell-wide; an
// MCP-config-only environment block is invisible here and renders as the
// not-set INFO, which is why a missing file is INFO (first-use machine, not
// broken) and only a set-but-missing file warns.
function renderGaussdbDataConfigLine(ctx: DoctorReporter, enabled: ReadonlySet<PackId>): void {
  if (!enabled.has('gaussdb-data')) return;
  const file = process.env.GAUSSDB_DATA_MCP_CREDENTIALS_FILE;
  if (!file) {
    ctx.info(
      'gaussdb-data credentials: GAUSSDB_DATA_MCP_CREDENTIALS_FILE is not set in this shell — set it (plus GAUSSDB_DATA_MCP_DRIVER=das) in the operator env or the MCP config environment block before first use.',
    );
    return;
  }
  const state = `${friendlyConfigPath(file)} (env override)`;
  if (existsSync(file)) {
    ctx.info(`gaussdb-data credentials: ${state}`);
  } else {
    ctx.warn(`gaussdb-data credentials: ${state} does not exist`);
  }
}
