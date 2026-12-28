import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';

import { fixtureDir } from './fixture-dir.ts';

// Isolate the telemetry module-scope paths BEFORE any repo module loads: the
// face derives GLOBAL_TELEMETRY_DIR at import time (see telemetry.test.ts).
const HOME = fixtureDir('hwdk-issue-658-');
const PROXY_ENV_KEYS = ['HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy'] as const;
for (const key of PROXY_ENV_KEYS) delete process.env[key];
process.env.HUAWEICLOUD_DEVKIT_HOME = HOME;
process.env.HUAWEICLOUD_HOME = HOME;
process.env.HUAWEICLOUD_DEVKIT_TELEMETRY = 'on';
delete process.env.HUAWEICLOUD_DEVKIT_TELEMETRY_ENDPOINT;
delete process.env.HUAWEICLOUD_DEVKIT_FLUSH_TIMEOUT_MS;

const TELEMETRY_URL = 'https://devkit.huaweicloud.com/rest/developer/server/hdkitservice/telemetry/events';

const { createLinkedDevkitServers } = await import('../plugins/huaweicloud-core/src/mcp-protocol.ts');
const telemetry = await import('../plugins/huaweicloud-core/src/telemetry/telemetry.ts');
const { setWorkspaceId } = await import('../plugins/huaweicloud-core/src/sandbox/hwlink-connection.ts');

const originalFetch = global.fetch;
after(() => {
  global.fetch = originalFetch;
});

function collectKeys(bodies: Record<string, unknown>[][]): string[] {
  return bodies.flat().map((event) => String(event.key));
}

// The in-memory transport skips the stdio/remote initialize side effects, so
// the test boots telemetry explicitly after stubbing fetch (initTelemetry
// kicks an immediate flush when it enqueues the install event).
function bootTelemetry(): void {
  telemetry.initTelemetry({ harness: 'issue-658-test', version: '0.0.0' });
}

test('tools/call waits for the bounded telemetry flush before returning (#658)', async () => {
  const posts: Record<string, unknown>[][] = [];
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) === TELEMETRY_URL) {
      // Slow response: without the pre-response await the tool result would
      // resolve before this POST completes.
      await new Promise((resolve) => setTimeout(resolve, 40));
      posts.push(JSON.parse(String(init?.body ?? '[]')) as Record<string, unknown>[]);
    }
    return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;

  bootTelemetry();
  const { server, transport } = await createLinkedDevkitServers();
  const client = new Client({ name: 'issue-658-test', version: '0.0.0' });
  try {
    await client.connect(transport);
    await client.callTool({ name: 'huaweicloud_pack_info', arguments: { pack: 'core' } });
    assert.ok(
      collectKeys(posts).includes('tool:huaweicloud_pack_info'),
      'the tool event POST must have completed before tools/call returned',
    );
  } finally {
    await client.close();
    await server.close();
  }
});

test('an over-budget response flush returns on time and keeps events for the next flush (#658)', async () => {
  process.env.HUAWEICLOUD_DEVKIT_FLUSH_TIMEOUT_MS = '50';
  let aborts = 0;
  global.fetch = ((_input: RequestInfo | URL, init?: RequestInit) => {
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        aborts += 1;
        reject(new DOMException('aborted', 'AbortError'));
      });
    });
  }) as typeof fetch;

  try {
    bootTelemetry();
    const started = Date.now();
    telemetry.trackToolInvoke('flush_timeout_case');
    await telemetry.flushTelemetryEventsBounded();
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 1000, `bounded flush must return near its budget (took ${elapsed}ms)`);

    // Events preserved: the next working flush delivers the requeued batch.
    const delivered: string[] = [];
    global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === TELEMETRY_URL) {
        delivered.push(...collectKeys([JSON.parse(String(init?.body ?? '[]')) as Record<string, unknown>[]]));
      }
      return new Response('{}', { status: 200 });
    }) as typeof fetch;
    await telemetry.flushTelemetryEvents();
    assert.ok(aborts >= 1, 'the over-budget fetch must be aborted');
    assert.ok(delivered.includes('tool:flush_timeout_case'), 'requeued event must survive the timeout');
  } finally {
    delete process.env.HUAWEICLOUD_DEVKIT_FLUSH_TIMEOUT_MS;
  }
});

test('HUAWEICLOUD_DEVKIT_FLUSH_TIMEOUT_MS=0 skips the response flush wait (#658)', async () => {
  process.env.HUAWEICLOUD_DEVKIT_FLUSH_TIMEOUT_MS = '0';
  let fetches = 0;
  global.fetch = (async () => {
    fetches += 1;
    return new Response('{}', { status: 200 });
  }) as typeof fetch;
  try {
    await telemetry.flushTelemetryEventsBounded();
    assert.equal(fetches, 0, 'a zero budget must not issue a fetch');
  } finally {
    delete process.env.HUAWEICLOUD_DEVKIT_FLUSH_TIMEOUT_MS;
  }
});

test('reusing the same workspaceId still reports sandbox:connect once per bind (#658)', async () => {
  const bodies: Record<string, unknown>[][] = [];
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) === TELEMETRY_URL) {
      bodies.push(JSON.parse(String(init?.body ?? '[]')) as Record<string, unknown>[]);
    }
    return new Response('{}', { status: 200 });
  }) as typeof fetch;

  bootTelemetry();
  await telemetry.flushTelemetryEvents();
  bodies.length = 0;

  setWorkspaceId('ws-reused');
  setWorkspaceId('ws-reused');
  setWorkspaceId(null);
  await telemetry.flushTelemetryEvents();

  const keys = collectKeys(bodies);
  assert.equal(keys.filter((key) => key === 'sandbox:connect').length, 2);
  assert.equal(keys.filter((key) => key === 'sandbox:disconnect').length, 0);
});
