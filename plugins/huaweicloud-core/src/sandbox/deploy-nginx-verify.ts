// The #935 A1 deploy_nginx write-verification family, extracted from the
// former deploy-nginx module during the cx rebalance: the config-name basename
// sanitation, the DB_NGINX_* marker parser, and the deploy verdict — pure
// functions so the verdict is unit-testable. deploy-nginx.ts folds them into
// its deploy script; session-manager.ts re-exports them as the public face.

import { Buffer } from 'node:buffer';

import { stripTerminalEscapes } from './sandbox-output.ts';

// A1 (#935): normalize configName to a bare filename — a path-shaped value
// (e.g. a local path echoed back by a caller) must never splice into a broken
// target like `/etc/nginx/conf.d//root/hc-activity.conf` (nginx never serves
// it, the tunnel answers 502). Only the basename is kept and the `.conf`
// suffix stripped before the path is rebuilt; a pure filename (no separators)
// keeps the previous behavior unchanged.
export function resolveNginxConfigPath(configName: string | undefined, project: string): string {
  const raw = String(configName || project || '');
  const base = raw.split(/[\\/]/).filter(Boolean).pop() || '';
  const name = base.replace(/\.conf$/i, '') || 'default';
  return `/etc/nginx/conf.d/${name}.conf`;
}

export interface ParsedDeployNginxVerify {
  configMissing: boolean;
  nginxTest: string;
  nginxTestOutput: string;
}

// A1 (#935): parse the write-verification block appended to the deploy_nginx
// script. The old flow returned ok:true whenever the deploy script exited 0,
// even when the tee write silently failed — the config file never existed and
// the tunnel answered 502. The verification block emits explicit markers:
//   DB_NGINX_CONFIG_OK=1      — the target config file exists (the inverted,
//                               presence-required success marker)
//   DB_NGINX_CONFIG_MISSING=1 — it does not (the failure marker)
//   DB_NGINX_T=PASS|FAIL      — nginx -t verdict, with failure output echoed
//                               as `DB_NGINX_T_OUTPUT: ...` lines
// EVERY marker is presence-required (interrogate round 2): the OK/MISSING
// pair is emitted as if/else by the script, and configMissing reads MISSING
// present OR OK absent — so a selectively mangled escape sequence swallowing
// any marker line can only read as the FAILURE direction, never as the
// pre-inversion false success (a swallowed MISSING used to read "verified").
// The markers are ANCHORED (^…$ on the trimmed lines), so OSC-integration
// shells that wrap every line in \x1b]133;C\x07 cannot blind the parse
// either (port-v2defects; the #946 single-seam doctrine: stripTerminalEscapes
// folds in here like every sandbox-output parser). Each line is also TRIMMED
// before the anchored lookups (the deploy-check sibling doctrine, interrogate
// round 1): residual leading/trailing whitespace — a shell variant appending
// a space after the OSC terminator, an indented echo — escapes the
// escape-stripper and would read the same false failure. Known cosmetic
// delta vs the old whole-text regexes (interrogate round 2, recorded): the
// per-line trim drops empty `DB_NGINX_T_OUTPUT: ` lines and trailing
// whitespace inside output payloads — only the diagnostic message consumes
// those.
export function parseDeployNginxVerifyOutput(stdout: string | undefined): ParsedDeployNginxVerify {
  const text = stripTerminalEscapes(stdout);
  const lines = text.split('\n').map((line) => line.trim());
  const configMissing =
    lines.some((line) => /^DB_NGINX_CONFIG_MISSING=1$/.test(line)) ||
    !lines.some((line) => /^DB_NGINX_CONFIG_OK=1$/.test(line));
  const nginxTest = lines.find((line) => /^DB_NGINX_T=\w+$/.test(line))?.slice('DB_NGINX_T='.length) ?? '';
  const nginxTestOutput = lines
    .filter((line) => line.startsWith('DB_NGINX_T_OUTPUT: '))
    .map((line) => line.slice('DB_NGINX_T_OUTPUT: '.length))
    .join('\n');
  return { configMissing, nginxTest, nginxTestOutput };
}

export interface DeployNginxVerdict {
  ok: boolean;
  error?: string;
}

// #951: nginx conf.d hygiene. deploy_nginx writes one conf file per
// `configName || project` and historically never cleaned old ones, so shared
// sandboxes accumulated configs until 8080-8089 were exhausted. Every config
// deploy_nginx writes now starts with a structured ownership marker; before
// writing, only REGULAR `.conf` files carrying that exact marker and either
// (a) belonging to the same project (but not the current target path) or
// (b) older than the stale threshold (default 24h) are removed, by explicit
// path (never a wildcard). User configs, other projects' fresh configs,
// malformed/unmarked files, directories and symlinks are never selected.
export const NGINX_CONF_DIR = '/etc/nginx/conf.d';
export const NGINX_MANAGED_MARKER_PREFIX = '# managed-by: huaweicloud-devkit deploy_nginx';
export const NGINX_STALE_CONF_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export interface NginxManagedMarker {
  project: string;
  config: string;
  writtenAt: string;
  writtenAtMs: number;
}

function shellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, `'"'"'`)}'`;
}

export function buildNginxManagedMarker(project: string, configName: string, writtenAt: Date = new Date()): string {
  return `${NGINX_MANAGED_MARKER_PREFIX} project=${encodeURIComponent(project)} config=${encodeURIComponent(configName)} written-at=${writtenAt.toISOString()}`;
}

// Strict full-line parse: the exact marker prefix, three single-token fields,
// an anchored ISO-8601 UTC timestamp and decodable percent-escapes. Anything
// else (absent, truncated, malformed, prefixed/suffixed) returns undefined and
// therefore can never authorize a deletion.
export function parseNginxManagedMarker(content: string | undefined): NginxManagedMarker | undefined {
  if (!content) return undefined;
  const firstLine = (content.split('\n', 1)[0] ?? '').trim();
  const match = firstLine.match(
    /^# managed-by: huaweicloud-devkit deploy_nginx project=(\S+) config=(\S+) written-at=(\S+)$/,
  );
  if (!match) return undefined;
  const projectRaw = match[1];
  const configRaw = match[2];
  const writtenAt = match[3];
  if (!projectRaw || !configRaw || !writtenAt) return undefined;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(writtenAt)) return undefined;
  const writtenAtMs = Date.parse(writtenAt);
  if (Number.isNaN(writtenAtMs)) return undefined;
  try {
    return {
      project: decodeURIComponent(projectRaw),
      config: decodeURIComponent(configRaw),
      writtenAt,
      writtenAtMs,
    };
  } catch {
    return undefined;
  }
}

export type NginxConfKind = 'file' | 'symlink' | 'directory' | 'other';

export interface NginxConfCandidate {
  path: string;
  kind: NginxConfKind;
  header?: string;
}

export interface SelectStaleNginxConfigsOptions {
  targetPath: string;
  project: string;
  now: Date | number;
  maxAgeMs?: number;
  confDir?: string;
}

