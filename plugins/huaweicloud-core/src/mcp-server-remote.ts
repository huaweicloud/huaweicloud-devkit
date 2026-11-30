import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { format } from 'node:util';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

import { createDevkitMcpServer, runInitializeSideEffects, normalizeToolCallParams } from './mcp-protocol.ts';

export const DEFAULT_PORT = 9528;
export const DEFAULT_HOST = '127.0.0.1';

interface RemoteServerOptions {
  port?: number;
  host?: string;
  authPasswordFile?: string;
}

interface StartedRemoteServer {
  server: Server;
  port: number;
  close: () => Promise<void>;
}

// Constant-time comparison over the raw bytes: length is checked once
// (an early exit on length only reveals whether the length matches —
// the generated password is fixed-length, so nothing usable leaks), and
// equal-length comparison runs in constant time. Plain `===` would leak
// how many leading characters a guess got right.
function constantTimeEquals(actual: string, expected: string): boolean {
  const actualBytes = Buffer.from(actual, 'utf8');
  const expectedBytes = Buffer.from(expected, 'utf8');
  return actualBytes.length === expectedBytes.length && timingSafeEqual(actualBytes, expectedBytes);
}

// Pure helper: does an HTTP request carry the expected password? Accepted
// either as `Authorization: Bearer <password>` or as a direct
// `x-devkit-password` header. An empty expected password means auth is off
// and every request passes. Exported for tests.
export function verifyAuthPassword(headers: IncomingHttpHeaders, expected: string): boolean {
  if (!expected) return true;
  const auth = String(headers.authorization ?? '').trim();
  const bearer = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (bearer && constantTimeEquals(bearer, expected)) return true;
  const direct = String(headers['x-devkit-password'] ?? '').trim();
  return direct.length > 0 && constantTimeEquals(direct, expected);
}

export async function startRemoteServer({
  port = DEFAULT_PORT,
  host = DEFAULT_HOST,
  authPasswordFile,
}: RemoteServerOptions = {}): Promise<StartedRemoteServer> {
  // Fail closed: an unreadable or missing password file aborts startup —
  // a misconfigured auth flag must never degrade to open access.
  let authPassword = '';
  if (authPasswordFile) {
    authPassword = readFileSync(authPasswordFile, 'utf8').trim();
  }
  // node:http wants a void-returning listener; the async request handling
  // lives in handleRemoteRequest and every failure path inside it answers
  // the response (400/202/500) rather than rejecting.
  const server = createServer((req, res) => {
    void handleRemoteRequest(req, res, authPassword);
  });

  await new Promise<void>((resolvePromise, rejectPromise) => {
    server.once('error', rejectPromise);
    server.listen(port, host, () => resolvePromise());
  });

  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('remote server did not bind a TCP address');
  }
  process.stdout.write(format('huaweicloud-devkit MCP server (remote) listening on %s:%s\n', host, address.port));

  return {
    server,
    port: address.port,
    close: () => new Promise<void>((resolvePromise) => server.close(() => resolvePromise())),
  };
}

