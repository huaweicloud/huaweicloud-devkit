import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import {
  buildInstallGuide,
  detectCredentialSource,
  isCiEnvironment,
} from '../plugins/huaweicloud-core/src/auth/install-guide.mjs';
import {
  clearRuntimeCredentials,
  globalCredentialsPath,
  readGlobalCredentials,
  writeGlobalCredentials,
} from '../plugins/huaweicloud-core/src/auth/credentials.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const setupCli = join(root, 'bin', 'setup.cjs');

const TOUCHED_ENV = [
  'HOME',
  'USERPROFILE',
  'HUAWEICLOUD_HOME',
  'HCLOUD_CONFIG_PATH',
  'HCLOUD_OBS_CONFIG_PATH',
  'CODEARTS_PROJECT_DIR',
  'HW_ACCESS_KEY',
  'HW_SECRET_KEY',
  'HW_SECURITY_TOKEN',
  'HW_REGION',
  'HUAWEICLOUD_REGION',
  'HW_STS_EXPIRES_AT',
  'CI',
  'HUAWEICLOUD_DEVKIT_SKIP_OFFICEACE_DETECT',
];

function withTempHome(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'huaweicloud-issue304-'));
  const previous = Object.fromEntries(TOUCHED_ENV.map((k) => [k, process.env[k]]));
  for (const key of TOUCHED_ENV) delete process.env[key];
  process.env.HOME = dir;
  process.env.USERPROFILE = dir;
  process.env.HUAWEICLOUD_HOME = dir;
  process.env.HCLOUD_CONFIG_PATH = join(dir, '.hcloud', 'config.json');
  process.env.HCLOUD_OBS_CONFIG_PATH = join(dir, '.obsutilconfig');
  process.env.CODEARTS_PROJECT_DIR = join(dir, 'no-codearts');
  process.env.HUAWEICLOUD_DEVKIT_SKIP_OFFICEACE_DETECT = '1';
  try {
    return fn(dir);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    clearRuntimeCredentials();
    rmSync(dir, { recursive: true, force: true });
  }
}

function runSetup(args, home, extraEnv = {}) {
  const env = { ...process.env };
  delete env.HW_ACCESS_KEY;
  delete env.HW_SECRET_KEY;
  delete env.HW_SECURITY_TOKEN;
  delete env.HW_STS_EXPIRES_AT;
  delete env.CI;
  Object.assign(env, extraEnv, { HOME: home, USERPROFILE: home });
  return spawnSync(process.execPath, [setupCli, ...args], {
    cwd: home,
    env,
    encoding: 'utf8',
    timeout: 600000,
  });
}

test('R3: detectCredentialSource returns null with an empty environment', () => {
  withTempHome(() => {
    assert.equal(detectCredentialSource(), null);
  });
});

test('R3: detectCredentialSource identifies env credentials', () => {
  withTempHome(() => {
    process.env.HW_ACCESS_KEY = 'ENV_AK_1234567890123456';
    process.env.HW_SECRET_KEY = 'ENV_SK_1234567890123456';
    assert.equal(detectCredentialSource(), 'env');
  });
});

test('R3: detectCredentialSource identifies the S1 vault', () => {
  withTempHome(() => {
    writeGlobalCredentials({ ak: 'S1_AK_1234567890123456', sk: 'S1_SK_1234567890123456', region: 'cn-north-4' });
    assert.equal(detectCredentialSource(), 's1');
  });
});

test('R3: detectCredentialSource identifies a KooCLI profile', () => {
  withTempHome(() => {
    const path = process.env.HCLOUD_CONFIG_PATH;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(
      path,
      JSON.stringify({
        current: 'default',
        profiles: [{ name: 'default', accessKeyId: 'KOOCLI_AK_1234567890', secretAccessKey: 'KOOCLI_SK_1234567890' }],
      }),
      'utf8',
    );
    assert.equal(detectCredentialSource(), 'koocli');
  });
});

test('R3: buildInstallGuide shows guidance only when no credentials and not suppressed', () => {
  const shown = buildInstallGuide({ source: null });
  assert.equal(shown.show, true);
  assert.match(shown.text, /npx huaweicloud-devkit auth init/);
  assert.match(shown.text, /console\.huaweicloud\.com\/iam/);
  assert.match(shown.text, /--no-guide/);

  assert.equal(buildInstallGuide({ source: 'env' }).show, false);
  assert.equal(buildInstallGuide({ source: null, ci: true }).show, false);
  assert.equal(buildInstallGuide({ source: null, noGuide: true }).show, false);
  // An explicit --no-guide wins over CI, and CI=false is not "true".
  assert.equal(buildInstallGuide({ source: null, noGuide: true, ci: true }).reason, 'no-guide');
  assert.equal(isCiEnvironment({ CI: 'false' }), false);
  assert.equal(isCiEnvironment({ CI: '1' }), true);
});

