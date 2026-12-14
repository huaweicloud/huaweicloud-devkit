// Issue #304 / R3: post-install credential onboarding.
//
// Pure, read-only detection over the six-layer credential resolution chain
// (runtime → session S1 → env → CodeArts → S1 global → KooCLI profile). This
// module deliberately performs no writes and no interactive prompts: the
// installer must never block, and the guidance must stay copy-pasteable.
//
// Callers: setup-cli.mjs (cmdInstall). Tests: test/issue-304-install-onboarding.test.mjs.
import {
  hasRuntimeCredentials,
  isPlaceholder,
  readGlobalCredentials,
  resolveCredentialLayers,
} from './credentials.mjs';
import { readKooCliProfiles } from './reconcile.mjs';

const DEFAULT_REGION = 'cn-north-4';

function present(value) {
  return typeof value === 'string' && value.length > 0 && !isPlaceholder(value);
}

function isTrueFlag(value) {
  if (value === undefined || value === null) return false;
  const v = String(value).trim().toLowerCase();
  return v !== '' && v !== '0' && v !== 'false' && v !== 'no';
}

// The CI opt-out follows the same "explicit truthy value" semantics as the
// rest of the CLI: an empty CI variable or CI=false must NOT suppress guidance.
export function isCiEnvironment(env = process.env) {
  return isTrueFlag(env.CI);
}

// Resolve the effective credential source using the *same* precedence the
// runtime applies. `resolveCredentialLayers` is the runtime's own layering code
// (#304 R2 review): re-walking the six layers here required a full AK+SK per
// layer and probed CodeArts outside a CodeArts context, so the installer showed
// guidance on hosts where signing worked and stayed silent where it could not.
// Returning the winning layer lets `install` and `auth status` explain *why*
// without ever touching the secret values. The detail form also reports which
// layer supplied each half of the pair, because the runtime completes a
// half-configured env from the vault (cross-layer pairing).
export function detectCredentialSourceDetail({ env = process.env } = {}) {
  if (hasRuntimeCredentials()) {
    return { source: 'runtime', akSource: 'runtime', skSource: 'runtime', mixed: false };
  }

  const layers = resolveCredentialLayers({ env, allowMissing: true });
  if (layers.complete) {
    return { source: layers.source, akSource: layers.akSource, skSource: layers.skSource, mixed: layers.mixed };
  }

  // Layer 6: a KooCLI profile is consumed by `hcloud` itself rather than by the
  // in-process signer, so it never appears in the layering above and is only
  // consulted once no in-process credential exists.
  const kooCli = readKooCliProfiles();
  if (!kooCli?.error) {
    const current = (kooCli.profiles || []).find((p) => p.name === kooCli.current);
    if (current && (current.encrypted === true || present(current.accessKeyId))) {
      return { source: 'koocli', akSource: 'koocli', skSource: 'koocli', mixed: false };
    }
  }

  return { source: null, akSource: null, skSource: null, mixed: false };
}

export function detectCredentialSource({ env = process.env } = {}) {
  return detectCredentialSourceDetail({ env }).source;
}

export function resolveGuideRegion({ env = process.env } = {}) {
  const fromEnv = env.HW_REGION || env.HUAWEICLOUD_REGION;
  if (fromEnv) return String(fromEnv);
  const s1 = readGlobalCredentials();
  if (s1?.region) return String(s1.region);
  return DEFAULT_REGION;
}

const SOURCE_LABELS = {
  runtime: '运行时凭据(runtime)',
  's1-session': '会话 S1(configuredBySession)',
  env: '环境变量(HW_ACCESS_KEY/HW_SECRET_KEY)',
  codearts: 'CodeArts MCP settings',
  s1: '已保存凭据(S1)',
  koocli: 'KooCLI profile',
};

export function credentialSourceLabel(source) {
  return SOURCE_LABELS[source] || 'none';
}

// Build the onboarding block. Suppression is intentional and ordered:
// an explicit `--no-guide` wins over CI, and both win over "no credentials".
// When credentials exist we stay silent — installation already succeeded.
export function buildInstallGuide({ source = null, region = DEFAULT_REGION, ci = false, noGuide = false } = {}) {
  if (noGuide) return { show: false, reason: 'no-guide', text: '' };
  if (ci) return { show: false, reason: 'ci', text: '' };
  if (source) return { show: false, reason: 'credentials-available', source, text: '' };

  const consoleUrl = `https://console.huaweicloud.com/iam/?region=${region}#/mine/accessKey`;
  const lines = [
    '未检测到可用的华为云凭证（安装已完成，不阻塞；配置后即可使用云命令）。',
    '',
    '配置方式（任选一种）：',
    '  1. 浏览器登录华为云创建/查看访问密钥（网页入口）：',
    `     ${consoleUrl}`,
    '     获取后运行：npx huaweicloud-devkit auth init',
    '  2. 平台/CI 已注入临时凭据：确保已设置 HW_ACCESS_KEY / HW_SECRET_KEY（临时凭据另需 HW_SECURITY_TOKEN）',
    '  3. 已有 KooCLI / CodeArts 配置：运行 npx huaweicloud-devkit auth status 查看来源与有效期',
    '',
    '跳过本引导：install --no-guide（CI 环境自动跳过）',
  ];
  return { show: true, reason: 'no-credentials', text: lines.join('\n') };
}
