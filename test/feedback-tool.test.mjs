import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before } from 'node:test';

process.env.HUAWEICLOUD_DEVKIT_TELEMETRY = 'off';
process.env.HUAWEICLOUD_DEVKIT_HOME = mkdtempSync(join(tmpdir(), 'devkit-feedback-tool-home-'));
process.env.HUAWEICLOUD_HOME = mkdtempSync(join(tmpdir(), 'devkit-feedback-approvals-'));

const { callTool } = await import('../plugins/huaweicloud-core/src/tools.mjs');

let server;
let port;
let failOnce = true;
const requests = [];

before(async () => {
  server = createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      requests.push({ url: req.url, headers: req.headers, body });
      const parsed = body ? JSON.parse(body) : {};
      if (String(parsed.content || '').includes('FAIL_ONCE') && failOnce) {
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
      if (String(parsed.content || '').includes('RATE')) {
        res.writeHead(429, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ code: 'HDKIT_FEEDBACK_RATE_LIMITED', message: 'too many', traceId: 'trace-rate' }));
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
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = server.address().port;
  process.env.HDKITSERVICE_ENDPOINT = `http://127.0.0.1:${port}/`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

test('first call returns a preview without sending anything', async () => {
  requests.length = 0;
  const result = await callTool('huaweicloud_submit_feedback', { content: '插件安装后没有提示' });

  assert.equal(result.status, 'needs_confirmation');
  assert.ok(result.confirmToken);
  assert.equal(result.preview.product, 'HuaweiCloud DevKit');
  assert.equal(result.preview.content, '插件安装后没有提示');
  assert.match(result.preview.title, /^\[DevKit /);
  assert.equal(requests.length, 0);
});

test('submit requires explicit approval', async () => {
  requests.length = 0;
  const preview = await callTool('huaweicloud_submit_feedback', { content: '需要确认' });
  const result = await callTool('huaweicloud_submit_feedback', {
    content: '需要确认',
    confirmToken: preview.confirmToken,
  });

  assert.equal(result.status, 'rejected');
  assert.equal(result.code, 'USER_APPROVAL_REQUIRED');
  assert.equal(requests.length, 0);
});

test('changing content after preview is rejected', async () => {
  requests.length = 0;
  const preview = await callTool('huaweicloud_submit_feedback', { content: '原始内容' });
  const result = await callTool('huaweicloud_submit_feedback', {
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
  const preview = await callTool('huaweicloud_submit_feedback', { content });
  const result = await callTool('huaweicloud_submit_feedback', {
    content,
    confirmToken: preview.confirmToken,
    approvedByUser: true,
  });

  assert.equal(result.ok, true);
  assert.equal(result.outcome, 'submitted');
  assert.equal(result.status, 'new');
  assert.equal(result.voiceId, 'VDBS202612030001');
  assert.equal(result.sourceId, 75412);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, '/feedback/voices');
  assert.match(requests[0].headers['x-install-id'], /^[a-f0-9]{32}$/);
  assert.ok(requests[0].headers['x-hw-client-version']);
  assert.ok(requests[0].headers['x-hw-agent']);
  assert.equal(JSON.parse(requests[0].body).content, content);

  const reused = await callTool('huaweicloud_submit_feedback', {
    content,
    confirmToken: preview.confirmToken,
    approvedByUser: true,
  });
  assert.equal(reused.outcome, 'already_processed');
  assert.equal(requests.length, 1);
});

test('failed submit keeps the confirm token usable for retry', async () => {
  requests.length = 0;
  const content = 'FAIL_ONCE 上报失败后重试';
  const preview = await callTool('huaweicloud_submit_feedback', { content });

  const first = await callTool('huaweicloud_submit_feedback', {
    content,
    confirmToken: preview.confirmToken,
    approvedByUser: true,
  });
  assert.equal(first.status, 'error');
  assert.equal(first.code, 'HDKIT_FEEDBACK_UNAVAILABLE');
  assert.equal(requests.length, 1);

  const second = await callTool('huaweicloud_submit_feedback', {
    content,
    confirmToken: preview.confirmToken,
    approvedByUser: true,
  });
  assert.equal(second.ok, true);
  assert.equal(second.outcome, 'submitted');
  assert.equal(second.voiceId, 'VDBS202612030001');
  assert.equal(requests.length, 2);
});

test('server error is surfaced with code and traceId', async () => {
  requests.length = 0;
  const content = 'RATE 反馈测试';
  const preview = await callTool('huaweicloud_submit_feedback', { content });
  const result = await callTool('huaweicloud_submit_feedback', {
    content,
    confirmToken: preview.confirmToken,
    approvedByUser: true,
  });

  assert.equal(result.status, 'error');
  assert.equal(result.code, 'HDKIT_FEEDBACK_RATE_LIMITED');
  assert.equal(result.traceId, 'trace-rate');
  assert.equal(requests.length, 1);
});

test('too-long content is rejected before any network call', async () => {
  requests.length = 0;
  const result = await callTool('huaweicloud_submit_feedback', { content: 'x'.repeat(2001) });

  assert.equal(result.status, 'error');
  assert.equal(result.code, 'FEEDBACK_TOO_LONG');
  assert.equal(requests.length, 0);
});