test('R3: install prints the credential guide on a clean machine and exits 0', () => {
  const home = mkdtempSync(join(tmpdir(), 'issue304-install-clean-'));
  try {
    const res = runSetup(['install', '--target', 'opencode'], home);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /Installation complete/);
    assert.match(res.stdout, /未检测到可用的华为云凭证/);
    assert.match(res.stdout, /npx huaweicloud-devkit auth init/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('R3: install hides the guide when credentials are already available', () => {
  const home = mkdtempSync(join(tmpdir(), 'issue304-install-creds-'));
  try {
    const res = runSetup(['install', '--target', 'opencode'], home, {
      HW_ACCESS_KEY: 'ENV_AK_1234567890123456',
      HW_SECRET_KEY: 'ENV_SK_1234567890123456',
      HW_REGION: 'cn-north-4',
    });
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /Installation complete/);
    assert.doesNotMatch(res.stdout, /未检测到可用的华为云凭证/);
    assert.doesNotMatch(res.stdout, /配置统一凭据/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('R3: --no-guide and CI suppress the guide without failing the install', () => {
  const home = mkdtempSync(join(tmpdir(), 'issue304-install-suppressed-'));
  try {
    const noGuide = runSetup(['install', '--target', 'opencode', '--no-guide'], home);
    assert.equal(noGuide.status, 0, noGuide.stderr);
    assert.doesNotMatch(noGuide.stdout, /未检测到可用的华为云凭证/);

    const ci = runSetup(['install', '--target', 'opencode'], home, { CI: '1' });
    assert.equal(ci.status, 0, ci.stderr);
    assert.doesNotMatch(ci.stdout, /未检测到可用的华为云凭证/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('R2: auth status reports the temporary STS source and remaining validity', () => {
  const home = mkdtempSync(join(tmpdir(), 'issue304-status-'));
  try {
    const expiresAt = Math.floor(Date.now() / 1000) + 3600;
    const token = Buffer.from(JSON.stringify({ exp: expiresAt })).toString('base64url');
    const res = runSetup(['auth', 'status', '--target', 'all'], home, {
      HW_ACCESS_KEY: 'ENV_AK_1234567890123456',
      HW_SECRET_KEY: 'ENV_SK_1234567890123456',
      HW_SECURITY_TOKEN: token,
      HW_REGION: 'cn-north-4',
    });
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /Credential source: temporary-sts/);
    assert.match(res.stdout, /Resolution layer: 环境变量/);
    assert.match(res.stdout, /Temporary STS: valid/);
    assert.match(res.stdout, /Remaining: \d+/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('R2: auth status flags an expired temporary STS and shows the renewal entry', () => {
  const home = mkdtempSync(join(tmpdir(), 'issue304-status-expired-'));
  try {
    const expiresAt = Math.floor(Date.now() / 1000) - 60;
    const token = Buffer.from(JSON.stringify({ exp: expiresAt })).toString('base64url');
    const res = runSetup(['auth', 'status', '--target', 'all'], home, {
      HW_ACCESS_KEY: 'ENV_AK_1234567890123456',
      HW_SECRET_KEY: 'ENV_SK_1234567890123456',
      HW_SECURITY_TOKEN: token,
      HW_REGION: 'cn-north-4',
    });
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /Temporary STS: expired/);
    assert.match(res.stdout, /请续期/);
    assert.match(res.stdout, /auth init/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('R3: credential detection never mutates the vault', () => {
  withTempHome((home) => {
    writeGlobalCredentials({ ak: 'S1_AK_1234567890123456', sk: 'S1_SK_1234567890123456', region: 'cn-north-4' });
    const before = readFileSync(globalCredentialsPath(), 'utf8');
    detectCredentialSource();
    const after = readFileSync(globalCredentialsPath(), 'utf8');
    assert.equal(after, before);
    assert.equal(readGlobalCredentials().ak, 'S1_AK_1234567890123456');
    assert.ok(home);
  });
});
