import { PACK_IDS, type PackId } from './pack-types.ts';

// First-class dependency vocabulary for the pack system, shared by both
// processes: dist/setup-cli.js (plain tsc output, no zod) and the bundled
// dist/mcp-server.js. Like pack-types.ts, this module's runtime import graph
// stays at zero beyond pack-types itself — the installer must never pull the
// zod-dependent registry chain.
//
// The model separates WHAT exists (DEPENDENCIES, one catalog entry per
// binary) from WHO needs it (PACK_DEPENDENCIES edges). Shared substrate like
// hcloud is declared once and referenced by every consuming pack; core
// deliberately declares no dependency: a core edge would auto-provision
// hcloud for CLI-less trimmed configurations and would make receipt-gated
// uninstall unreachable, because core sits in every enablement closure.
//
// Consumers:
//   - src/packs/enable.ts        (parseDevkitPacks — boot enablement)
//   - src/setup-cli.ts           (parseDevkitPacks — doctor pack status loop;
//                                 requiredDependencies/PACK_USES — doctor binary
//                                 section; effectivePackUnion — dep status/uninstall)
//   - src/dep/provision.ts      (PACK_DEPENDENCIES — receipt-gated uninstall)
//   - src/dep/receipts.ts       (DEPENDENCIES/DependencyId — receipt ids)

export const DEPENDENCY_IDS = [
  'hcloud',
  'open-mcp-gateway',
  'gaussdb-mcp',
  'gaussdb-data-mcp',
  'supabase-mgr-mcp',
  'supabase-data-mcp',
  'devbridge',
] as const;
export type DependencyId = (typeof DEPENDENCY_IDS)[number];

// How a host process locates a binary. The resolution-chain implementation
// walks these tiers in order: envBin (honored when the file exists) →
// platform candidates → PATH → fallback (run with no persistent install).
// Install-time provisioning and spawn-time resolution will read the same
// data, so the binary that was installed is the binary that runs.
export interface DependencyResolution {
  /** Env var holding an absolute-path override (HCLOUD_BIN / OPENMCP_BIN). */
  envBin: string;
  /** Candidate paths before PATH, '~'-prefixed, platform-keyed. */
  candidates: { win32: readonly string[]; unix: readonly string[] };
  /** Last resort: run <command> <argsPrefix…> with no persistent install. */
  fallback?: { command: string; argsPrefix: readonly string[] };
}

// Process-model discriminated union: the legal lifecycle verbs derive from
// the kind. A per-call CLI has no supervision; a sandbox-resident binary has
// no host-management fields at all — "the host manages nothing" is encoded by
// the absence of the fields, not by a runtime check.
export type DependencySpec = CliDependency | ManagedChildDependency | SandboxResidentDependency;

interface DependencyCommon {
  /** Row label for doctor / dependency listing output. */
  title: string;
  /** One-line role note, disclosed by listing output and pack meta tools. */
  note: string;
}

/** Per-call invoked binary: every command spawns it and it exits. No start/stop lifecycle. */
interface CliDependency extends DependencyCommon {
  kind: 'cli';
  resolution: DependencyResolution;
  installPolicy: 'auto' | 'prompt';
  installHint: string;
}

/** Long-lived child of the MCP server process, supervised by it alone. */
interface ManagedChildDependency extends DependencyCommon {
  kind: 'managed-child';
  resolution: DependencyResolution;
  installPolicy: 'auto' | 'prompt';
  installHint: string;
  /** Supervision contract, implemented by the owning module (sidecar.ts). */
  supervision: {
    owner: 'mcp-server';
    spawn: 'lazy-on-first-call';
    lifetime: 'parent-stdin-pipe';
    escalation: 'sigterm-sigkill-3s';
    respawn: 'on-next-call';
  };
}

/** Lives inside the cloud sandbox; the host never installs, removes, or probes it. */
interface SandboxResidentDependency extends DependencyCommon {
  kind: 'sandbox-resident';
}

