import { stdin as processStdin, stdout as processStdout } from 'node:process';
import { platform } from 'node:os';
import type { Transport, TransportSendOptions } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';

import {
  runInitializeSideEffects,
  normalizeToolCallParams,
  markSessionInitialized,
  clearSessionInitialized,
  sessionLifecycleError,
  validateToolsListParams,
} from './mcp-protocol.ts';
import { detectAgent } from './telemetry/agent-detect.ts';
import { spoolTelemetryEvents } from './telemetry/telemetry.ts';
import { traceOutboundDisclosure } from './lib/call-trace.ts';

// One stdio process carries exactly one client session.
const STDIO_SESSION_ID = 'stdin';

type JsonRpcRequest = { id?: unknown; method?: string; params?: unknown };
type JsonRpcResponse = {
  jsonrpc: '2.0';
  id: unknown;
  result?: unknown;
  error?: { code: number; message: string };
};

// The stream surface this transport actually consumes: 'close'/'end'/'data'
// on the input, 'close' + write() on the output. Structural (the
// @types/node stream interfaces), so tests inject a PassThrough pair while
// production passes the real process streams — binding the REAL streams
// under a test harness corrupts the harness's own stream state (the
// resumed 'data' listener holds the child's loop open against the runner's
// held pipe; teardown 'close' events fire exit paths mid-harness).
export interface StdioTransportStreams {
  stdin: NodeJS.ReadableStream;
  stdout: NodeJS.WritableStream;
}

interface StdioTransportOptions {
  initializeSideEffects?: typeof runInitializeSideEffects;
  streams?: Partial<StdioTransportStreams>;
}

// LSP-style Content-Length frames and newline-delimited JSON on the same
// stream. The response framing echoes the client's: framed requests get
// framed responses, line requests get newline responses. Release smoke
// gates and the Hermes-on-Windows manual workaround both speak
// Content-Length, which the SDK StdioServerTransport does not.
export class DevkitStdioTransport implements Transport {
  onmessage?: (_message: JSONRPCMessage) => void;
  onerror?: (_error: Error) => void;
  onclose?: () => void;

  private buffer = Buffer.alloc(0);
  private useContentLengthFraming = true;
  private closed = false;
  // Frames decoded from one read can arrive back-to-back (a client pipelines
  // initialize and its first request in one write). handleMessage awaits the
  // best-effort initialize side effects before forwarding initialize to the
  // SDK, so chain message handling to keep wire order: the SDK must see
  // initialize before any request that arrived behind it.
  private messageQueue: Promise<void> = Promise.resolve();
  // #1158 D9-12: the lifecycle unlock waits for the SDK's initialize
  // result. A malformed initialize (SDK answers with an error) must not
  // open the session, and frames pipelined behind a valid handshake wait
  // until its result is on the wire so they observe the unlocked state.
  private pendingInitialize: {
    id: unknown;
    settled: boolean;
    resolve: () => void;
    timer: NodeJS.Timeout;
  } | null = null;

  // Keep the event loop alive after stdin is closed (Windows Hermes
  // workaround). Node exits when no active handles remain; the stdin 'data'
  // listener is the only handle. On Windows, Hermes may close the stdin pipe
  // after the initial handshake, causing the process to exit silently
  // (exit 0). For Hermes on Windows: arm a keepalive timer on stdin close
  // and only shut down when stdout also closes. For every other agent,
  // stdin close is the shutdown signal — exit cleanly so the host does not
  // see CLOSE_TIMEOUT.
  //
  // Close semantics vs the SDK lifecycle: Protocol.connect wraps onclose and
  // aborts in-flight handlers when it fires. Arming the keepalive must NOT
  // propagate onclose (that would tear the server down while Hermes still
  // expects it alive), and the non-Hermes exit path bypasses onclose by
  // design — process.exit(0) is the whole point. Only stdout close runs the
  // real onclose/cleanup path.
  private readonly needsKeepalive = detectAgent().harness === 'hermes' && platform() === 'win32';
  private keepAlive: NodeJS.Timeout | null = null;
  private readonly options: StdioTransportOptions;
  private readonly stdin: NodeJS.ReadableStream;
  private readonly stdout: NodeJS.WritableStream;

  constructor(options: StdioTransportOptions = {}) {
    this.options = options;
    this.stdin = options.streams?.stdin ?? processStdin;
    this.stdout = options.streams?.stdout ?? processStdout;
  }

