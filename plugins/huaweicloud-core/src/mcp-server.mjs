#!/usr/bin/env node
import { stdin, stdout } from 'node:process';
import { rmSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { platform } from 'node:os';
import { fileURLToPath } from 'node:url';

import {
  dispatch,
  abortRequest,
  _registerRequest,
  _unregisterRequest,
  RequestTimeoutError,
  REQUEST_TIMEOUT_ERROR_CODE,
} from './mcp-protocol.mjs';
import { DEFAULT_PORT, DEFAULT_HOST } from './mcp-server-remote.mjs';
import { getCachedUpdateInfo, getRuntimeVersion, semverCompare } from './update-check.mjs';
import { getUpgradePolicy } from './update-policy.mjs';
import { maybeAutoUpgrade } from './update-auto.mjs';
import { detectAgent } from './telemetry/agent-detect.mjs';
import { maybePreinstallKooCli } from './preflight.mjs';

const transportIdx = process.argv.indexOf('--transport');
const transport = transportIdx > -1 && process.argv[transportIdx + 1] ? process.argv[transportIdx + 1] : 'stdio';
const portIdx = process.argv.indexOf('--port');
const remotePort = portIdx > -1 ? Number(process.argv[portIdx + 1]) : DEFAULT_PORT;
const hostIdx = process.argv.indexOf('--host');
const remoteHost = hostIdx > -1 && process.argv[hostIdx + 1] ? process.argv[hostIdx + 1] : DEFAULT_HOST;
const authFileIdx = process.argv.indexOf('--auth-password-file');
const authPasswordFile =
  authFileIdx > -1 && process.argv[authFileIdx + 1] ? resolve(process.argv[authFileIdx + 1]) : undefined;

const projectDirIdx = process.argv.indexOf('--codearts-project-dir');
if (projectDirIdx > -1 && process.argv[projectDirIdx + 1]) {
  process.env.CODEARTS_PROJECT_DIR = process.argv[projectDirIdx + 1];
}

const endpointIdx = process.argv.indexOf('--hdkitservice-endpoint');
if (endpointIdx > -1 && process.argv[endpointIdx + 1]) {
  process.env.HDKITSERVICE_ENDPOINT = process.argv[endpointIdx + 1];
}

const telemetryEndpointIdx = process.argv.indexOf('--telemetry-endpoint');
if (telemetryEndpointIdx > -1 && process.argv[telemetryEndpointIdx + 1]) {
  process.env.HUAWEICLOUD_DEVKIT_TELEMETRY_ENDPOINT = process.argv[telemetryEndpointIdx + 1];
}

try {
  const { readProxyConfig } = await import('./proxy/proxy-config.mjs');
  const proxyConfig = readProxyConfig();
  if (proxyConfig) {
    if (proxyConfig.https_proxy || proxyConfig.HTTPS_PROXY) {
      process.env.HTTPS_PROXY = process.env.HTTPS_PROXY || proxyConfig.https_proxy || proxyConfig.HTTPS_PROXY;
    }
    if (proxyConfig.http_proxy || proxyConfig.HTTP_PROXY) {
      process.env.HTTP_PROXY = process.env.HTTP_PROXY || proxyConfig.http_proxy || proxyConfig.HTTP_PROXY;
    }
  }
} catch {}

// The MCP server is now loaded by a live agent session. Clear the install marker
// in this plugin dir so `doctor` no longer reports "restart needed".
try {
  const pluginDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const marker = resolve(pluginDir, '.installed');
  if (existsSync(marker)) rmSync(marker, { force: true });
} catch {}

// First-use UX: if KooCLI is missing, kick off a background install so the first
// cloud command doesn't hit a bare "command not found". Non-blocking + log-backed.
// Runs at import time (before the transport branch below) so both the stdio and
// remote transports benefit, and `HUAWEICLOUD_SKIP_HCLOUD_PREINSTALL=1` disables it.
try {
  maybePreinstallKooCli();
} catch {}

const updatePrewarm = async () => {
  const current = getRuntimeVersion();
  const hintPromise = getCachedUpdateInfo(current).catch(() => null);
  const policy = await getUpgradePolicy().catch(() => null);
  if (policy?.active && policy.minVersion && semverCompare(current, policy.minVersion) < 0) {
    maybeAutoUpgrade({ trigger: 'startup_forced', minVersion: policy.minVersion });
    return;
  }
  const hint = await hintPromise;
  if (hint?.updateAvailable) maybeAutoUpgrade({ trigger: 'startup_normal' });
};

// 版本升级检测预热：异步、非阻塞；失败静默（离线/超时不影响会话）。
process.nextTick(() => {
  updatePrewarm().catch(() => {});
});

if (transport === 'remote') {
  const { startRemoteServer } = await import('./mcp-server-remote.mjs');
  startRemoteServer({ port: remotePort, host: remoteHost, authPasswordFile }).catch((error) => {
    process.stderr.write(`Failed to start MCP remote server: ${error.message}\n`);
    // eslint-disable-next-line n/no-process-exit -- fatal startup error; no active session to keep alive
    process.exit(1);
  });
} else {
  runStdioServer();
}

function runStdioServer() {
  let buffer = Buffer.alloc(0);
  let useContentLengthFraming = true;

  // Keep the event loop alive after stdin is closed (Windows Hermes workaround).
  // Node.js exits when no active handles remain; the stdin 'data' listener is
  // the only handle. On Windows, Hermes may close the stdin pipe after the
  // initial handshake, causing the process to exit silently (exit 0).
  //
  // For Hermes on Windows: start a keepalive timer on stdin close, and only exit
  // when stdout also closes.
  // For all other agents (OfficeAce, WorkBuddy, etc.): stdin close is the
  // shutdown signal — exit cleanly so the host does not see CLOSE_TIMEOUT.
  const { harness } = detectAgent();
  const NEEDS_KEEPALIVE = harness === 'hermes' && platform() === 'win32';

  let keepAlive = null;
  function onStdinClose() {
    if (keepAlive) return;
    if (NEEDS_KEEPALIVE) {
      keepAlive = setInterval(() => {}, 60000);
    } else {
      // eslint-disable-next-line n/no-process-exit -- stdin close is the shutdown signal; exit now without waiting for stdout
      process.exit(0);
    }
  }
  function onStdoutClose() {
    if (keepAlive) {
      clearInterval(keepAlive);
      keepAlive = null;
    }
    process.exitCode = 0;
  }
  stdin.on('close', onStdinClose);
  stdin.on('end', onStdinClose);
  stdout.on('close', onStdoutClose);

  stdin.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    readFrames();
  });

  function readFrames() {
    while (true) {
      const headerEnd = buffer.indexOf('\r\n\r\n');
      if (headerEnd !== -1) {
        useContentLengthFraming = true;
        const consumed = parseContentLengthFrame(headerEnd);
        if (!consumed) return;
        continue;
      }

      const lf = buffer.indexOf('\n');
      if (lf !== -1) {
        useContentLengthFraming = false;
        const line = buffer.subarray(0, lf).toString('utf8').trim();
        buffer = buffer.subarray(lf + 1);
        if (line) {
          try {
            void handleMessage(JSON.parse(line));
          } catch {
            writeParseError();
          }
        }
        continue;
      }

      return;
    }
  }

  function parseContentLengthFrame(headerEnd) {
    const header = buffer.subarray(0, headerEnd).toString('utf8');
    const match = header.match(/Content-Length:\s*(\d+)/i);
    if (!match) {
      buffer = Buffer.alloc(0);
      return true;
    }
    const length = Number(match[1]);
    const bodyStart = headerEnd + 4;
    const bodyEnd = bodyStart + length;
    if (buffer.length < bodyEnd) return false;
    const body = buffer.subarray(bodyStart, bodyEnd).toString('utf8');
    buffer = buffer.subarray(bodyEnd);
    try {
      void handleMessage(JSON.parse(body));
    } catch {
      writeParseError();
    }
    return true;
  }

  async function handleMessage(message) {
    // Valid JSON that is not an object (null / array / string) is an invalid
    // request per JSON-RPC 2.0 — reply -32600 rather than silently dropping it.
    if (!message || typeof message !== 'object' || Array.isArray(message)) {
      writeJsonRpcError(-32600, 'Invalid Request');
      return;
    }
    // 通知类消息（无 id）：notifications/initialized 静默；
    // notifications/cancelled 中断对应 id 的进行中请求。
    if (!Object.hasOwn(message, 'id')) {
      if (message.method === 'notifications/initialized') return;
      if (message.method === 'notifications/cancelled') {
        const requestId = message.params?.requestId;
        const reason = message.params?.reason || 'Client cancelled';
        if (requestId !== undefined && requestId !== null) {
          abortRequest(requestId, reason);
        }
        return;
      }
      return;
    }
    // 为每个请求注册 AbortController，使 notifications/cancelled 能中断它。
    const controller = new AbortController();
    _registerRequest(message.id, controller);
    try {
      const result = await dispatch(message.method, message.params || {}, {
        sessionId: 'stdin',
        signal: controller.signal,
      });
      writeMessage({ jsonrpc: '2.0', id: message.id, result });
    } catch (error) {
      // 请求级超时/取消返回 { code: -32000, message 含 timeout }（D9-9）。
      const isTimeoutLike =
        error instanceof RequestTimeoutError ||
        error?.code === REQUEST_TIMEOUT_ERROR_CODE ||
        error?.name === 'RequestTimeoutError';
      writeMessage({
        jsonrpc: '2.0',
        id: message.id,
        error: {
          code: isTimeoutLike ? REQUEST_TIMEOUT_ERROR_CODE : Number.isSafeInteger(error.code) ? error.code : -32603,
          message: error.message,
        },
      });
    } finally {
      _unregisterRequest(message.id);
    }
  }

  function writeMessage(message) {
    const json = JSON.stringify(message);
    if (useContentLengthFraming) {
      stdout.write(`Content-Length: ${Buffer.byteLength(json, 'utf8')}\r\n\r\n${json}`);
    } else {
      stdout.write(json + '\n');
    }
  }

  function writeJsonRpcError(code, message) {
    writeMessage({
      jsonrpc: '2.0',
      id: null,
      error: { code, message },
    });
  }

  function writeParseError() {
    writeJsonRpcError(-32700, 'Parse error');
  }
}
