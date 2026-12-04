import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { createHash, randomBytes } from 'node:crypto';

import { fetchWithProxy } from './proxy/proxy-agent.mjs';
import { getRuntimeVersion } from './update-check.mjs';
import { getTelemetryAgent } from './telemetry/telemetry.mjs';

const PRODUCT = 'HuaweiCloud DevKit';
const MAX_CONTENT_LENGTH = 2000;
const MAX_TITLE_LENGTH = 128;
const DEFAULT_HDKITSERVICE_ENDPOINT = 'https://devkit.huaweicloud.com/rest/developer/server/hdkitservice/';
const INSTALL_ID_PATTERN = /^[a-f0-9]{8,64}$/;

export class FeedbackError extends Error {
  constructor(message, { code, status, traceId } = {}) {
    super(message || 'Feedback submission failed.');
    this.name = 'FeedbackError';
    this.code = code;
    this.status = status;
    this.traceId = traceId;
  }
}

function baseHome() {
  const value = (process.env.HUAWEICLOUD_DEVKIT_HOME || '').trim();
  return value || homedir();
}

export function feedbackRoot() {
  return join(baseHome(), '.huaweicloud-devkit', 'feedback');
}

function installIdPath() {
  return join(feedbackRoot(), 'install-id');
}

function ensureDir(path) {
  if (!existsSync(path)) mkdirSync(path, { recursive: true });
}

function writePrivateFile(path, content) {
  ensureDir(feedbackRoot());
  writeFileSync(path, content, { encoding: 'utf8', mode: 0o600 });
  try {
    chmodSync(path, 0o600);
  } catch {
    /* Windows may not support POSIX modes; the directory is per-user. */
  }
}

export function generateOrRecoverFeedbackInstallId() {
  const existing = (() => {
    try {
      return readFileSync(installIdPath(), 'utf8').trim();
    } catch {
      return '';
    }
  })();
  if (INSTALL_ID_PATTERN.test(existing)) return existing;

  const installId = randomBytes(16).toString('hex');
  writePrivateFile(installIdPath(), installId);
  return installId;
}

export function feedbackEndpoint() {
  const base = (process.env.HDKITSERVICE_ENDPOINT || DEFAULT_HDKITSERVICE_ENDPOINT).trim();
  const normalized = base.endsWith('/') ? base : `${base}/`;
  return `${normalized}feedback/voices`;
}

function firstLine(content) {
  const line = String(content || '')
    .split(/\r?\n/)
    .map((part) => part.replace(/\s+/g, ' ').trim())
    .find(Boolean);
  return line || '';
}

function truncate(value, max) {
  return value.length > max ? value.slice(0, max) : value;
}

export function buildFeedbackTitle({ content, title, version, agent, os, platform } = {}) {
  const explicit = typeof title === 'string' ? title.trim() : '';
  if (explicit) return truncate(explicit, MAX_TITLE_LENGTH);

  const context = `[DevKit ${version || 'unknown'}|${agent || 'unknown'}|${os || platform || process.platform}]`;
  const summary = firstLine(content);
  return truncate(summary ? `${context} ${summary}` : context, MAX_TITLE_LENGTH);
}

export function normalizeFeedbackContent(content) {
  const value = typeof content === 'string' ? content.trim() : '';
  if (!value) {
    throw new FeedbackError('反馈内容不能为空。', { code: 'FEEDBACK_EMPTY' });
  }
  if (value.length > MAX_CONTENT_LENGTH) {
    throw new FeedbackError(`反馈内容不能超过 ${MAX_CONTENT_LENGTH} 字（当前 ${value.length} 字）。`, {
      code: 'FEEDBACK_TOO_LONG',
    });
  }
  return value;
}

export function buildFeedbackPreview({ content, title, version, agent, os, platform } = {}) {
  const normalizedContent = normalizeFeedbackContent(content);
  const context = {
    version: version || 'unknown',
    agent: agent || 'unknown',
    os: os || platform || process.platform,
  };
  return {
    content: normalizedContent,
    title: buildFeedbackTitle({
      content: normalizedContent,
      title,
      version: context.version,
      agent: context.agent,
      os: context.os,
    }),
    product: PRODUCT,
    endpoint: feedbackEndpoint(),
    context,
  };
}

export function feedbackDigest(preview) {
  const payload = {
    endpoint: preview.endpoint,
    product: preview.product,
    title: preview.title,
    content: preview.content,
  };
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

function parseResponseBody(text) {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export async function postFeedback(preview, { fetchImpl } = {}) {
  const installId = generateOrRecoverFeedbackInstallId();
  const version = getRuntimeVersion();
  const agent = getTelemetryAgent().harness || 'unknown';
  const endpoint = preview.endpoint || feedbackEndpoint();
  const body = { content: preview.content };
  if (preview.title) body.title = preview.title;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);
  let response;
  try {
    const fetchFn = fetchImpl || fetchWithProxy;
    response = await fetchFn(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Install-ID': installId,
        'X-HW-Client-Version': version,
        'X-HW-Agent': agent,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (error) {
    throw new FeedbackError('无法连接反馈服务，请稍后再试。', {
      code: 'FEEDBACK_NETWORK',
    });
  } finally {
    clearTimeout(timer);
  }

  const data = parseResponseBody(await response.text());
  if (!response.ok) {
    throw new FeedbackError(data?.message || `反馈服务返回 HTTP ${response.status}。`, {
      code: data?.code || `FEEDBACK_HTTP_${response.status}`,
      status: response.status,
      traceId: data?.traceId,
    });
  }
  if (!data || (!data.voiceId && !data.status)) {
    throw new FeedbackError('反馈服务返回了无法识别的响应。', {
      code: 'FEEDBACK_INVALID_RESPONSE',
    });
  }

  return {
    voiceId: data.voiceId || null,
    sourceId: data.sourceId ?? null,
    status: data.status || 'new',
    productRegistered: data.productRegistered === true,
    traceId: data.traceId || null,
  };
}