async function handleRemoteRequest(req: IncomingMessage, res: ServerResponse, authPassword: string): Promise<void> {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, MCP-Protocol-Version, Mcp-Session-Id, Accept, Authorization, X-DevKit-Password',
  );
  res.setHeader('Access-Control-Expose-Headers', 'MCP-Protocol-Version, Mcp-Session-Id');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  // Liveness stays unauthenticated by contract: load balancers and systemd
  // watchdogs must observe health without knowing the password. Query
  // strings are stripped so probes like /health?probe=1 keep working.
  if (req.method === 'GET' && (req.url ?? '').split('?')[0] === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  // The auth gate runs before the shell method filter, so an unauthorized
  // request is told 401 even for non-POST methods (mirrors the v1 server
  // face); everything except /health needs the password when one is set.
  if (authPassword && !verifyAuthPassword(req.headers, authPassword)) {
    res.writeHead(401, {
      'Content-Type': 'application/json',
      'WWW-Authenticate': 'Bearer realm="huaweicloud-devkit-mcp"',
    });
    res.end(
      JSON.stringify({ error: 'Unauthorized', hint: 'send Authorization: Bearer <password> or x-devkit-password' }),
    );
    return;
  }

  // The shell keeps the method filter: GET stays 405 (legacy contract; the
  // SDK transport would turn it into a 406/200 SSE stream) and only POST
  // reaches the transport. /health above is the one GET carve-out.
  if (req.method !== 'POST') {
    res.writeHead(405, { Allow: 'POST, OPTIONS' });
    res.end();
    return;
  }

  let message: unknown;
  try {
    const chunks: Uint8Array[] = [];
    // Readable's async iterator is typed to yield `any` in @types/node; the
    // body chunks are Buffers, so the local types the boundary.
    const reqBody: AsyncIterable<Uint8Array> = req;
    for await (const chunk of reqBody) chunks.push(chunk);
    message = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }));
    return;
  }

  // Notifications (incl. notifications/initialized) get no response body;
  // the stateless transport would 202 them, but skipping construction
  // entirely is cheaper and preserves the 202 status contract.
  if (message !== null && typeof message === 'object' && !Array.isArray(message) && !Object.hasOwn(message, 'id')) {
    res.writeHead(202);
    res.end();
    return;
  }

  if (message !== null && typeof message === 'object' && !Array.isArray(message)) {
    const record = message as Record<string, unknown>;
    if (record.method === 'initialize') {
      try {
        await runInitializeSideEffects(record.params);
      } catch {
        // best-effort: initialize side effects must not fail the request
      }
    }
  }

  const sessionId =
    (typeof req.headers['mcp-session-id'] === 'string' ? req.headers['mcp-session-id'] : '').trim() || 'default';

  // The shell owns the request headers. undici's fetch stamps a default
  // `text/plain;charset=UTF-8` on bodies sent without a Content-Type, and
  // the SDK would 415 them; the legacy shell accepted bare `curl -d`
  // bodies. Normalize the undici default back to JSON; explicit
  // non-default types still 415. enableJsonResponse keeps successful
  // responses as JSON bodies for dual-Accept clients; Accept headers
  // lacking either application/json or text/event-stream are rejected 406
  // by the transport.
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (Array.isArray(value)) continue;
    if (value !== undefined) headers.set(name, value);
  }
  const rawContentType = headers.get('content-type');
  if (!rawContentType || /^text\/plain\b/i.test(rawContentType)) {
    headers.set('content-type', 'application/json');
  }
  headers.set('accept', req.headers.accept || 'application/json, text/event-stream');

  const webRequest = new Request(`http://${req.headers.host ?? 'localhost'}${req.url}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(message),
  });

  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  transport.onerror = (error) => {
    process.stderr.write(`remote transport error: ${error.message}\n`);
  };

  // Server construction happens inside the try because it can throw
  // (resolveEnabledPacks fail-fasts on unknown DEVKIT_PACKS ids): each
  // request must answer 500 instead of leaving the rejection unhandled and
  // crashing the listener.
  let mcpServer: McpServer | undefined;
  try {
    mcpServer = createDevkitMcpServer({ sessionId, remoteSurface: true });
    await mcpServer.connect(transport);
    const response = await transport.handleRequest(webRequest, {
      parsedBody: normalizeToolCallParams(message as JSONRPCMessage),
    });
    res.writeHead(response.status, Object.fromEntries(response.headers.entries()));
    if (response.body) {
      for await (const chunk of response.body) res.write(chunk);
    }
    res.end();
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: null,
          error: { code: Number.isSafeInteger(code) ? (code as number) : -32603, message: String(error) },
        }),
      );
    }
  } finally {
    await mcpServer?.close().catch(() => {});
    await transport.close().catch(() => {});
  }
}
