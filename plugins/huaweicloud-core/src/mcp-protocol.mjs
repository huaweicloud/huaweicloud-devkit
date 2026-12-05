import { TOOL_DEFINITIONS, callTool, runVersionCheck } from './tools.mjs';
import { peekCachedUpdateInfo, applyUpdateHint, getRuntimeVersion } from './update-check.mjs';
import { getAutoUpgradeNotice } from './update-auto.mjs';
import { initTelemetry, flushEvents } from './telemetry/telemetry.mjs';
import { detectAgent } from './telemetry/agent-detect.mjs';

// #1014 P0: 领券类工具同步上报——callTool 完毕后 await flushEvents()，
// 防止进程提前退出导致领券遥测丢失。
const P0_SYNC_FLUSH_TOOLS = new Set([
  'huaweicloud_voucher_claim',
  'huaweicloud_competition_voucher_claim',
  'huaweicloud_competition_practice_voucher_claim',
]);

const pkgVersion = getRuntimeVersion();

// Upper bound for the KooCLI probe embedded in the `initialize` response.
// Comfortably above a healthy `hcloud version` (<1 s) and below any budget a
// client would notice on a handshake.
const INITIALIZE_PROBE_TIMEOUT_MS = 1500;

// 会话内首个非 check/upgrade 工具调用附加 _updateInfo，只消费一次。
// 按会话隔离：同进程内不同会话(A/B)各自首次提示；stdio 用固定 'stdin'。
const consumedBySession = new Map();
export function _decorateResult(sessionId, name, result) {
  if (consumedBySession.get(sessionId)) return result;
  try {
    const hint = peekCachedUpdateInfo();
    const notice =
      name === 'huaweicloud_check_update' || name === 'huaweicloud_upgrade' ? null : getAutoUpgradeNotice();
    if (!hint && !notice) return result;
    let decorated = hint ? applyUpdateHint(result, name, hint) : result;
    if (notice && decorated && typeof decorated === 'object' && !Array.isArray(decorated)) {
      decorated = {
        ...decorated,
        _updateInfo: { ...(decorated._updateInfo || {}), autoUpgrade: notice },
      };
    }
    if (decorated !== result) consumedBySession.set(sessionId, true);
    return decorated;
  } catch {
    return result; // 兜底装饰失败绝不影响工具调用
  }
}
export function _resetHintConsumption() {
  consumedBySession.clear();
}
export function _isHintConsumed(sessionId) {
  return Boolean(consumedBySession.get(sessionId));
}

export async function dispatch(method, params, opts = {}) {
  const sessionId = opts?.sessionId || 'default';
  if (method === 'initialize') {
    const ci = params.clientInfo || {};

    try {
      const { hdkitGenerateUserHash } = await import('./sandbox/hdkitservice-api.mjs');
      await Promise.race([
        hdkitGenerateUserHash(),
        new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 3000)),
      ]);
    } catch {}

    const agent = detectAgent(ci);
    initTelemetry({ harness: agent.harness, version: agent.version });

    // #1158 D9-12: the initialize handshake runs the KooCLI version check so a
    // session learns about a missing/mismatched CLI up front (the tool catalog
    // alone never probes it). Best-effort: a probe failure must not block the
    // handshake, and only the version facts ride the response — never output.
    //
    // The probe is spawnSync, so try/catch alone cannot keep the handshake
    // bounded: an installed-but-stuck hcloud (privacy prompt, hung wrapper)
    // would otherwise hold the first response for the 5 s default. The shorter
    // budget keeps `initialize` latency bounded; a real `hcloud version` answers
    // in well under 1 s, and a slow answer only costs the version facts.
    let kooCli = null;
    try {
      kooCli = await runVersionCheck({ timeoutMs: INITIALIZE_PROBE_TIMEOUT_MS });
    } catch {}

    return {
      protocolVersion: params.protocolVersion || '2024-11-05',
      capabilities: {
        tools: {},
      },
      serverInfo: {
        name: 'huaweicloud-devkit',
        version: pkgVersion,
        ...(kooCli
          ? {
              kooCli: {
                installed: kooCli.installed,
                status: kooCli.status,
                installedVersion: kooCli.installedVersion,
                requiredVersion: kooCli.kooCliVersion,
                versionMismatch: kooCli.versionMismatch,
              },
            }
          : {}),
      },
    };
  }

  if (method === 'tools/list') {
    return { tools: TOOL_DEFINITIONS };
  }

  if (method === 'tools/call') {
    const tool = TOOL_DEFINITIONS.find((t) => t.name === params.name);
    if (!tool) {
      // JSON-RPC 2.0: an unknown tool name is a client-side parameter error,
      // not a server fault (#704 D9-2).
      const unknownToolError = new Error(`Unknown tool: ${params.name}`);
      unknownToolError.code = -32602;
      throw unknownToolError;
    }
    const missing = (tool.inputSchema?.required || []).filter(
      (key) => !params.arguments || !Object.hasOwn(params.arguments, key),
    );
    if (missing.length > 0) {
      const invalidParamsError = new Error(
        `Invalid params: missing required field(s) ${missing.map((key) => JSON.stringify(key)).join(', ')} for tool "${params.name}".`,
      );
      invalidParamsError.code = -32602;
      throw invalidParamsError;
    }
    const result = await callTool(params.name, params.arguments || {});
    if (P0_SYNC_FLUSH_TOOLS.has(params.name)) {
      await flushEvents().catch(() => {});
    }
    const decorated = _decorateResult(sessionId, params.name, result);
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(decorated, null, 2),
        },
      ],
      isError: false,
    };
  }

  if (method === 'resources/list') {
    return { resources: [] };
  }

  // JSON-RPC 2.0: unknown methods must surface as -32601 (Method not found),
  // not the generic -32603 internal error (#650 D9-2).
  const methodError = new Error(`Method not found: ${method}`);
  methodError.code = -32601;
  throw methodError;
}