  async start(): Promise<void> {
    this.stdin.on('close', () => this.onStdinClose());
    this.stdin.on('end', () => this.onStdinClose());
    this.stdout.on('close', () => this.onStdoutClose());
    this.stdin.on('data', (chunk) => {
      this.buffer = Buffer.concat([this.buffer, chunk]);
      this.readFrames();
    });
  }

  async send(message: JSONRPCMessage, _options?: TransportSendOptions): Promise<void> {
    if (this.closed) return;
    const outbound = message as unknown as { id?: unknown; method?: unknown; result?: unknown; error?: unknown };
    if (outbound.method === undefined && this.pendingInitialize && outbound.id === this.pendingInitialize.id) {
      this.settleInitialize(outbound.error === undefined && outbound.result !== undefined);
    }
    // Outbound-wire disclosure tracing (see lib/call-trace.ts contract):
    // the initialize result's instructions, tools/list results, and
    // tools/list_changed notifications.
    traceOutboundDisclosure(message);
    const json = JSON.stringify(message);
    if (this.useContentLengthFraming) {
      this.stdout.write(`Content-Length: ${Buffer.byteLength(json, 'utf8')}\r\n\r\n${json}`);
    } else {
      this.stdout.write(json + '\n');
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (this.pendingInitialize) this.settleInitialize(false);
    clearSessionInitialized(STDIO_SESSION_ID);
    if (this.keepAlive) {
      clearInterval(this.keepAlive);
      this.keepAlive = null;
    }
    this.onclose?.();
  }

  private onStdinClose(): void {
    if (this.keepAlive) return;
    if (this.needsKeepalive) {
      this.keepAlive = setInterval(() => {}, 60000);
    } else {
      // The unflushed telemetry queue hands over to the exit spool
      // synchronously here — process.exit runs no further event-loop
      // turns, so no async flush can live between the two calls. The next
      // boot ingests the spool (E4b; see spoolEventsForExit for the
      // bounded-loss analysis).
      spoolTelemetryEvents();
      process.exit(0);
    }
  }

  private onStdoutClose(): void {
    // Same handover on the natural-drain path: the queue is spooled AND
    // cleared, so the drain (a straggler flush round, a late timer tick)
    // finds an empty queue and cannot double-send the spooled lines.
    spoolTelemetryEvents();
    process.exitCode = 0;
    void this.close();
  }

  private readFrames(): void {
    while (true) {
      const headerEnd = this.buffer.indexOf('\r\n\r\n');
      if (headerEnd !== -1) {
        this.useContentLengthFraming = true;
        if (!this.parseContentLengthFrame(headerEnd)) return;
        continue;
      }

      // A frame header split across chunks: the buffer holds a prefix of the
      // Content-Length token but the terminator has not arrived. Wait for
      // more bytes; consuming the prefix as a JSON line would emit a
      // spurious -32700, flip framing to newline mode, and desync the
      // stream permanently. No valid JSON line starts with this token.
      const headerPrefix = 'Content-Length:';
      const head = this.buffer.toString('latin1', 0, headerPrefix.length);
      if (head !== '' && headerPrefix.startsWith(head)) return;

      const lf = this.buffer.indexOf('\n');
      if (lf !== -1) {
        this.useContentLengthFraming = false;
        const line = this.buffer.subarray(0, lf).toString('utf8').trim();
        this.buffer = this.buffer.subarray(lf + 1);
        if (line) {
          try {
            this.enqueueMessage(JSON.parse(line));
          } catch {
            this.writeParseError();
          }
        }
        continue;
      }

      return;
    }
  }

  private parseContentLengthFrame(headerEnd: number): boolean {
    const header = this.buffer.subarray(0, headerEnd).toString('utf8');
    const match = header.match(/Content-Length:\s*(\d+)/i);
    if (!match) {
      this.buffer = Buffer.alloc(0);
      return true;
    }
    const length = Number(match[1]);
    const bodyStart = headerEnd + 4;
    const bodyEnd = bodyStart + length;
    if (this.buffer.length < bodyEnd) return false;
    const body = this.buffer.subarray(bodyStart, bodyEnd).toString('utf8');
    this.buffer = this.buffer.subarray(bodyEnd);
    try {
      this.enqueueMessage(JSON.parse(body));
    } catch {
      this.writeParseError();
    }
    return true;
  }

  private enqueueMessage(raw: unknown): void {
    this.messageQueue = this.messageQueue
      .then(() => this.handleMessage(raw))
      .catch(() => {
        // handleMessage's own paths answer protocol errors; an unexpected
        // failure must not stall the queue for the frames behind it.
      });
  }

  private async handleMessage(raw: unknown): Promise<void> {
    // Valid JSON that is not an object (null / array / string) is an invalid
    // request per JSON-RPC 2.0 — reply -32600 rather than silently dropping it.
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      this.writeJsonRpcError(-32600, 'Invalid Request');
      return;
    }
    const message = raw as JsonRpcRequest;

    if (message.method === 'initialize') {
      // #1158 D9-12: best-effort side effects run before forwarding the
      // handshake (pipelined clients need wire order), while the session
      // unlocks only when the SDK writes a successful initialize result.
      try {
        await (this.options.initializeSideEffects ?? runInitializeSideEffects)(message.params);
      } catch {
        // best-effort: initialize side effects must not fail the handshake
      }
    }

    if (!Object.hasOwn(message, 'id')) {
      // Notifications (incl. notifications/initialized) carry no response.
      if (message.method && message.method.startsWith('notifications/')) {
        this.onmessage?.(raw as JSONRPCMessage);
      }
      return;
    }

    // An id-bearing message without a method is either a RESPONSE to a
    // server-initiated request (the elicitation form we raise during a tool
    // call) or a malformed request. A response carries result or error and
    // must reach the SDK, which correlates it by id; without this branch the
    // form answer was answered with -32601 and the server waited out its
    // request timeout (measured: every elicitation round-trip hung on the
    // real stdio face while the in-memory transport worked). A message with
    // neither result nor error is still the malformed shape: reply -32601
    // echoing the id so the failure is correlatable, matching the legacy
    // behavior.
    if (typeof message.method !== 'string' || !message.method) {
      if (Object.hasOwn(message, 'result') || Object.hasOwn(message, 'error')) {
        this.onmessage?.(raw as JSONRPCMessage);
        return;
      }
      this.writeJsonRpcError(-32601, 'Method not found: undefined', message.id);
      return;
    }

    // #1158 D9-12: no business request before `initialize` — the lifecycle
    // answer is -32002, never a silent tool enumeration.
    const lifecycle = sessionLifecycleError(message.method, STDIO_SESSION_ID);
    if (lifecycle) {
      this.writeJsonRpcError(lifecycle.code, lifecycle.message, message.id);
      return;
    }

    // #817 D9-2: an invalid tools/list params shape would reach the SDK's
    // validation and surface as -32603; answer -32602 at the boundary.
    const invalidListParams = validateToolsListParams(raw as JSONRPCMessage);
    if (invalidListParams) {
      this.writeJsonRpcError(invalidListParams.code, invalidListParams.message, message.id);
      return;
    }

    // Register the response wait BEFORE handing the request to the SDK so a
    // synchronous reply cannot miss it; awaiting after onmessage keeps the
    // handshake before any pipelined business request in the queue.
    const initializeResponse =
      message.method === 'initialize' && Object.hasOwn(message, 'id') ? this.awaitInitializeResponse(message.id) : null;
    this.onmessage?.(normalizeToolCallParams(raw as JSONRPCMessage));
    if (initializeResponse) await initializeResponse;
  }

  private awaitInitializeResponse(id: unknown): Promise<void> {
    return new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        // The SDK never answered the handshake request; do not unlock and
        // never stall the queue behind it.
        this.settleInitialize(false);
      }, 10_000);
      timer.unref?.();
      this.pendingInitialize = { id, settled: false, resolve, timer };
    });
  }

  private settleInitialize(success: boolean): void {
    const pending = this.pendingInitialize;
    if (!pending || pending.settled) return;
    pending.settled = true;
    clearTimeout(pending.timer);
    if (success) markSessionInitialized(STDIO_SESSION_ID);
    this.pendingInitialize = null;
    pending.resolve();
  }

  private writeMessage(message: JsonRpcResponse): void {
    void this.send(message as unknown as JSONRPCMessage);
  }

  private writeJsonRpcError(code: number, message: string, id: unknown = null): void {
    this.writeMessage({
      jsonrpc: '2.0',
      id,
      error: { code, message },
    });
  }

  private writeParseError(): void {
    this.writeJsonRpcError(-32700, 'Parse error');
  }
}