export const DEPENDENCIES = {
  hcloud: {
    kind: 'cli',
    title: 'KooCLI (hcloud)',
    note: 'Shared substrate for CLI execution, auth, and OBS config; owned by no single pack.',
    resolution: {
      envBin: 'HCLOUD_BIN',
      candidates: {
        win32: ['~/hcloud/hcloud.exe'],
        unix: ['~/.local/bin/hcloud', '/usr/local/bin/hcloud', '~/hcloud/hcloud'],
      },
    },
    installPolicy: 'auto',
    installHint: 'Run: npx huaweicloud-devkit dep install hcloud',
  },
  'open-mcp-gateway': {
    kind: 'managed-child',
    title: 'Open MCP Gateway',
    note: 'OpenAPI catalog discovery proxied through a local gateway child of the MCP server (pip package huaweicloud-open-mcp).',
    resolution: {
      envBin: 'OPENMCP_BIN',
      candidates: {
        win32: ['~/.local/bin/huaweicloud-open-mcp.exe'],
        unix: ['~/.local/bin/huaweicloud-open-mcp'],
      },
      fallback: { command: 'uvx', argsPrefix: ['huaweicloud-open-mcp'] },
    },
    installPolicy: 'prompt',
    installHint:
      'Run: npx huaweicloud-devkit dep install open-mcp-gateway (uv/pipx/pip all work; uvx needs no install)',
    supervision: {
      owner: 'mcp-server',
      spawn: 'lazy-on-first-call',
      lifetime: 'parent-stdin-pipe',
      escalation: 'sigterm-sigkill-3s',
      respawn: 'on-next-call',
    },
  },
  'supabase-mgr-mcp': {
    kind: 'managed-child',
    title: 'Supabase MCP Server (Mgr)',
    note: 'RDS Supabase application lifecycle management proxied through a local child of the MCP server (pip package mcp-huaweicloud-rds-supabase-mgr).',
    resolution: {
      envBin: 'SUPABASE_MGR_MCP_BIN',
      candidates: {
        win32: ['~/.local/bin/mcp-huaweicloud-rds-supabase-mgr.exe'],
        unix: ['~/.local/bin/mcp-huaweicloud-rds-supabase-mgr'],
      },
      fallback: { command: 'uvx', argsPrefix: ['mcp-huaweicloud-rds-supabase-mgr@latest'] },
    },
    installPolicy: 'prompt',
    installHint:
      'Run: npx huaweicloud-devkit dep install supabase-mgr-mcp (uv/pipx/pip all work; uvx needs no install)',
    supervision: {
      owner: 'mcp-server',
      spawn: 'lazy-on-first-call',
      lifetime: 'parent-stdin-pipe',
      escalation: 'sigterm-sigkill-3s',
      respawn: 'on-next-call',
    },
  },
  'supabase-data-mcp': {
    kind: 'managed-child',
    title: 'Supabase MCP Server (Data)',
    note: 'RDS Supabase data-plane operations proxied through a local child of the MCP server (pip package mcp-huaweicloud-rds-supabase).',
    resolution: {
      envBin: 'SUPABASE_DATA_MCP_BIN',
      candidates: {
        win32: ['~/.local/bin/mcp-huaweicloud-rds-supabase.exe'],
        unix: ['~/.local/bin/mcp-huaweicloud-rds-supabase'],
      },
      fallback: { command: 'uvx', argsPrefix: ['mcp-huaweicloud-rds-supabase@latest'] },
    },
    installPolicy: 'prompt',
    installHint:
      'Run: npx huaweicloud-devkit dep install supabase-data-mcp (uv/pipx/pip all work; uvx needs no install)',
    supervision: {
      owner: 'mcp-server',
      spawn: 'lazy-on-first-call',
      lifetime: 'parent-stdin-pipe',
      escalation: 'sigterm-sigkill-3s',
      respawn: 'on-next-call',
    },
  },
  devbridge: {
    kind: 'sandbox-resident',
    title: 'DevBridge',
    note: 'CDN-distributed binary that ships inside the cloud sandbox; the host never manages it.',
  },
  'gaussdb-mcp': {
    kind: 'managed-child',
    title: 'GaussDB MCP Server',
    note: 'GaussDB management proxied through a local child of the MCP server (pip package mcp-huaweicloud-gaussdb).',
    resolution: {
      envBin: 'GAUSSDB_MCP_BIN',
      candidates: {
        win32: ['~/.local/bin/mcp_huaweicloud_gaussdb.exe'],
        unix: ['~/.local/bin/mcp_huaweicloud_gaussdb'],
      },
      fallback: { command: 'uvx', argsPrefix: ['mcp_huaweicloud_gaussdb'] },
    },
    installPolicy: 'prompt',
    installHint: 'Run: npx huaweicloud-devkit dep install gaussdb-mcp (uv/pipx/pip all work; uvx needs no install)',
    supervision: {
      owner: 'mcp-server',
      spawn: 'lazy-on-first-call',
      lifetime: 'parent-stdin-pipe',
      escalation: 'sigterm-sigkill-3s',
      respawn: 'on-next-call',
    },
  },
  'gaussdb-data-mcp': {
    kind: 'managed-child',
    title: 'GaussDB MCP Server (Data)',
    note: 'GaussDB data-plane SQL over the DAS transport track, proxied through a local child of the MCP server (pip package mcp-server-gaussdb-data). Credentials are operator-owned via GAUSSDB_DATA_MCP_CREDENTIALS_FILE; the devkit injects nothing.',
    resolution: {
      envBin: 'GAUSSDB_DATA_MCP_BIN',
      candidates: {
        win32: ['~/.local/bin/mcp_server_gaussdb_data.exe'],
        unix: ['~/.local/bin/mcp_server_gaussdb_data'],
      },
      fallback: { command: 'uvx', argsPrefix: ['mcp_server_gaussdb_data'] },
    },
    installPolicy: 'prompt',
    installHint:
      'Run: npx huaweicloud-devkit dep install gaussdb-data-mcp (uv/pipx/pip all work; uvx needs no install)',
    supervision: {
      owner: 'mcp-server',
      spawn: 'lazy-on-first-call',
      lifetime: 'parent-stdin-pipe',
      escalation: 'sigterm-sigkill-3s',
      respawn: 'on-next-call',
    },
  },
} as const satisfies Record<DependencyId, DependencySpec>;

