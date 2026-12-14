import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

// #558 S1/S2: the MCP write channel may only run after a host/answerer injected
// a one-time confirmation for the exact approvalToken, bound to the host
// session. Model-supplied fields (approvedByUser) are never a release basis.

const CONFIRM_GRANT_TTL_MS = 2 * 60_000;

export const CONFIRM_CHANNEL_UNAVAILABLE = 'CONFIRM_CHANNEL_UNAVAILABLE';
export const CONFIRM_REJECTED = 'CONFIRM_REJECTED';

let hostAnswerer = null;

export function hashHostSession(hostSessionId) {
  return createHash('sha256')
    .update(`session:${String(hostSessionId ?? '')}`)
    .digest('hex');
}

// Host session resolution order: explicit host session (MCP initialize /
// transport), then the HUAWEICLOUD_HOST_SESSION the host injects. When neither
// exists we hash the empty marker, which keeps legacy cross-process plan→run
// working but provides no cross-session isolation — full isolation requires the
// host to inject a per-session id (upstream DSH work, S3).
export function resolveHostSessionId(ctx = {}) {
  const explicit = ctx && ctx.hostSessionId;
  if (explicit !== undefined && explicit !== null && String(explicit) !== '') return String(explicit);
  const fromEnv = process.env.HUAWEICLOUD_HOST_SESSION;
  if (fromEnv !== undefined && fromEnv !== null && String(fromEnv) !== '') return String(fromEnv);
  return '';
}

// Grants must survive the same process boundary as approval tokens (#578 /
// #558 M1): a host that receives `huaweicloud/confirm` on one MCP process and
// then runs the write on a freshly spawned one would otherwise lose the grant
// and stay stuck on CONFIRM_CHANNEL_UNAVAILABLE after the user already
// approved. Persist next to the approval store — only token keys, kind and
// timestamps, never secrets or raw session ids.
function grantsFilePath() {
  return join(process.env.HUAWEICLOUD_HOME || homedir(), '.config', 'huaweicloud', 'confirm-grants.json');
}

function grantKey(approvalToken, sessionHash) {
  return `${sessionHash}|${approvalToken}`;
}

function readGrants() {
  try {
    const path = grantsFilePath();
    if (!existsSync(path)) return {};
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function writeGrants(map) {
  try {
    const path = grantsFilePath();
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(map), { encoding: 'utf8', mode: 0o600 });
    renameSync(tmp, path);
  } catch {
    // Best-effort: a write failure degrades cross-process grants, but an
    // in-process answerer or a same-process grant still releases the write.
  }
}

function pruneGrants(map, now) {
  let changed = false;
  for (const [key, value] of Object.entries(map)) {
    if (!value || now - value.createdAt > CONFIRM_GRANT_TTL_MS) {
      delete map[key];
      changed = true;
    }
  }
  return changed;
}

// In-process answerer for embedding hosts/tests. A real host subprocess pushes
// a one-time grant through the MCP `huaweicloud/confirm` method instead.
export function registerHostAnswerer(fn) {
  hostAnswerer = typeof fn === 'function' ? fn : null;
}

export function clearHostAnswerer() {
  hostAnswerer = null;
}

export function hasHostAnswerer() {
  return typeof hostAnswerer === 'function';
}

export function recordHostConfirmation({ approvalToken, hostSessionId, kind = 'command', now = Date.now() }) {
  const token = String(approvalToken || '');
  if (!token) throw new Error('approvalToken is required to record a host confirmation.');
  const sessionHash = hashHostSession(hostSessionId);
  const map = readGrants();
  pruneGrants(map, now);
  map[grantKey(token, sessionHash)] = { kind, createdAt: now };
  writeGrants(map);
  return { approvalToken: token, sessionHash, kind, expiresInMs: CONFIRM_GRANT_TTL_MS };
}

export function clearHostConfirmations() {
  writeGrants({});
}

// Reads (and logically expires) a grant without consuming it. Consumption is
// deferred to the returned `commit()` so a failure to consume the approval
// token afterwards (expired / session mismatch / raced) does not silently burn
// the user's approval (#558 L2).
function peekGrant(token, sessionHash, now) {
  const map = readGrants();
  if (pruneGrants(map, now)) writeGrants(map);
  const key = grantKey(token, sessionHash);
  if (!map[key]) return null;
  return {
    commit() {
      const current = readGrants();
      pruneGrants(current, Date.now());
      delete current[key];
      writeGrants(current);
    },
  };
}

export async function requestHostConfirmation({
  approvalToken,
  hostSessionId,
  kind = 'command',
  answererProvider,
  now = Date.now(),
}) {
  const token = String(approvalToken || '');
  const sessionHash = hashHostSession(hostSessionId);

  const grant = peekGrant(token, sessionHash, now);
  if (grant) {
    return { available: true, granted: true, via: 'grant', kind, commit: grant.commit };
  }

  const provider = typeof answererProvider === 'function' ? answererProvider : hostAnswerer;
  if (typeof provider === 'function') {
    try {
      const granted = await provider({ approvalToken: token, hostSessionId, kind });
      return { available: true, granted: granted === true, via: 'answerer', kind, commit: () => {} };
    } catch {
      return { available: true, granted: false, via: 'answerer', kind, commit: () => {} };
    }
  }

  return { available: false, granted: false, via: 'none', kind, commit: () => {} };
}
