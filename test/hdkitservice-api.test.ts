import { test, after } from 'node:test';
import assert from 'node:assert';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

import { isolateDirectFetchEnv } from './fetch-stub-harness.ts';

process.env.HW_ACCESS_KEY = 'TESTAK';
process.env.HW_SECRET_KEY = 'TESTSK';
process.env.HDKITSERVICE_ENDPOINT = 'https://example.test/hdkitservice/';

// Every test in this file stubs global.fetch and asserts its envelopes:
// the direct branch of hdkitRequest is the premise. The shared harness
// establishes "no proxy" from every source the resolver reads and a
// hermetic HUAWEICLOUD_HOME, for the whole file (see fetch-stub-harness.ts).
const restoreFetchEnv = isolateDirectFetchEnv();

after(() => {
  restoreFetchEnv();
});

const {
  hdkitConnect,
  hdkitVoucherStatus,
  hdkitVoucherClaim,
  hdkitCompetitionVoucherClaim,
  hdkitCompetitionPracticeVoucherClaim,
  hdkitListApiKeys,
} = await import('../plugins/huaweicloud-core/src/lib/hdkit/hdkitservice-api.ts');
const { clearRuntimeCredentials } = await import('../plugins/huaweicloud-core/src/auth/credentials.ts');

test('hdkitservice connect parses backend traceId (camelCase) on error', async () => {
  const originalFetch = global.fetch;
  let requestedUrl = null;
  global.fetch = async (url, _opts) => {
    requestedUrl = url;
    return new Response(
      JSON.stringify({
        code: 'HDKIT_INTERNAL',
        message: '服务内部错误',
        traceId: 'trace-123',
      }),
      { status: 500, headers: { 'Content-Type': 'application/json' } },
    );
  };

  try {
    const err = await hdkitConnect({}).then(
      () => null,
      (error) => error,
    );
    assert.ok(err, 'expected hdkitConnect to reject');
    assert.equal(err.message, 'HDKIT_INTERNAL: 服务内部错误 [trace: trace-123]');
    assert.equal(err.code, 'HDKIT_INTERNAL');
    assert.equal(err.status, 500);
    assert.equal(err.traceId, 'trace-123');
    assert.equal(requestedUrl, 'https://example.test/hdkitservice/connect');
  } finally {
    global.fetch = originalFetch;
  }
});

type VoucherResult = {
  claimed: boolean;
  code: unknown;
  message: string;
  remediation?: { hint: string; steps: string[] };
};

