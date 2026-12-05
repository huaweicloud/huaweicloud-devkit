import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { format } from 'node:util';

import {
  dispatch,
  abortRequest,
  _registerRequest,
  _unregisterRequest,
  RequestTimeoutError,
  REQUEST_TIMEOUT_ERROR_CODE,
} from './mcp-protocol.mjs';

export const DEFAULT_PORT = 9528;
export const DEFAULT_HOST = '127.0.0.1';

// Pure helper: decide whether an HTTP request carries the expected password.
// Accepted in either the `Authorization: Bearer <pwd>` header or the
// `x-devkit-password: <pwd>` header. Exported for tests.
export function verifyAuthPassword(headers, expected) {
  if (!expected) return true;
  const auth = String(headers['authorization'] || '').trim();
  if (auth.startsWith('Bearer ') && auth.slice(7).trim() === expected) return true;
  const direct = String(headers['x-devkit-password'] || '').trim();
  return direct.length > 0 && direct === expected;
}

export async function startRemoteServer({ port = DEFAULT_PORT, host = DEFAULT_HOST, authPasswordFile } = {}) {
  let authPassword = '';
  if (authPasswordFile) {
    authPassword = readFileSync(authPasswordFile, 'utf8').trim();
  }
  const server = createServer(async (req, res) => {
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

    if (req.method === 'GET' && req.url.split('?')[0] === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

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

    if (req.method !== 'POST') {
      res.writeHead(405, { Allow: 'POST, OPTIONS' });
      res.end();
      return;
    }

    let message;
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      message = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }));
      return;
    }

    if (!Object.hasOwn(message, 'id')) {
      // 通知类消息无需响应体，HTTP 层直接 202。
      // notifications/cancelled：中断对应 requestId 的进行中请求。
      if (message.method === 'notifications/cancelled') {
        const requestId = message.params?.requestId;
        const reason = message.params?.reason || 'Client cancelled';
        if (requestId !== undefined && requestId !== null) {
          abortRequest(requestId, reason);
        }
      }
      // notifications/initialized 及其它通知同样 202，无需响应体。
      res.writeHead(202);
      res.end();
      return;
    }

    let response;
    const controller = new AbortController();
    _registerRequest(message.id, controller);
    try {
      const sessionId = (req.headers['mcp-session-id'] || '').trim() || 'default';
      const result = await dispatch(message.method, message.params || {}, {
        sessionId,
        signal: controller.signal,
      });
      response = { jsonrpc: '2.0', id: message.id, result };
      if (message.method === 'initialize') {
        res.setHeader('MCP-Protocol-Version', result.protocolVersion || '2024-11-05');
      }
    } catch (error) {
      // 请求级超时/取消返回 { code: -32000, message 含 timeout }（D9-9）。
      const isTimeoutLike =
        error instanceof RequestTimeoutError ||
        error?.code === REQUEST_TIMEOUT_ERROR_CODE ||
        error?.name === 'RequestTimeoutError';
      response = {
        jsonrpc: '2.0',
        id: message.id,
        error: {
          code: isTimeoutLike ? REQUEST_TIMEOUT_ERROR_CODE : Number.isSafeInteger(error.code) ? error.code : -32603,
          message: error.message,
        },
      };
    } finally {
      _unregisterRequest(message.id);
    }

    writeMCPResponse(res, response, req.headers.accept || '');
  });

  await new Promise((resolvePromise, rejectPromise) => {
    server.once('error', rejectPromise);
    server.listen(port, host, () => resolvePromise());
  });

  const address = server.address();
  process.stdout.write(format('huaweicloud-devkit MCP server (remote) listening on %s:%s\n', host, address.port));

  return {
    server,
    port: address.port,
    close: () => new Promise((resolvePromise) => server.close(resolvePromise)),
  };
}

function writeMCPResponse(res, response, accept) {
  const json = JSON.stringify(response);
  if (accept.includes('application/json')) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(json);
    return;
  }
  // 客户端只接受 SSE 时的兜底：单帧 event 后关闭流。
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
  res.write(`event: message\ndata: ${json}\n\n`);
  res.end();
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const portIdx = process.argv.indexOf('--port');
  const port = portIdx > -1 ? Number(process.argv[portIdx + 1]) : DEFAULT_PORT;
  const hostIdx = process.argv.indexOf('--host');
  const host = hostIdx > -1 && process.argv[hostIdx + 1] ? process.argv[hostIdx + 1] : DEFAULT_HOST;
  const authIdx = process.argv.indexOf('--auth-password-file');
  const authPasswordFile = authIdx > -1 && process.argv[authIdx + 1] ? resolve(process.argv[authIdx + 1]) : undefined;
  startRemoteServer({ port, host, authPasswordFile }).catch((error) => {
    process.stderr.write(`Failed to start MCP remote server: ${error.message}\n`);
    // eslint-disable-next-line n/no-process-exit -- fatal startup error in standalone CLI mode
    process.exit(1);
  });
}
