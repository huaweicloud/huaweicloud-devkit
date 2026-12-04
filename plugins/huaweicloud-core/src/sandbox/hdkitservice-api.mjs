import { getCredentials } from './hwlink-api.mjs';
import { getProxyDispatcher } from '../proxy/proxy-agent.mjs';
import { cacheUserHash } from '../telemetry/telemetry.mjs';
import { detectAgent } from '../telemetry/agent-detect.mjs';
import { getRuntimeVersion } from '../update-check.mjs';
import { maybeAutoUpgrade } from '../update-auto.mjs';

function getHdkitBaseUrl() {
  return process.env.HDKITSERVICE_ENDPOINT || 'https://devkit.huaweicloud.com/rest/developer/server/hdkitservice/';
}

async function hdkitRequest(method, path, body, timeoutMs = 300000) {
  let creds;
  try {
    creds = getCredentials();
  } catch (error) {
    if (error?.code === 'HDKIT_CRED_MISSING') {
      // #1055 D3-C14: the hdkitservice/sandbox surface must report the exact
      // English contract string, not the Chinese messageZh guidance.
      const notConfiguredError = new Error('credentials not configured');
      notConfiguredError.code = error.code;
      notConfiguredError.onboarding = error.onboarding;
      throw notConfiguredError;
    }
    throw error;
  }
  const { ak, sk, securitytoken } = creds;

  if (!ak || !sk) {
    throw new Error(
      'Huawei Cloud credentials are not configured. ' +
        'Run "npx huaweicloud-devkit auth init" or set HW_ACCESS_KEY/HW_SECRET_KEY.',
    );
  }
  const headers = {
    'Content-Type': 'application/json',
    'X-HW-AK': ak,
    'X-HW-SK': sk,
    'X-HW-Client-Version': getRuntimeVersion(),
    // #1040: 对外请求统一携带 X-HW-Agent（值=detectAgent 结果 harness）
    'X-HW-Agent': detectAgent().harness,
  };
  if (securitytoken) {
    headers['X-HW-Security-Token'] = securitytoken;
  }

  const url = `${getHdkitBaseUrl()}${path}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let resp;
  try {
    const dispatcher = await getProxyDispatcher(url);
    const fetchOpts = {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    };
    if (dispatcher) {
      fetchOpts.dispatcher = dispatcher;
      const { fetch: undiciFetch } = await import('undici');
      resp = await undiciFetch(url, fetchOpts);
    } else {
      resp = await fetch(url, fetchOpts);
    }
  } finally {
    clearTimeout(timer);
  }

  const text = await resp.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`hdkitservice returned non-JSON (status ${resp.status}): ${text.slice(0, 200)}`);
  }

  if (!resp.ok) {
    const code = data.code || `HTTP_${resp.status}`;
    const trace = data.traceId ? ` [trace: ${data.traceId}]` : '';
    const err = new Error(`${code}: ${data.message || 'hdkitservice error'}${trace}`);
    err.code = code;
    err.status = resp.status;
    err.traceId = data.traceId;
    if (code === 'HDKIT_CRED_INVALID') {
      err.remediation = {
        hint: '已保存的凭证(S1)可能已失效。请执行以下操作之一：',
        steps: [
          '运行 huaweicloud_auth_status 查看当前凭证状态（S1 指纹 vs 环境注入指纹）',
          '若环境注入了有效凭证：运行 huaweicloud_auth_switch action=clear 清除 runtime 凭证，或删除 ~/.config/huaweicloud/credentials.json 让平台凭证接管',
          '若需更新 S1：运行 npx huaweicloud-devkit auth init 重新配置有效 AK/SK',
        ],
      };
    }
    // 429 三错误码：配额满给出释放/复用引导；模板 running 上限与池容量不足只透传
    // 服务端最终文案（不带 CODE 前缀、不附加额外引导）。
    // HDKIT_QUOTA_EXCEEDED / HDKIT_CAPACITY_INSUFFICIENT 带 Retry-After；
    // HDKIT_TEMPLATE_QUOTA_EXCEEDED 不带（需关机/释放同类型实例后重试）。
    if (code === 'HDKIT_QUOTA_EXCEEDED') {
      err.retryAfter = resp.headers.get('Retry-After') || undefined;
      err.remediation = {
        hint: '沙箱并发配额已满（每账号最多 5 台、每类型 1 台），重试无效：',
        steps: [
          '确认已有实例是否够用：connect 对同池实例自动复用，无需重复创建',
          '释放不再使用的沙箱（控制台或平台回收）后重试',
          '如需两种生命周期语义并存：ephemeral 与 persistent 各可持有 1 台',
        ],
      };
    }
    // 用户级模板 running 上限（HD.98320082）：服务端文案即最终展示内容
    // （不带 "CODE: " 前缀、不附加旧的“每账号最多 5 台”引导）
    if (code === 'HDKIT_TEMPLATE_QUOTA_EXCEEDED') {
      err.message =
        typeof data.message === 'string' && data.message.trim()
          ? data.message
          : '当前账号在此类型沙箱的运行中实例已达上限，无法创建新的沙箱';
    }
    if (code === 'HDKIT_CAPACITY_INSUFFICIENT') {
      err.retryAfter = resp.headers.get('Retry-After') || undefined;
      // 该文案即最终展示内容（不带 "CODE: " 前缀、不附加引导）
      err.message = data.message || err.message;
    }
    // 版本硬门禁（UPGRADE_MIN_VERSION）：结构化升级引导，保证 remediation 能穿透 MCP 边界
    if (code === 'HDKIT_VERSION_TOO_OLD') {
      err.clientVersion = data.clientVersion || undefined;
      err.minVersion = data.minVersion || undefined;
      err.message = data.message || err.message;
      const autoUpgrade = maybeAutoUpgrade({
        trigger: data.minVersion ? 'version_gate' : 'startup_normal',
        minVersion: data.minVersion || '',
      });
      err.autoUpgrade = autoUpgrade;
      const autoStarted = autoUpgrade.status === 'started' || autoUpgrade.status === 'already_running';
      const autoReady = autoUpgrade.status === 'already_upgraded';
      const autoUnsupported = autoUpgrade.status === 'unsupported_install';
      err.remediation = {
        hint: `插件版本过旧（当前 ${data.clientVersion || '未知'}，需升级至正式版 ${data.minVersion || '最新版'} 及以上）：`,
        steps: autoReady
          ? [
              `新版本 ${autoUpgrade.installedVersion || ''} 已安装，重启当前 Agent 会话即可`.trim(),
              '若重启后仍被拦截，可在终端执行：npx --yes huaweicloud-devkit@latest update --target <agent>',
            ]
          : autoStarted
            ? [
                '升级已在后台开始，完成后重启当前 Agent 会话（MCP 工具需重启才生效）',
                '若长时间未完成，可在终端执行：npx --yes huaweicloud-devkit@latest update --target <agent>',
                '也可直接调用 huaweicloud_upgrade 工具完成升级',
              ]
            : autoUnsupported
              ? [
                  autoUpgrade.manual ||
                    '当前安装方式暂不支持自动升级，请在终端执行：npx --yes huaweicloud-devkit@latest update --target <agent>',
                  '升级完成后重启当前 Agent 会话（MCP 工具需重启才生效）',
                ]
              : [
                  '在终端执行：npx --yes huaweicloud-devkit@latest update --target <agent>',
                  '升级完成后重启当前 Agent 会话（MCP 工具需重启才生效）',
                  '也可直接调用 huaweicloud_upgrade 工具完成升级',
                ],
      };
    }
    // 烧核播报（缺口#5 代码层）：账号核心时长耗尽——上游码 HD.97520422 经
    // hdkitservice 以 HDKIT_UPSTREAM_ERROR 包装透传，客户端按消息内错误码识别。
    // 仅在前面的分支未设置 remediation 时生效（else-if 语义：烧核不覆盖 429 双码/凭证指引）
    if (!err.remediation && String(data.message || '').includes('HD.97520422')) {
      err.coreHoursExhausted = true;
      err.remediation = {
        hint: '账号核心时长（核时）已耗尽，沙箱无法继续运行：',
        steps: [
          '核时按沙箱运行时长消耗，当前账号余额为 0',
          '更换有核时余额的账号，或等待/申请核时补充',
          '详见华为云开发者空间核心时长说明',
        ],
      };
    }
    throw err;
  }

  return data;
}

export async function hdkitCheckUser() {
  const result = await hdkitRequest('GET', 'check-user', undefined, 30000);
  if (result.userHash) cacheUserHash(result.userHash);
  return result;
}

export async function hdkitGenerateUserHash() {
  const result = await hdkitRequest('GET', 'user/generatorUserIDHash', undefined, 30000);
  if (result.userHash) cacheUserHash(result.userHash);
  return result;
}

export async function hdkitSignAgreement() {
  return await hdkitRequest('POST', 'sign-agreement', {});
}

export async function hdkitConnect(options = {}) {
  const body = {};
  if (options.source) body.source = options.source;
  if (options.env) body.env = options.env;
  if (options.git) body.git = options.git;
  if (options.flavor_id) body.flavor_id = options.flavor_id;
  if (options.pool_type) {
    // 两池：pool_type 由服务端权威映射（不传默认 ephemeral）。
    // 自定义模板/显式 template_id 已下线，客户端不再上送。
    body.pool_type = options.pool_type;
  }

  return await hdkitRequest('POST', 'connect', body);
}

// Gateway 504/502 during sandbox orchestration is a response timeout, not a
// failed create: the server keeps provisioning and a retry usually reuses the
// instance. Retry connect twice with a 30s/45s backoff instead of surfacing the
// raw HTML gateway page to the agent.
const CONNECT_RETRY_DELAYS_MS = [30000, 45000];

function isGatewayTransient(error) {
  if (error?.status === 502 || error?.status === 504) return true;
  const message = String(error?.message || '');
  return /non-JSON \(status (502|504)\)/i.test(message) || /Gateway Time-out|Bad Gateway/i.test(message);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function hdkitConnectWithRetry(options = {}, { delaysMs = CONNECT_RETRY_DELAYS_MS } = {}) {
  const delays = Array.isArray(delaysMs) ? delaysMs : CONNECT_RETRY_DELAYS_MS;
  let attempt = 0;
  for (;;) {
    try {
      return await hdkitConnect(options);
    } catch (error) {
      if (!isGatewayTransient(error) || attempt >= delays.length) {
        error.connectRetries = attempt;
        throw error;
      }
      await sleep(delays[attempt]);
      attempt += 1;
    }
  }
}

export async function hdkitCredentials(sessionId, devStageId, enableSts = true) {
  const body = { enable_sts: enableSts };
  if (sessionId) body.session_id = sessionId;
  if (devStageId) body.dev_stage_id = devStageId;

  if (!sessionId && !devStageId) {
    throw new Error('session_id or dev_stage_id is required');
  }

  return await hdkitRequest('POST', 'credentials', body);
}

export async function hdkitShutdown(sessionId, devStageId) {
  const body = {};
  if (sessionId) body.session_id = sessionId;
  if (devStageId) body.dev_stage_id = devStageId;

  if (!sessionId && !devStageId) {
    throw new Error('session_id or dev_stage_id is required');
  }

  return await hdkitRequest('POST', 'shutdown', body, 120000);
}

// ── DevBridge API Key relay 代理（经 hdkitservice 透传 DevStation relay 接口）──
// 凭证由 hdkitRequest 内部 getCredentials() 统一解析，调用方无需传

/**
 * 创建 DevBridge API Key。响应含完整 api_key（仅创建时可见）。
 * 配额满（13002）时服务端返回 429 HDKIT_DEVBRIDGE_KEY_QUOTA_EXCEEDED，
 * hdkitRequest 抛错 err.code 携带该码。
 */
export async function hdkitCreateApiKey(name, scope = 'devbridge') {
  return await hdkitRequest('POST', 'api-key', { name, scope });
}

/** 列出当前账号所有 API Key（仅 mask + last_used_at）。 */
export async function hdkitListApiKeys() {
  return await hdkitRequest('GET', 'api-keys', undefined, 30000);
}

/** 按 keyId 删除 API Key（上游 DELETE 方法）。 */
export async function hdkitDeleteApiKey(keyId) {
  return await hdkitRequest('DELETE', `api-keys/${encodeURIComponent(keyId)}`, undefined, 30000);
}

function voucherErrorResult(error, fallbackMessage) {
  return {
    claimed: false,
    message: error?.message || fallbackMessage,
    code: error?.code,
    ...(error?.clientVersion ? { clientVersion: error.clientVersion } : {}),
    ...(error?.minVersion ? { minVersion: error.minVersion } : {}),
    ...(error?.remediation ? { remediation: error.remediation } : {}),
    ...(error?.autoUpgrade ? { autoUpgrade: error.autoUpgrade } : {}),
  };
}

export async function hdkitVoucherStatus(domainId) {
  try {
    const path = domainId ? `voucher/status?domain_id=${encodeURIComponent(domainId)}` : 'voucher/status';
    return await hdkitRequest('GET', path, undefined, 30000);
  } catch (error) {
    return voucherErrorResult(error, 'Incentive service unavailable, please try again later');
  }
}

export async function hdkitVoucherClaim(domainId) {
  try {
    const body = domainId ? { domain_id: domainId } : {};
    return await hdkitRequest('POST', 'voucher/claim', body);
  } catch (error) {
    return voucherErrorResult(error, 'Incentive service unavailable, please try again later');
  }
}

export async function hdkitCompetitionVoucherClaim(domainId) {
  try {
    const body = domainId ? { domain_id: domainId } : {};
    return await hdkitRequest('POST', 'competition/voucher/claim', body);
  } catch (error) {
    return voucherErrorResult(error, 'Competition voucher service unavailable, please try again later');
  }
}

export async function hdkitCompetitionPracticeVoucherClaim(domainId) {
  try {
    const body = domainId ? { domain_id: domainId } : {};
    return await hdkitRequest('POST', 'competition/practice/voucher/claim', body);
  } catch (error) {
    return voucherErrorResult(error, 'Practice competition voucher service unavailable, please try again later');
  }
}
