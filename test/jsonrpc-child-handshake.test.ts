import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import test from 'node:test';

import {
  JsonRpcChild,
  HANDSHAKE_TIMEOUT_MS,
  HANDSHAKE_TIMEOUT_FALLBACK_MS,
} from '../plugins/huaweicloud-core/src/lib/jsonrpc-child.ts';

// The handshake-window contract the default-on proxy packs lean on: a
// fallback-tier resolution runs `uvx <package>`, and a cold uvx must finish
// downloading before the server answers initialize — so the caller
// supplies a wider window. Driven through the fake sidecar's
// FAKE_HANDSHAKE_DELAY_MS knob: the short window lands in the request
// timer and rejects ONLY the pending entry (the child stays alive), and
// the retry with the wide window lands the handshake.

const root = fileURLToPath(new URL('..', import.meta.url));
const fakeSidecar = join(root, 'test', 'fixtures', 'fake-open-mcp-sidecar.mjs');

function spawnFake(delayMs: number): JsonRpcChild {
  const child = spawn(process.execPath, [fakeSidecar], {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    env: { ...process.env, FAKE_HANDSHAKE_DELAY_MS: String(delayMs) },
  });
  return new JsonRpcChild(child, { spawns: 1, lastPid: child.pid ?? null });
}

test('handshake honors its caller-supplied timeout window; a timed-out handshake leaves the child retryable', async () => {
  const sidecar = spawnFake(150);
  try {
    await assert.rejects(
      () => sidecar.handshake('huaweicloud-devkit', '1.0.0', 50),
      /sidecar initialize timed out after 50ms/,
    );
    assert.equal(sidecar.alive, true, 'the timeout rejects the pending entry without killing the child');
    await sidecar.handshake('huaweicloud-devkit', '1.0.0', 5_000);
  } finally {
    sidecar.kill();
  }
});

test('the fallback handshake window outlasts the default window', () => {
  assert.ok(HANDSHAKE_TIMEOUT_FALLBACK_MS > HANDSHAKE_TIMEOUT_MS);
});