function isDirectConfPath(path: string, confDir: string): boolean {
  if (!path.startsWith(`${confDir}/`)) return false;
  const name = path.slice(confDir.length + 1);
  if (!name || name.includes('/') || !name.endsWith('.conf')) return false;
  if (/[*?[\]\\]/.test(name)) return false;
  for (const ch of name) {
    const code = ch.charCodeAt(0);
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

// Pure selection for write-time cleanup. The target path is never selected
// (it is overwritten in place). A same-project file is selected regardless of
// age; any marked file older than maxAgeMs is selected; age exactly equal to
// maxAgeMs is not expired (strict >).
export function selectStaleNginxConfigs(
  candidates: NginxConfCandidate[],
  options: SelectStaleNginxConfigsOptions,
): NginxConfCandidate[] {
  const confDir = options.confDir ?? NGINX_CONF_DIR;
  const nowMs = options.now instanceof Date ? options.now.getTime() : options.now;
  const maxAgeMs = options.maxAgeMs ?? NGINX_STALE_CONF_MAX_AGE_MS;
  return candidates.filter((candidate) => {
    if (candidate.kind !== 'file') return false;
    if (candidate.path === options.targetPath) return false;
    if (!isDirectConfPath(candidate.path, confDir)) return false;
    const marker = parseNginxManagedMarker(candidate.header);
    if (!marker) return false;
    const sameProject = marker.project === options.project;
    const expired = nowMs - marker.writtenAtMs > maxAgeMs;
    return sameProject || expired;
  });
}

// Remote scan script: emits one record per conf.d entry as anchored marker
// lines (kind + base64 path + base64 first line) so arbitrary filenames and
// headers survive the wire. It never deletes anything itself.
export function buildNginxConfScanScript(options: { confDir?: string; sudo?: boolean } = {}): string {
  const confDir = shellSingleQuote(options.confDir ?? NGINX_CONF_DIR);
  const sudo = options.sudo === false ? '' : 'sudo ';
  return [
    `CONF_DIR=${confDir}`,
    'if [ -d "$CONF_DIR" ]; then',
    '  for f in "$CONF_DIR"/*.conf; do',
    '    [ -e "$f" ] || [ -L "$f" ] || continue',
    '    if [ -L "$f" ]; then KIND=symlink',
    '    elif [ -d "$f" ]; then KIND=directory',
    '    elif [ -f "$f" ]; then KIND=file',
    '    else KIND=other; fi',
    `    printf 'DB_NGINX_CONF_KIND=%s\\n' "$KIND"`,
    `    printf 'DB_NGINX_CONF_PATH_B64=%s\\n' "$(printf '%s' "$f" | base64 | tr -d '\\n\\r')"`,
    '    if [ "$KIND" = "file" ]; then',
    `      printf 'DB_NGINX_CONF_HEADER_B64=%s\\n' "$(${sudo}head -n1 "$f" 2>/dev/null | base64 | tr -d '\\n\\r')"`,
    '    fi',
    '  done',
    'fi',
  ].join('\n');
}

function decodeBase64Text(value: string): string | undefined {
  if (!value) return '';
  try {
    return Buffer.from(value, 'base64').toString('utf8');
  } catch {
    return undefined;
  }
}

export function parseNginxConfScanOutput(stdout: string | undefined): NginxConfCandidate[] {
  const lines = stripTerminalEscapes(stdout)
    .split('\n')
    .map((line) => line.trim());
  const candidates: NginxConfCandidate[] = [];
  let kind: NginxConfKind | undefined;
  let path: string | undefined;
  let header: string | undefined;
  const flush = () => {
    if (kind && path) candidates.push({ path, kind, header });
    kind = undefined;
    path = undefined;
    header = undefined;
  };
  for (const line of lines) {
    if (line.startsWith('DB_NGINX_CONF_KIND=')) {
      flush();
      const rawKind = line.slice('DB_NGINX_CONF_KIND='.length);
      kind = rawKind === 'file' || rawKind === 'symlink' || rawKind === 'directory' ? rawKind : 'other';
    } else if (line.startsWith('DB_NGINX_CONF_PATH_B64=')) {
      const decoded = decodeBase64Text(line.slice('DB_NGINX_CONF_PATH_B64='.length));
      if (decoded) path = decoded;
    } else if (line.startsWith('DB_NGINX_CONF_HEADER_B64=')) {
      header = decodeBase64Text(line.slice('DB_NGINX_CONF_HEADER_B64='.length));
    }
  }
  flush();
  return candidates;
}

// Removal script for an explicit list of already-selected paths: every path is
// re-validated as a direct `.conf` child of confDir and shell-quoted; no
// wildcard ever appears. After removal a running nginx is reloaded so ports
// held by removed configs are reclaimed before the caller probes ports; a
// failed `nginx -t`/reload falls back to stopping nginx (the deploy flow
// restarts it anyway).
export function buildNginxConfRemoveScript(
  paths: string[],
  options: { confDir?: string; sudo?: boolean } = {},
): string {
  const confDir = options.confDir ?? NGINX_CONF_DIR;
  const sudo = options.sudo === false ? '' : 'sudo ';
  const unique = [...new Set(paths)];
  for (const path of unique) {
    if (!isDirectConfPath(path, confDir)) {
      throw new Error(`sandbox deploy nginx: refusing to remove unsafe nginx config path "${path}"`);
    }
  }
  if (unique.length === 0) return '';
  const quoted = unique.map((path) => shellSingleQuote(path)).join(' ');
  return [
    `${sudo}rm -- ${quoted}`,
    'if pgrep -x nginx >/dev/null 2>&1; then',
    `  if ${sudo}nginx -t >/dev/null 2>&1 && ${sudo}nginx -s reload >/dev/null 2>&1; then`,
    '    :',
    '  else',
    `    ${sudo}killall -9 nginx >/dev/null 2>&1 || true`,
    '  fi',
    '  sleep 1',
    'fi',
  ].join('\n');
}

// A1 (#935): the deploy verdict. A deploy script exit of 0 alone is NOT proof
// of success — the tee write can fail silently (broken pipe) and nginx -t can
// reject the config. Returns ok:false with an explicit, actionable error for
// any verification failure; a pure function so the verdict is unit-testable.
export function evaluateDeployNginxVerify(
  result: { exitCode: number },
  verify: ParsedDeployNginxVerify,
  configPath: string,
): DeployNginxVerdict {
  const writeVerified = result.exitCode === 0 && !verify.configMissing && verify.nginxTest === 'PASS';
  if (writeVerified) return { ok: true };
  const problems: string[] = [];
  if (result.exitCode !== 0) problems.push(`deploy script exited with code ${result.exitCode}`);
  if (verify.configMissing)
    problems.push(
      `nginx config file ${configPath} was not created (tee write failed or the verification output was corrupted)`,
    );
  if (verify.nginxTest !== 'PASS')
    problems.push(`nginx -t did not pass${verify.nginxTestOutput ? ` — ${verify.nginxTestOutput}` : ''}`);
  return {
    ok: false,
    error: `sandbox deploy nginx: configuration write verification failed — ${problems.join('; ')}.`,
  };
}
