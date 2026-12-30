import assert from 'node:assert/strict';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import test, { after, before } from 'node:test';

import { fixtureDir } from './fixture-dir.ts';

const home = fixtureDir('devkit-feedback-home-');
process.env.HUAWEICLOUD_DEVKIT_TELEMETRY = 'off';
process.env.HUAWEICLOUD_HOME = home;
process.env.HUAWEICLOUD_STATE_DIR = home;

const { callTool } = await import('../plugins/huaweicloud-core/src/tools.ts');
const { feedbackInstallIdPath } = await import('../plugins/huaweicloud-core/src/lib/feedback-state.ts');

interface ToolResult {
  [key: string]: unknown;
  status?: string;
  ok?: boolean;
  code?: string;
  outcome?: string;
  message?: string;
  confirmToken?: string;
  voiceId?: string;
  sourceId?: number;
  traceId?: string;
  preview?: Record<string, unknown>;
}

interface CapturedRequest {
  url: string | undefined;
  headers: IncomingHttpHeaders;
  body: string;
}

let server: ReturnType<typeof createServer>;
let failOnce = true;
const requests: CapturedRequest[] = [];

before(async () => {
  server = createServer((req, res) => {
    req.setEncoding('utf8');
    let body = '';
    req.on('data', (chunk: string) => {
      body += chunk;
    });
    req.on('end', () => {
      requests.push({ url: req.url, headers: req.headers, body });
      const parsed = body ? (JSON.parse(body) as Record<string, unknown>) : {};
      const content = String(parsed.content || '');
      if (content.includes('FAIL_ONCE') && failOnce) {
        failOnce = false;
        res.writeHead(503, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            code: 'HDKIT_FEEDBACK_UNAVAILABLE',
            message: 'upstream down',
            traceId: 'trace-fail',
          }),
        );
        return;
      }
      if (content.includes('RATE')) {
        res.writeHead(429, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ code: 'HDKIT_FEEDBACK_RATE_LIMITED', message: 'too many', traceId: 'trace-rate' }));
        return;
      }
      if (content.includes('SUSPENDED')) {
        res.writeHead(503, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            code: 'HDKIT_SERVICE_SUSPENDED',
            message: '因服务暂停维护，功能暂停使用，具体恢复时间以实际完成情况为准。',
            traceId: 'trace-maint',
          }),
        );
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          voiceId: 'VDBS202612030001',
          sourceId: 75412,
          status: 'new',
          productRegistered: true,
          traceId: 'trace-tool',
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  process.env.HDKITSERVICE_ENDPOINT = `http://127.0.0.1:${port}/`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

interface FeedbackArgs {
  content?: string;
  title?: string;
  confirmToken?: string;
  approvedByUser?: boolean;
}

async function call(args: FeedbackArgs): Promise<ToolResult> {
  return (await callTool('huaweicloud_submit_feedback', args)) as ToolResult;
}

async function submitApproved(content: string): Promise<ToolResult> {
  const preview = await call({ content });
  return call({ content, confirmToken: preview.confirmToken, approvedByUser: true });
}

test('first call returns a preview without sending anything', async () => {
  requests.length = 0;
  const result = await call({ content: '插件安装后没有提示' });

  assert.equal(result.status, 'needs_confirmation');
  assert.ok(result.confirmToken);
  assert.equal(requests.length, 0, 'the preview call must not reach the network');
  const preview = result.preview!;
  assert.equal(preview.target, 'VOD');
  assert.equal(preview.product, 'HuaweiCloud DevKit');
  assert.equal(preview.content, '插件安装后没有提示');
  assert.match(String(preview.title), /^\[DevKit /);
  assert.deepEqual(preview.notSent, ['账号', 'URL', '命令输出', '聊天记录']);
  assert.equal(preview.installIdNote, '本机安装标识仅用于限流');
  assert.equal('endpoint' in preview, false, 'the preview must not expose the relay endpoint');
});

test('the approval token store holds only the preview digest, never the body', async () => {
  requests.length = 0;
  const content = '仅用于隐私断言的内容';
  const result = await call({ content });
  const raw = readFileSync(join(home, 'approvals.json'), 'utf8');
  assert.ok(!raw.includes(content), 'feedback body must never reach approvals.json');
  const entries = JSON.parse(raw) as Record<string, { argsRedacted?: unknown }>;
  const entry = entries[String(result.confirmToken)];
  assert.ok(entry, 'the preview token must be stored');
  const redacted = entry.argsRedacted as string[];
  assert.equal(redacted.length, 1);
  assert.match(redacted[0]!, /^--feedback-digest=[a-f0-9]{64}$/);
  assert.equal(requests.length, 0);
});

test('submit requires explicit approval', async () => {
  requests.length = 0;
  const preview = await call({ content: '需要确认' });
  const result = await call({ content: '需要确认', confirmToken: preview.confirmToken });

  assert.equal(result.status, 'rejected');
  assert.equal(result.code, 'USER_APPROVAL_REQUIRED');
  assert.equal(requests.length, 0);
});

test('changing content after preview is rejected', async () => {
  requests.length = 0;
  const preview = await call({ content: '原始内容' });
  const result = await call({
    content: '修改后的内容',
    confirmToken: preview.confirmToken,
    approvedByUser: true,
  });

  assert.equal(result.status, 'rejected');
  assert.equal(result.code, 'FEEDBACK_PAYLOAD_MISMATCH');
  assert.equal(requests.length, 0);
});

test('approved submit sends once and the token is single-use', async () => {
  requests.length = 0;
  const content = '插件在 Windows 上没有提示';
  const preview = await call({ content });
  const result = await call({ content, confirmToken: preview.confirmToken, approvedByUser: true });

  assert.equal(result.ok, true);
  assert.equal(result.outcome, 'submitted');
  assert.equal(result.status, 'new');
  assert.equal(result.voiceId, 'VDBS202612030001');
  assert.equal(result.sourceId, 75412);
  assert.equal(requests.length, 1);
  assert.equal(requests[0]!.url, '/feedback/voices');
  assert.match(String(requests[0]!.headers['x-install-id']), /^[a-f0-9]{32}$/);
  assert.ok(requests[0]!.headers['x-hw-client-version']);
  assert.ok(requests[0]!.headers['x-hw-agent']);
  assert.equal(JSON.parse(requests[0]!.body).content, content);

  const installIdFile = feedbackInstallIdPath();
  const installId = readFileSync(installIdFile, 'utf8').trim();
  assert.match(installId, /^[a-f0-9]{32}$/);
  if (process.platform !== 'win32') {
    assert.equal(statSync(installIdFile).mode & 0o777, 0o600);
  }

  const reused = await call({ content, confirmToken: preview.confirmToken, approvedByUser: true });
  assert.equal(reused.outcome, 'already_processed');
  assert.equal(requests.length, 1);
});

test('failed submit keeps the confirm token usable for retry', async () => {
  requests.length = 0;
  const content = 'FAIL_ONCE 上报失败后重试';
  const preview = await call({ content });

  const first = await call({ content, confirmToken: preview.confirmToken, approvedByUser: true });
  assert.equal(first.status, 'error');
  assert.equal(first.code, 'HDKIT_FEEDBACK_UNAVAILABLE');
  assert.equal(requests.length, 1);

  const second = await call({ content, confirmToken: preview.confirmToken, approvedByUser: true });
  assert.equal(second.ok, true);
  assert.equal(second.outcome, 'submitted');
  assert.equal(second.voiceId, 'VDBS202612030001');
  assert.equal(requests.length, 2);
});

test('server error is surfaced with code and traceId', async () => {
  requests.length = 0;
  const result = await submitApproved('RATE 反馈测试');

  assert.equal(result.status, 'error');
  assert.equal(result.code, 'HDKIT_FEEDBACK_RATE_LIMITED');
  assert.equal(result.traceId, 'trace-rate');
  assert.equal(requests.length, 1);
});

test('service suspension 503 surfaces the maintenance message', async () => {
  requests.length = 0;
  const result = await submitApproved('SUSPENDED 后端维护期间反馈');

  assert.equal(result.status, 'error');
  assert.equal(result.ok, false);
  assert.equal(result.code, 'HDKIT_SERVICE_SUSPENDED');
  assert.equal(result.message, '因服务暂停维护，功能暂停使用，具体恢复时间以实际完成情况为准。');
  assert.equal(result.traceId, 'trace-maint');
  assert.equal(requests.length, 1);
});

test('too-long content is rejected before any network call', async () => {
  requests.length = 0;
  const result = await call({ content: 'x'.repeat(2001) });

  assert.equal(result.status, 'error');
  assert.equal(result.code, 'FEEDBACK_TOO_LONG');
  assert.equal(requests.length, 0);
});
