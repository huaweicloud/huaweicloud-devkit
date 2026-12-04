import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

process.env.HUAWEICLOUD_DEVKIT_TELEMETRY = 'off';
process.env.HUAWEICLOUD_DEVKIT_HOME = mkdtempSync(join(tmpdir(), 'devkit-feedback-home-'));
process.env.HDKITSERVICE_ENDPOINT = 'https://feedback.test/';

const {
  FeedbackError,
  buildFeedbackPreview,
  buildFeedbackTitle,
  feedbackDigest,
  feedbackEndpoint,
  generateOrRecoverFeedbackInstallId,
  postFeedback,
} = await import('../plugins/huaweicloud-core/src/feedback.mjs');
const { getTelemetryAgent } = await import('../plugins/huaweicloud-core/src/telemetry/telemetry.mjs');
const { getRuntimeVersion } = await import('../plugins/huaweicloud-core/src/update-check.mjs');

test('feedback install id is stable and lowercase hex', () => {
  const first = generateOrRecoverFeedbackInstallId();
  const second = generateOrRecoverFeedbackInstallId();
  assert.match(first, /^[a-f0-9]{32}$/);
  assert.equal(first, second);
});

test('preview trims content and builds a context title', () => {
  const preview = buildFeedbackPreview({
    content: '  插件安装后没有提示  \n第二行',
    version: '1.1.19',
    agent: 'opencode',
    os: 'win32',
  });
  assert.equal(preview.content, '插件安装后没有提示  \n第二行');
  assert.equal(preview.title, '[DevKit 1.1.19|opencode|win32] 插件安装后没有提示');
  assert.equal(preview.product, 'HuaweiCloud DevKit');
  assert.equal(preview.endpoint, 'https://feedback.test/feedback/voices');
});

test('explicit title is used and truncated to 128 characters', () => {
  const title = 'x'.repeat(140);
  assert.equal(buildFeedbackTitle({ content: 'hello', title }), 'x'.repeat(128));
});

test('content is limited to 2000 characters', () => {
  assert.throws(
    () => buildFeedbackPreview({ content: 'x'.repeat(2001) }),
    (error) => error instanceof FeedbackError && error.code === 'FEEDBACK_TOO_LONG',
  );
  assert.throws(
    () => buildFeedbackPreview({ content: '   ' }),
    (error) => error instanceof FeedbackError && error.code === 'FEEDBACK_EMPTY',
  );
});

test('digest is stable and changes with content', () => {
  const preview = buildFeedbackPreview({ content: 'hello', version: '1.0.0', agent: 'opencode', os: 'win32' });
  assert.equal(feedbackDigest(preview), feedbackDigest({ ...preview }));
  assert.notEqual(feedbackDigest(preview), feedbackDigest({ ...preview, content: 'hello2' }));
});

test('postFeedback sends install id, version, agent and body', async () => {
  const preview = buildFeedbackPreview({
    content: '  插件没有提示  ',
    title: '体验问题',
    version: '1.1.19',
    agent: 'opencode',
    os: 'win32',
  });
  let captured;
  const result = await postFeedback(preview, {
    fetchImpl: async (url, options) => {
      captured = { url, options };
      return new Response(
        JSON.stringify({
          voiceId: 'VDBS202612030001',
          sourceId: 75412,
          status: 'new',
          productRegistered: true,
          traceId: 'trace-1',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    },
  });

  assert.equal(captured.url, 'https://feedback.test/feedback/voices');
  assert.equal(captured.options.method, 'POST');
  assert.match(captured.options.headers['X-Install-ID'], /^[a-f0-9]{32}$/);
  assert.equal(captured.options.headers['X-HW-Client-Version'], getRuntimeVersion());
  assert.equal(captured.options.headers['X-HW-Agent'], getTelemetryAgent().harness);
  const body = JSON.parse(captured.options.body);
  assert.equal(body.content, '插件没有提示');
  assert.equal(body.title, '体验问题');
  assert.equal(result.voiceId, 'VDBS202612030001');
  assert.equal(result.sourceId, 75412);
  assert.equal(result.status, 'new');
  assert.equal(result.productRegistered, true);
  assert.equal(result.traceId, 'trace-1');
});

test('skipped is returned as success', async () => {
  const preview = buildFeedbackPreview({ content: 'hello', version: '1.0.0', agent: 'opencode', os: 'win32' });
  const result = await postFeedback(preview, {
    fetchImpl: async () =>
      new Response(JSON.stringify({ voiceId: 'VDBS1', sourceId: 1, status: 'skipped', productRegistered: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
  });
  assert.equal(result.status, 'skipped');
});

test('server error maps to FeedbackError with code and traceId', async () => {
  const preview = buildFeedbackPreview({ content: 'hello', version: '1.0.0', agent: 'opencode', os: 'win32' });
  await assert.rejects(
    () =>
      postFeedback(preview, {
        fetchImpl: async () =>
          new Response(
            JSON.stringify({ code: 'HDKIT_FEEDBACK_RATE_LIMITED', message: 'too many', traceId: 'trace-2' }),
            { status: 429, headers: { 'content-type': 'application/json' } },
          ),
      }),
    (error) =>
      error instanceof FeedbackError &&
      error.code === 'HDKIT_FEEDBACK_RATE_LIMITED' &&
      error.traceId === 'trace-2' &&
      error.status === 429,
  );
});

test('network failure maps to FEEDBACK_NETWORK', async () => {
  const preview = buildFeedbackPreview({ content: 'hello', version: '1.0.0', agent: 'opencode', os: 'win32' });
  await assert.rejects(
    () =>
      postFeedback(preview, {
        fetchImpl: async () => {
          throw new Error('network down');
        },
      }),
    (error) => error instanceof FeedbackError && error.code === 'FEEDBACK_NETWORK',
  );
});

test('feedbackEndpoint honors HDKITSERVICE_ENDPOINT trailing slash', () => {
  process.env.HDKITSERVICE_ENDPOINT = 'https://example.test/rest/developer/server/hdkitservice';
  assert.equal(feedbackEndpoint(), 'https://example.test/rest/developer/server/hdkitservice/feedback/voices');
  process.env.HDKITSERVICE_ENDPOINT = 'https://feedback.test/';
});
