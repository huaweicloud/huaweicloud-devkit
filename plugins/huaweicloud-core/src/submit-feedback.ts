import { consumeApprovalToken, createApprovalToken, hashArgs, inspectApprovalToken } from './lib/approval-tokens.ts';
import {
  buildFeedbackPreview,
  feedbackDigest,
  FeedbackError,
  postFeedback,
  type FeedbackPreview,
} from './lib/hdkit/feedback-api.ts';
import { getTelemetryAgent } from './telemetry/telemetry.ts';
import { readInstalledVersion } from './update-check.ts';

// The plugin-side feedback confirmation is deliberately NOT the v2 approval
// gate: no roster entry, no ledger, no server-run form. It is a digest-only
// two-step: the first call sends nothing and mints a token whose stored args
// are only the preview digest; the second call must carry that token and an
// explicit approvedByUser. The token is consumed only after a successful
// receipt, so a transient relay failure leaves the same token retryable.
export interface FeedbackToolArgs {
  content?: unknown;
  title?: unknown;
  confirmToken?: unknown;
  approvedByUser?: unknown;
}

const NOT_SENT = ['账号', 'URL', '命令输出', '聊天记录'] as const;
const INSTALL_ID_NOTE = '本机安装标识仅用于限流';
const CONFIRM_NOTE =
  '预览不发送任何内容。向用户展示预览并征得明确同意后，用相同的 content/title、此 confirmToken 和 approvedByUser=true 再次调用。确认令牌 5 分钟内有效。';

function publicPreview(preview: FeedbackPreview): Record<string, unknown> {
  return {
    target: 'VOD',
    product: preview.product,
    title: preview.title,
    content: preview.content,
    context: preview.context,
    notSent: [...NOT_SENT],
    installIdNote: INSTALL_ID_NOTE,
  };
}

function failure(error: unknown): Record<string, unknown> {
  if (error instanceof FeedbackError) {
    return {
      status: 'error',
      ok: false,
      code: error.code || 'FEEDBACK_FAILED',
      message: error.message,
      ...(error.traceId ? { traceId: error.traceId } : {}),
    };
  }
  return {
    status: 'error',
    ok: false,
    code: 'FEEDBACK_FAILED',
    message: error instanceof Error ? error.message : '反馈提交失败。',
  };
}

export async function submitFeedback(args: FeedbackToolArgs = {}): Promise<unknown> {
  let preview: FeedbackPreview;
  try {
    preview = buildFeedbackPreview({
      content: args.content,
      title: args.title,
      version: readInstalledVersion() || 'unknown',
      agent: getTelemetryAgent(),
      os: process.platform,
    });
  } catch (error) {
    return failure(error);
  }

  if (!args.confirmToken) {
    const digest = feedbackDigest(preview);
    let confirmToken: string;
    try {
      confirmToken = createApprovalToken([`--feedback-digest=${digest}`]);
    } catch {
      return {
        status: 'error',
        ok: false,
        code: 'FEEDBACK_STATE_UNAVAILABLE',
        message: '无法创建反馈确认，请检查本地 devkit 状态目录是否可写。',
      };
    }
    return {
      status: 'needs_confirmation',
      ok: false,
      confirmToken,
      preview: publicPreview(preview),
      note: CONFIRM_NOTE,
    };
  }

  if (args.approvedByUser !== true) {
    return {
      status: 'rejected',
      ok: false,
      code: 'USER_APPROVAL_REQUIRED',
      message: 'approvedByUser must be true after the user explicitly approves the preview.',
    };
  }

  const token = typeof args.confirmToken === 'string' ? args.confirmToken : '';
  const inspection = inspectApprovalToken(token);
  if (inspection.state === 'already_consumed') {
    return { status: 'ok', outcome: 'already_processed', ok: true, message: '该确认令牌已使用。' };
  }
  if (inspection.state === 'expired') {
    return {
      status: 'rejected',
      ok: false,
      code: 'CONFIRM_TOKEN_EXPIRED',
      message: '确认已过期，请重新预览并确认。',
    };
  }
  if (inspection.state === 'not_found' || !inspection.entry) {
    return {
      status: 'rejected',
      ok: false,
      code: 'CONFIRM_TOKEN_NOT_FOUND',
      message: '确认令牌不存在，请重新预览。',
    };
  }

  const expectedHash = hashArgs([`--feedback-digest=${feedbackDigest(preview)}`]);
  if (inspection.entry.argsHash !== expectedHash) {
    return {
      status: 'rejected',
      ok: false,
      code: 'FEEDBACK_PAYLOAD_MISMATCH',
      message: '内容与预览时不一致，请重新预览并确认。',
    };
  }

  try {
    const result = await postFeedback(preview);
    // Consume only after a successful receipt: a failed hdkitservice/VOD call
    // must leave the same token usable for a retry. VOD idempotency makes a
    // lost-response retry safe (it returns skipped with the original receipt).
    consumeApprovalToken(token);
    return {
      ok: true,
      outcome: 'submitted',
      ...result,
      message: result.status === 'skipped' ? '该反馈已提交过（幂等命中），未重复计。' : '反馈已提交，感谢你的意见。',
    };
  } catch (error) {
    return failure(error);
  }
}