test('voucher status returns CRED_MISSING when credentials are absent', async () => {
  const savedAk = process.env.HW_ACCESS_KEY;
  const savedSk = process.env.HW_SECRET_KEY;
  const savedHome = process.env.HUAWEICLOUD_HOME;
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'hdkit-test-'));
  try {
    delete process.env.HW_ACCESS_KEY;
    delete process.env.HW_SECRET_KEY;
    process.env.HUAWEICLOUD_HOME = tmpHome;
    clearRuntimeCredentials();

    const result = (await hdkitVoucherStatus()) as VoucherResult;
    assert.equal(result.claimed, false);
    assert.equal(result.code, 'HDKIT_CRED_MISSING');
    // #900: resolveCredentials now throws the unified Chinese messageZh, which
    // hdkitVoucherStatus's catch maps into result.message.
    assert.match(result.message, /未配置华为云凭证/);
  } finally {
    if (savedAk === undefined) delete process.env.HW_ACCESS_KEY;
    else process.env.HW_ACCESS_KEY = savedAk;
    if (savedSk === undefined) delete process.env.HW_SECRET_KEY;
    else process.env.HW_SECRET_KEY = savedSk;
    if (savedHome === undefined) delete process.env.HUAWEICLOUD_HOME;
    else process.env.HUAWEICLOUD_HOME = savedHome;
    clearRuntimeCredentials();
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test('voucher claim passes through error code and message on non-2xx', async () => {
  const originalFetch = global.fetch;
  global.fetch = async () =>
    new Response(JSON.stringify({ code: 'HDKIT_INTERNAL', message: '服务内部错误' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  try {
    const result = (await hdkitVoucherClaim('some-domain')) as VoucherResult;
    assert.equal(result.claimed, false);
    assert.equal(result.code, 'HDKIT_INTERNAL');
    assert.match(result.message, /HDKIT_INTERNAL/);
  } finally {
    global.fetch = originalFetch;
  }
});

test('voucher status returns remediation when HDKIT_CRED_INVALID', async () => {
  const originalFetch = global.fetch;
  global.fetch = async () =>
    new Response(JSON.stringify({ code: 'HDKIT_CRED_INVALID', message: '凭证已失效' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  try {
    const result = (await hdkitVoucherStatus()) as VoucherResult;
    assert.equal(result.claimed, false);
    assert.equal(result.code, 'HDKIT_CRED_INVALID');
    assert.ok(result.remediation, 'expected remediation field to exist');
    assert.equal(result.remediation.hint, '已保存的凭证(S1)可能已失效。请执行以下操作之一：');
    assert.ok(Array.isArray(result.remediation.steps));
    assert.equal(result.remediation.steps.length, 3);
    assert.match(result.remediation.steps[0], /huaweicloud_auth_status/);
    assert.match(result.remediation.steps[1], /huaweicloud_auth_switch action=clear/);
    assert.match(result.remediation.steps[2], /auth init/);
  } finally {
    global.fetch = originalFetch;
  }
});

test('voucher claim returns remediation when HDKIT_CRED_INVALID', async () => {
  const originalFetch = global.fetch;
  global.fetch = async () =>
    new Response(JSON.stringify({ code: 'HDKIT_CRED_INVALID', message: '凭证已失效' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  try {
    const result = (await hdkitVoucherClaim('some-domain')) as VoucherResult;
    assert.equal(result.claimed, false);
    assert.equal(result.code, 'HDKIT_CRED_INVALID');
    assert.ok(result.remediation, 'expected remediation field to exist');
    assert.equal(result.remediation.hint, '已保存的凭证(S1)可能已失效。请执行以下操作之一：');
    assert.ok(Array.isArray(result.remediation.steps));
    assert.equal(result.remediation.steps.length, 3);
  } finally {
    global.fetch = originalFetch;
  }
});

test('voucher status does NOT include remediation for non-CRED_INVALID errors', async () => {
  const originalFetch = global.fetch;
  global.fetch = async () =>
    new Response(JSON.stringify({ code: 'HDKIT_INTERNAL', message: '服务内部错误' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  try {
    const result = (await hdkitVoucherStatus()) as VoucherResult;
    assert.equal(result.claimed, false);
    assert.equal(result.code, 'HDKIT_INTERNAL');
    assert.equal(result.remediation, undefined);
  } finally {
    global.fetch = originalFetch;
  }
});

test('competition voucher claim posts to the competition endpoint and passes through errors', async () => {
  const originalFetch = global.fetch;
  const calls: string[] = [];
  global.fetch = async (url, opts) => {
    calls.push(`${String(url)} ${(opts as { method?: string }).method ?? ''}`);
    return new Response(JSON.stringify({ code: 'HDKIT_NOT_SIGNED_UP', message: '未报名该赛事' }), {
      status: 403,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  try {
    const result = (await hdkitCompetitionVoucherClaim('some-domain')) as VoucherResult;
    assert.equal(result.claimed, false);
    assert.equal(result.code, 'HDKIT_NOT_SIGNED_UP');
    assert.match(result.message, /HDKIT_NOT_SIGNED_UP/);
    assert.ok(
      calls.length === 1 && calls[0]!.includes('/competition/voucher/claim') && calls[0]!.endsWith('POST'),
      `expected one POST to competition/voucher/claim, got: ${calls.join(', ')}`,
    );
  } finally {
    global.fetch = originalFetch;
  }
});

test('competition voucher claim carries its own fallback message on network failure', async () => {
  const originalFetch = global.fetch;
  global.fetch = async () => {
    throw new Error('socket hang up');
  };
  try {
    const result = (await hdkitCompetitionVoucherClaim()) as VoucherResult;
    assert.equal(result.claimed, false);
    assert.match(result.message ?? '', /Competition voucher service unavailable|socket hang up/);
  } finally {
    global.fetch = originalFetch;
  }
});

test('practice competition voucher claim posts to the practice endpoint and passes through errors', async () => {
  const originalFetch = global.fetch;
  const calls: string[] = [];
  global.fetch = async (url, opts) => {
    calls.push(`${String(url)} ${(opts as { method?: string }).method ?? ''}`);
    return new Response(JSON.stringify({ code: 'HDKIT_COMPETITION_PRACTICE_NOT_CONFIGURED', message: '配置缺失' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  try {
    const result = (await hdkitCompetitionPracticeVoucherClaim('some-domain')) as VoucherResult;
    assert.equal(result.claimed, false);
    assert.equal(result.code, 'HDKIT_COMPETITION_PRACTICE_NOT_CONFIGURED');
    assert.match(result.message, /配置缺失/);
    assert.ok(
      calls.length === 1 && calls[0]!.includes('/competition/practice/voucher/claim') && calls[0]!.endsWith('POST'),
      `expected one POST to competition/practice/voucher/claim, got: ${calls.join(', ')}`,
    );
  } finally {
    global.fetch = originalFetch;
  }
});

test('practice competition voucher claim carries its own fallback message on network failure', async () => {
  const originalFetch = global.fetch;
  global.fetch = async () => {
    throw new Error('socket hang up');
  };
  try {
    const result = (await hdkitCompetitionPracticeVoucherClaim()) as VoucherResult;
    assert.equal(result.claimed, false);
    assert.match(result.message ?? '', /Practice competition voucher service unavailable|socket hang up/);
  } finally {
    global.fetch = originalFetch;
  }
});

// ── 两池：pool_type 透传（dev 8c1af52e：template_id 已下线，客户端不再上送）──

// Body-capture stub for the connect request: records the JSON body and
// replays a fixed 200 envelope.
function stubConnectCapture(payload: unknown): { restore: () => void; body: () => Record<string, unknown> } {
  const originalFetch = global.fetch;
  let captured: string | undefined;
  global.fetch = async (_url, opts) => {
    captured = (opts as { body?: string }).body;
    return new Response(JSON.stringify(payload), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  return {
    restore: () => {
      global.fetch = originalFetch;
    },
    body: () => JSON.parse(String(captured)) as Record<string, unknown>,
  };
}

// Fixed-envelope error stub: the 429 three-code and burn-core faces.
function stubErrorResponse(payload: unknown, init: ResponseInit): () => void {
  const originalFetch = global.fetch;
  global.fetch = async () =>
    new Response(JSON.stringify(payload), { headers: { 'Content-Type': 'application/json' }, ...init });
  return () => {
    global.fetch = originalFetch;
  };
}

interface CapturedError {
  message?: string;
  code?: string;
  status?: number;
  retryAfter?: string;
  coreHoursExhausted?: boolean;
  remediation?: { hint: string; steps: string[] };
}

async function captureConnectRejection(options: Record<string, unknown>): Promise<CapturedError> {
  const outcome = await hdkitConnect(options).then(
    () => null,
    (error) => error,
  );
  assert.ok(outcome, 'expected rejection');
  return outcome as CapturedError;
}

test('hdkitConnect passes pool_type through and never sends template_id', async () => {
  // 显式 template_id 入参被静默忽略不上送：自定义模板已下线，模板由服务端权威映射。
  // 请求体断言与宿主 HW_POOL_TEMPLATE_* 环境变量无关（本用例不隔离它，退役后无读取路径）。
  const stub = stubConnectCapture({
    session_id: 's1',
    dev_stage_id: 'd1',
    pool_type: 'persistent',
    template_id: 'tplp',
  });
  try {
    const result = await hdkitConnect({ pool_type: 'persistent', template_id: 'legacy-tpl' });
    const body = stub.body();
    assert.equal(body.pool_type, 'persistent');
    assert.equal(body.template_id, undefined); // 即使调用方传入也不上送
    assert.equal(result.pool_type, 'persistent');
  } finally {
    stub.restore();
  }
});

// HW_POOL_TEMPLATE_* 钉扎已退役（dev 8c1af52e）：环境变量单独设置、以及与显式
// template_id 入参叠加，两种到达形态的请求体都必须不含 template_id。保存/恢复
// 宿主原值是测试卫生，不是功能路径。
async function connectBodyUnderPinningEnv(options: Record<string, unknown>): Promise<Record<string, unknown>> {
  const savedEph = process.env.HW_POOL_TEMPLATE_EPHEMERAL;
  const savedPer = process.env.HW_POOL_TEMPLATE_PERSISTENT;
  process.env.HW_POOL_TEMPLATE_EPHEMERAL = 'pinned-eph-tpl';
  process.env.HW_POOL_TEMPLATE_PERSISTENT = 'pinned-per-tpl';
  let captured: Record<string, unknown> | undefined;
  try {
    const stub = stubConnectCapture({ session_id: 's1', dev_stage_id: 'd1' });
    try {
      await hdkitConnect(options);
      captured = stub.body();
    } finally {
      stub.restore();
    }
  } finally {
    if (savedEph === undefined) delete process.env.HW_POOL_TEMPLATE_EPHEMERAL;
    else process.env.HW_POOL_TEMPLATE_EPHEMERAL = savedEph;
    if (savedPer === undefined) delete process.env.HW_POOL_TEMPLATE_PERSISTENT;
    else process.env.HW_POOL_TEMPLATE_PERSISTENT = savedPer;
  }
  return captured!;
}

test('hdkitConnect ignores HW_POOL_TEMPLATE_* pinning, with and without explicit template_id', async () => {
  const envAlone = await connectBodyUnderPinningEnv({ pool_type: 'ephemeral' });
  assert.equal(envAlone.pool_type, 'ephemeral');
  assert.equal(envAlone.template_id, undefined); // 钉扎已退役：模板 ID 仅由服务端 POOL_TEMPLATE_* 权威维护

  const envPlusInput = await connectBodyUnderPinningEnv({ pool_type: 'ephemeral', template_id: 'explicit-tpl' });
  assert.equal(envPlusInput.pool_type, 'ephemeral');
  assert.equal(envPlusInput.template_id, undefined); // 无论入参、无论钉扎环境变量，请求体永不含 template_id
});

// ── 429 三错误码结构化处理 ──

test('HDKIT_QUOTA_EXCEEDED carries retryAfter and release-oriented remediation', async () => {
  const restore = stubErrorResponse(
    {
      code: 'HDKIT_QUOTA_EXCEEDED',
      message: '沙箱并发配额已满（每账号最多 5 台实例），请释放闲置沙箱后重试',
    },
    { status: 429, headers: { 'Retry-After': '60' } },
  );
  try {
    const err = await captureConnectRejection({ pool_type: 'ephemeral' });
    assert.equal(err.code, 'HDKIT_QUOTA_EXCEEDED');
    assert.equal(err.status, 429);
    assert.equal(err.retryAfter, '60');
    assert.ok(err.remediation, 'expected remediation');
    assert.match(err.remediation.hint, /配额已满/);
    assert.ok(Array.isArray(err.remediation.steps));
    assert.match(err.remediation.steps.join(' '), /复用/); // 引导复用/释放，而非重试
  } finally {
    restore();
  }
});

test('HDKIT_TEMPLATE_QUOTA_EXCEEDED passes the server copy through with the designed remediation', async () => {
  const finalCopy = '当前账号在此类型沙箱的运行中实例已达上限，无法创建新的沙箱';
  const restore = stubErrorResponse(
    { code: 'HDKIT_TEMPLATE_QUOTA_EXCEEDED', message: finalCopy },
    { status: 429, headers: { 'Retry-After': '60' } },
  );
  try {
    const err = await captureConnectRejection({ pool_type: 'ephemeral' });
    assert.equal(err.code, 'HDKIT_TEMPLATE_QUOTA_EXCEEDED');
    assert.equal(err.status, 429);
    // dev dff5df91 终态：服务端文案即最终展示内容，不带 "CODE: " 前缀
    assert.equal(err.message, finalCopy);
    // 该码不带 Retry-After（即使网关/服务端附加了头，也不能骑上信封）
    assert.equal(err.retryAfter, undefined, 'template quota carries no Retry-After');
    assert.ok(err.remediation, 'the designed remediation must survive the request layer');
    assert.match(err.remediation!.hint, /上限/);
    const steps = err.remediation!.steps.join(' ');
    assert.match(steps, /huaweicloud_sandbox_shutdown/, 'the remedy names the shutdown tool');
    assert.match(steps, /重试/, 'the remedy names the retry act');
    assert.doesNotMatch(steps, /每账号最多 5 台/, 'the old account-level quota guidance must not ride');
  } finally {
    restore();
  }
});

test('HDKIT_TEMPLATE_QUOTA_EXCEEDED falls back to the designed copy when the server message is blank', async () => {
  const restore = stubErrorResponse(
    { code: 'HDKIT_TEMPLATE_QUOTA_EXCEEDED', message: '   ' },
    { status: 429, headers: { 'Content-Type': 'application/json' } },
  );
  try {
    const err = await captureConnectRejection({ pool_type: 'ephemeral' });
    assert.equal(err.code, 'HDKIT_TEMPLATE_QUOTA_EXCEEDED');
    assert.equal(err.message, '当前账号在此类型沙箱的运行中实例已达上限，无法创建新的沙箱');
    assert.doesNotMatch(err.message!, /^HDKIT_TEMPLATE_QUOTA_EXCEEDED:/);
    assert.ok(err.remediation, 'the designed remediation also rides the fallback copy');
  } finally {
    restore();
  }
});

test('HDKIT_CAPACITY_INSUFFICIENT passes the final server copy through untouched', async () => {
  const finalCopy = 'DevKit 免费资源当前使用人数较多，建议您错峰使用，感谢理解！';
  const restore = stubErrorResponse(
    { code: 'HDKIT_CAPACITY_INSUFFICIENT', message: finalCopy },
    { status: 429, headers: { 'Retry-After': '60' } },
  );
  try {
    const err = await captureConnectRejection({ pool_type: 'ephemeral' });
    assert.equal(err.code, 'HDKIT_CAPACITY_INSUFFICIENT');
    assert.equal(err.status, 429);
    assert.equal(err.retryAfter, '60');
    assert.equal(err.message, finalCopy);
    assert.equal(err.remediation, undefined, 'capacity copy must not be wrapped in remediation');
  } finally {
    restore();
  }
});

// ── 烧核播报（HD.97520422 消息内识别）──

test('core-hours exhausted upstream code surfaces friendly remediation', async () => {
  const restore = stubErrorResponse(
    {
      code: 'HDKIT_UPSTREAM_ERROR',
      message:
        '沙箱编排上游调用失败: GET /open-api-public/v2/devenvs upstream error HD.97520422: The remaining core hours has been used up',
    },
    { status: 502 },
  );
  try {
    const err = await captureConnectRejection({});
    assert.equal(err.code, 'HDKIT_UPSTREAM_ERROR');
    assert.equal(err.coreHoursExhausted, true);
    assert.ok(err.remediation, 'expected remediation');
    assert.match(err.remediation.hint, /核心时长/);
    assert.ok(Array.isArray(err.remediation.steps));
  } finally {
    restore();
  }
});

// ── 后端全量维护（HDKIT_SERVICE_SUSPENDED）──

test('hdkitConnect surfaces HDKIT_SERVICE_SUSPENDED server copy without the code prefix', async () => {
  const restore = stubErrorResponse(
    {
      code: 'HDKIT_SERVICE_SUSPENDED',
      message: '因服务暂停维护，功能暂停使用，具体恢复时间以实际完成情况为准。',
      traceId: 'trace-maint',
    },
    { status: 503 },
  );
  try {
    const err = await captureConnectRejection({});
    assert.equal(err.code, 'HDKIT_SERVICE_SUSPENDED');
    assert.equal(err.status, 503);
    assert.equal(err.message, '因服务暂停维护，功能暂停使用，具体恢复时间以实际完成情况为准。 [trace: trace-maint]');
    assert.equal(err.remediation, undefined);
  } finally {
    restore();
  }
});

test('voucher status and claim surface HDKIT_SERVICE_SUSPENDED server copy without the code prefix', async () => {
  const originalFetch = global.fetch;
  global.fetch = async () =>
    new Response(
      JSON.stringify({
        code: 'HDKIT_SERVICE_SUSPENDED',
        message: '因服务暂停维护，功能暂停使用，具体恢复时间以实际完成情况为准。',
      }),
      {
        status: 503,
        headers: { 'Content-Type': 'application/json' },
      },
    );
  try {
    for (const invoke of [() => hdkitVoucherStatus(), () => hdkitVoucherClaim()]) {
      const result = (await invoke()) as VoucherResult;
      assert.equal(result.claimed, false);
      assert.equal(result.code, 'HDKIT_SERVICE_SUSPENDED');
      assert.equal(result.message, '因服务暂停维护，功能暂停使用，具体恢复时间以实际完成情况为准。');
      assert.equal(result.remediation, undefined);
    }
  } finally {
    global.fetch = originalFetch;
  }
});

test('hdkitListApiKeys returns the array payload verbatim (asRecord must not collapse lists to {})', async () => {
  const originalFetch = global.fetch;
  let requestedMethod = '';
  global.fetch = async (_url, opts) => {
    requestedMethod = (opts as { method?: string }).method ?? '';
    return new Response(
      JSON.stringify([
        { name: 'devkit-ephemeral', id: 'k1' },
        { name: 'other', id: 'k2' },
      ]),
      {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      },
    );
  };
  try {
    const keys = await hdkitListApiKeys();
    assert.ok(Array.isArray(keys), `expected the array payload, got: ${JSON.stringify(keys)}`);
    assert.equal(requestedMethod, 'GET');
    assert.equal(keys.length, 2);
    assert.equal((keys as Array<Record<string, unknown>>)[0]?.name, 'devkit-ephemeral');
    assert.equal((keys as Array<Record<string, unknown>>)[1]?.id, 'k2');
  } finally {
    global.fetch = originalFetch;
  }
});