// The zero-Python bootstrap sentence, shared by every message that tells a
// user how to get a managed-child dependency running on a machine with no
// Python toolchain (the sidecars' not-found errors, pip-tool's no-installer
// WARN, doctor's not-found upgrade). uv is a single static binary that
// needs no Python preinstalled and brings a managed interpreter itself, so
// installing uv alone unlocks both the persistent `uv tool install` path
// and the `uvx` fallback. dependency-model is the one module both graphs
// (the setup-cli installers and the bundled pack sidecars) already import,
// so the sentence cannot drift between them.
export function uvBootstrapHint(): string {
  const install =
    process.platform === 'win32'
      ? 'winget install astral-sh.uv (or PowerShell: irm https://astral.sh/uv/install.ps1 | iex)'
      : 'curl -LsSf https://astral.sh/uv/install.sh | sh';
  return `uv alone is enough — it needs no Python preinstalled and brings its own interpreter. Install it with \`${install}\`, then run: npx huaweicloud-devkit dep install <ids>`;
}

// Pack → binary requirement edges. All ten packs are declared (an empty list
// is a declaration: "this pack needs nothing beyond the payload"). hcloud is
// attributed to every real consumer and to core not at all.
export const PACK_DEPENDENCIES = {
  core: [],
  'huaweicloud-cli': ['hcloud'],
  sandbox: ['devbridge'],
  auth: ['hcloud'],
  obs: ['hcloud'],
  update: [],
  discovery: [],
  'huaweicloud-open-mcp': ['open-mcp-gateway'],
  gaussdb: ['gaussdb-mcp'],
  // The gaussdb-data pack resolves the published PyPI package (uvx
  // fallback): the wheel is byte-identical to the git main tree (verified
  // 2026-12 against huaweicloud-mcp server/mcp_huaweicloud_gaussdb_data),
  // so no source-mode path exists or is needed.
  'gaussdb-data': ['gaussdb-data-mcp'],
  // The supabase packs resolve the published PyPI packages (uvx fallback):
  // source-mode is retired now that the upstream packages carry the full tool
  // surface (0.1.1 = 58/35 tools, verified live).
  'supabase-mgr': ['supabase-mgr-mcp'],
  'supabase-data': ['supabase-data-mcp'],
  secrets: [],
} as const satisfies Record<PackId, readonly DependencyId[]>;

// Pack → pack edges. requires is the hard closure (enabling a pack enables
// its dependencies); uses is the soft degradation shadow (doctor warns when a
// used pack is disabled; the SKILL.md manual fallbacks stay authoritative).
// No hard edges exist today; the mechanism ships so the first real one is a
// one-line declaration.
export const PACK_REQUIRES: Readonly<Partial<Record<PackId, readonly PackId[]>>> = {};
export const PACK_USES: Readonly<Partial<Record<PackId, readonly PackId[]>>> = {
  // huawei-sandbox SKILL.md documents detect_framework (discovery) and
  // setup_obs_config (obs) with manual fallbacks when those packs are off.
  sandbox: ['discovery', 'obs'],
};

export type RequiresGraph = (_id: PackId) => readonly PackId[];

export interface EnablementClosure {
  requested: ReadonlySet<PackId>;
  /** Closed under requires; core force-included in the product binding. */
  enabled: ReadonlySet<PackId>;
  /** For every enabled pack beyond the requested seed, its direct requirers. */
  pulledBy: ReadonlyMap<PackId, readonly PackId[]>;
}

