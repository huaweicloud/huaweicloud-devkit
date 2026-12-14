import { createHash } from 'node:crypto';

// #558 S1/S2: the MCP write channel may only run after a host/answerer injected
// a one-time confirmation for the exact approvalToken, bound to the host
// session. Model-supplied fields (approvedByUser) are never a release basis.

const CONFIRM_GRANT_TTL_MS = 2 * 60_000;

export const CONFIRM_CHANNEL_UNAVAILABLE = 'CONFIRM_CHANNEL_UNAVAILABLE';
export const CONFIRM_REJECTED = 'CONFIRM_REJECTED';

let hostAnswerer = null;
const grants = new Map();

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

function grantKey(approvalToken, sessionHash) {
  return `${sessionHash}|${approvalToken}`;
}

function pruneGrants(now) {
  for (const [key, value] of grants) {
    if (now - value.createdAt > CONFIRM_GRANT_TTL_MS) grants.delete(key);
  }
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
  pruneGrants(now);
  const sessionHash = hashHostSession(hostSessionId);
  grants.set(grantKey(token, sessionHash), { kind, createdAt: now });
}

export function clearHostConfirmations() {
  grants.clear();
}

function consumeGrant(approvalToken, sessionHash, now) {
  const key = grantKey(approvalToken, sessionHash);
  const grant = grants.get(key);
  if (!grant) return false;
  grants.delete(key);
  return now - grant.createdAt <= CONFIRM_GRANT_TTL_MS;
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
  pruneGrants(now);
  if (consumeGrant(token, sessionHash, now)) {
    return { available: true, granted: true, via: 'grant' };
  }

  const provider = typeof answererProvider === 'function' ? answererProvider : hostAnswerer;
  if (typeof provider === 'function') {
    try {
      const granted = await provider({ approvalToken: token, hostSessionId, kind });
      return { available: true, granted: granted === true, via: 'answerer' };
    } catch {
      return { available: true, granted: false, via: 'answerer' };
    }
  }

  return { available: false, granted: false, via: 'none' };
}