// The one closure algorithm. The injected graph keeps it testable against
// synthetic cycles and diamonds; the product binding below is the only place
// core force-include and PACK_REQUIRES meet.
export function closeEnablement(requested: Iterable<PackId>, requires: RequiresGraph): EnablementClosure {
  const requestedSet = new Set<PackId>(requested);
  const enabled = new Set<PackId>(requestedSet);
  const queue: PackId[] = [...requestedSet];
  while (queue.length > 0) {
    const id = queue.pop();
    if (id === undefined) break;
    for (const dep of requires(id)) {
      if (enabled.has(dep)) continue;
      enabled.add(dep);
      queue.push(dep);
    }
  }
  const pulledBy = new Map<PackId, readonly PackId[]>();
  for (const id of enabled) {
    if (requestedSet.has(id)) continue;
    const requirers = [...enabled].filter((other) => requires(other).includes(id));
    pulledBy.set(id, requirers);
  }
  return { requested: requestedSet, enabled, pulledBy };
}

// Product binding: core is force-included (disclosure invariant — the pack
// meta tools live in core, so trimming can never hide what was disabled),
// then closed under PACK_REQUIRES.
export function closePackEnablement(requested: Iterable<PackId>): EnablementClosure {
  return closeEnablement(new Set<PackId>(['core', ...requested]), (id) => PACK_REQUIRES[id] ?? []);
}

/** Retired pack ids kept accepted in legacy DEVKIT_PACKS values; ignored at parse time. */
export const RETIRED_PACK_IDS: readonly string[] = ['voucher'];

export interface ParsedPacksEnv {
  /** The trimmed raw value ('' when unset/blank). */
  raw: string;
  /** Known ids the value requested (unknown ids are reported separately). */
  requested: readonly PackId[];
  /** Ids not in PACK_IDS; the caller picks the policy (boot throws, doctor warns). */
  unknown: readonly string[];
  /** Closed under requires with core force-included; blank means the default surface. */
  enabled: ReadonlySet<PackId>;
}

// Packs that an unset/blank DEVKIT_PACKS leaves OFF. The default surface is
// every pack minus these — an operator opts in by naming the pack explicitly
// (env, `packs enable`, or the session-scoped packs_configure), and an
// operator who wants the lean surface trims with DEVKIT_PACKS / `packs
// disable`. Only huaweicloud-open-mcp stays default-off: its authorization
// control plane is the operator's own policy file (an empty policy denies
// every execute_api), so shipping it enabled by default turns first use into
// all-deny noise rather than capability — a different posture from the
// proxy packs whose write paths are guarded server-side (gaussdb:
// confirm=true on write/dangerous tools plus audit; supabase-mgr: two-phase
// plan confirmation; supabase-data: server-side READ/WRITE model plus
// guardrails, with the service-role key confined to a local binding
// profile). gaussdb, gaussdb-data, and the two supabase packs spawn a
// Python child but
// only lazily on the first tool call, and their binaries resolve through
// the uvx fallback when no persistent install exists — enabling them by
// default costs zero install time and zero processes until first use, and
// the devkit-side floors (vendor gate, secret redaction) load with the pack
// either way.
export const DEFAULT_OFF_PACKS: readonly PackId[] = ['huaweicloud-open-mcp'];

// The enabled set an unset/blank DEVKIT_PACKS resolves to: PACK_IDS minus
// DEFAULT_OFF_PACKS, already closed (core is force-included by construction —
// core is never in DEFAULT_OFF_PACKS).
export function defaultEnabledPacks(): ReadonlySet<PackId> {
  return new Set(PACK_IDS.filter((id) => !(DEFAULT_OFF_PACKS as readonly string[]).includes(id)));
}

// Tolerant DEVKIT_PACKS parse for diagnostic boundaries (doctor, install
// read-back): unknown ids are reported, never thrown. Blank/unset yields the
// default surface (every pack minus DEFAULT_OFF_PACKS). The result is
// already closed and core-forced, so no consumer re-applies either rule.
export function parseDevkitPacks(raw: string | null | undefined): ParsedPacksEnv {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) {
    return { raw: '', requested: [], unknown: [], enabled: defaultEnabledPacks() };
  }
  const items = trimmed
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  const valid = new Set<string>(PACK_IDS);
  const retired = new Set<string>(RETIRED_PACK_IDS);
  const unknown = items.filter((item) => !valid.has(item) && !retired.has(item));
  const requested = items.filter((item): item is PackId => valid.has(item));
  return { raw: trimmed, requested, unknown, enabled: closePackEnablement(requested).enabled };
}

// The host-side requirement set for an enabled pack set. Sandbox-resident
// entries are included; provisioning consumers filter by scope.
export function requiredDependencies(enabled: Iterable<PackId>): ReadonlySet<DependencyId> {
  const out = new Set<DependencyId>();
  for (const id of enabled) {
    for (const dep of PACK_DEPENDENCIES[id]) out.add(dep);
  }
  return out;
}
