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
  detectCredentialSourceDetail,
  isCiEnvironment,
} from '../plugins/huaweicloud-core/src/auth/install-guide.mjs';
import {
  clearRuntimeCredentials,
  globalCredentialsPath,
  readGlobalCredentials,
  resolveCredentials,
  setRuntimeCredentials,
  writeGlobalCredentials,
} from '../plugins/huaweicloud-core/src/auth/credentials.mjs';
import { getAuthStatus } from '../plugins/huaweicloud-core/src/auth/service.mjs';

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
    // #304 R2: the source line is the six-layer resolution enum, not the vault
    // storage form, so it agrees with the resolution layer below it.
    assert.match(res.stdout, /Credential source: env/);
    assert.match(res.stdout, /Resolution layer: 环境变量\(HW_ACCESS_KEY\/HW_SECRET_KEY\) \(temporary STS\)/);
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

// --- Layer coverage: every layer of the six-layer chain must be reportable ---

test('R2: detectCredentialSource reports the runtime layer', () => {
  withTempHome(() => {
    setRuntimeCredentials('RT_AK_1234567890123456', 'RT_SK_1234567890123456', '', 'cn-north-4');
    assert.equal(detectCredentialSource(), 'runtime');
  });
});

test('R2: detectCredentialSource reports the session S1 layer and lets it win over env', () => {
  withTempHome(() => {
    writeGlobalCredentials({
      ak: 'SESS_AK_1234567890123456',
      sk: 'SESS_SK_1234567890123456',
      region: 'cn-north-4',
      configuredBySession: true,
    });
    process.env.HW_ACCESS_KEY = 'ENV_AK_1234567890123456';
    process.env.HW_SECRET_KEY = 'ENV_SK_1234567890123456';
    assert.equal(detectCredentialSource(), 's1-session');
    // Same precedence the runtime applies: the session vault outranks env.
    assert.equal(resolveCredentials().ak, 'SESS_AK_1234567890123456');
  });
});

test('R2: codearts layer is only reported inside a CodeArts context', () => {
  withTempHome((home) => {
    const codeartsDir = join(home, '.codeartsdoer', 'mcp');
    mkdirSync(codeartsDir, { recursive: true });
    writeFileSync(
      join(codeartsDir, 'mcp_settings.json'),
      JSON.stringify({
        mcpServers: {
          'huaweicloud-devkit': {
            env: { HW_ACCESS_KEY: 'CODEARTS_AK_123456789', HW_SECRET_KEY: 'CODEARTS_SK_123456789' },
          },
        },
      }),
      'utf8',
    );
    // Inside the context (marker dir present under HOME) the layer resolves.
    assert.equal(detectCredentialSource(), 'codearts');
    assert.equal(resolveCredentials().ak, 'CODEARTS_AK_123456789');

    // Same settings, but no CodeArts context marker anywhere: the runtime would
    // not use them either, so the installer must not stay silent on their behalf.
    const projectDir = join(home, 'project');
    const projectSettings = join(projectDir, '.codeartsdoer', 'mcp');
    mkdirSync(projectSettings, { recursive: true });
    writeFileSync(
      join(projectSettings, 'mcp_settings.json'),
      JSON.stringify({
        mcpServers: {
          'huaweicloud-devkit': {
            env: { HW_ACCESS_KEY: 'CODEARTS_AK_123456789', HW_SECRET_KEY: 'CODEARTS_SK_123456789' },
          },
        },
      }),
      'utf8',
    );
    rmSync(join(home, '.codeartsdoer'), { recursive: true, force: true });
    process.env.CODEARTS_PROJECT_DIR = projectDir;

    // The test process runs from the repo root, which carries a tracked
    // .codeartsdoer/ marker; step out of it so "no context" is real.
    const previousCwd = process.cwd();
    process.chdir(home);
    try {
      assert.equal(detectCredentialSource(), null);
      assert.equal(resolveCredentials({ allowMissing: true }), null);
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test('R2: cross-layer pairing is detected and shown, not mis-reported as missing', () => {
  withTempHome(() => {
    writeGlobalCredentials({ ak: 'S1_AK_1234567890123456', sk: 'S1_SK_1234567890123456', region: 'cn-north-4' });
    // Half-configured env: the runtime completes the SK from the vault.
    process.env.HW_ACCESS_KEY = 'ENV_ONLY_AK_1234567890';
    assert.equal(detectCredentialSource(), 'env');
    const detail = detectCredentialSourceDetail();
    assert.equal(detail.akSource, 'env');
    assert.equal(detail.skSource, 's1');
    assert.equal(detail.mixed, true);
    assert.equal(resolveCredentials().sk, 'S1_SK_1234567890123456');
    // Usable credentials => no onboarding guidance.
    assert.equal(buildInstallGuide({ source: detectCredentialSource() }).show, false);
  });
});

test('R2: source detection never disagrees with runtime resolution', () => {
  // KooCLI profiles are the documented exception: `hcloud` consumes them itself
  // instead of the in-process signer, so they are layer 6 of detection only.
  const setups = [
    ['empty', () => {}],
    [
      'env pair',
      () => setupEnv({ HW_ACCESS_KEY: 'ENV_AK_1234567890123456', HW_SECRET_KEY: 'ENV_SK_1234567890123456' }),
    ],
    ['env AK only', () => setupEnv({ HW_ACCESS_KEY: 'ENV_AK_1234567890123456' })],
    ['env SK only', () => setupEnv({ HW_SECRET_KEY: 'ENV_SK_1234567890123456' })],
    ['vault', () => writeGlobalCredentials({ ak: 'S1_AK_1234567890123456', sk: 'S1_SK_1234567890123456' })],
    [
      'vault SK + env AK',
      () => {
        writeGlobalCredentials({ ak: 'S1_AK_1234567890123456', sk: 'S1_SK_1234567890123456' });
        setupEnv({ HW_ACCESS_KEY: 'ENV_AK_1234567890123456' });
      },
    ],
    [
      'session vault + env triplet',
      () => {
        writeGlobalCredentials({
          ak: 'SESS_AK_1234567890123456',
          sk: 'SESS_SK_1234567890123456',
          configuredBySession: true,
        });
        setupEnv({
          HW_ACCESS_KEY: 'ENV_AK_1234567890123456',
          HW_SECRET_KEY: 'ENV_SK_1234567890123456',
          HW_SECURITY_TOKEN: 'ENV_TOKEN_1234567890',
        });
      },
    ],
    [
      'placeholder env only',
      () => setupEnv({ HW_ACCESS_KEY: '<HW_ACCESS_KEY>', HW_SECRET_KEY: '${HW_SECRET_KEY}' }),
    ],
  ];

  for (const [name, setup] of setups) {
    withTempHome(() => {
      setup();
      const source = detectCredentialSource();
      let resolved;
      try {
        resolved = resolveCredentials({ allowMissing: true });
      } catch {
        resolved = null;
      }
      assert.equal(
        source === null,
        resolved === null,
        `${name}: detection reported ${String(source)} but resolution was ${resolved === null ? 'missing' : 'usable'}`,
      );
    });
  }
});

function setupEnv(values) {
  for (const [key, value] of Object.entries(values)) process.env[key] = value;
}

test('R2: auth status prints the resolution source for the vault and for koocli', () => {
  withTempHome(() => {
    writeGlobalCredentials({ ak: 'S1_AK_1234567890123456', sk: 'S1_SK_1234567890123456', region: 'cn-north-4' });
    const vaultStatus = getAuthStatus('all');
    assert.equal(vaultStatus.credentialSource, 's1');
    assert.equal(vaultStatus.credentialSourceLabel, '已保存凭据(S1)');
    // Storage-form taxonomy stays available for programmatic consumers.
    assert.equal(vaultStatus.credentialPanel.activeSource, 's1-persistent');

    rmSync(globalCredentialsPath(), { force: true });
    const configPath = process.env.HCLOUD_CONFIG_PATH;
    mkdirSync(dirname(configPath), { recursive: true });
    writeFileSync(
      configPath,
      JSON.stringify({
        current: 'default',
        profiles: [{ name: 'default', accessKeyId: 'KOOCLI_AK_1234567890', secretAccessKey: 'KOOCLI_SK_1234567890' }],
      }),
      'utf8',
    );
    const koocliStatus = getAuthStatus('all');
    assert.equal(koocliStatus.credentialSource, 'koocli');
    assert.equal(koocliStatus.credentialPanel.activeSource, 'none');
  });
});

test('R2: auth status never reports none while a resolution layer supplies credentials', () => {
  const home = mkdtempSync(join(tmpdir(), 'issue304-status-layer-'));
  try {
    writeGlobalCredentialsAt(home, {
      ak: 'S1_AK_1234567890123456',
      sk: 'S1_SK_1234567890123456',
      region: 'cn-north-4',
    });
    const res = runSetup(['auth', 'status', '--target', 'all'], home, { HUAWEICLOUD_HOME: home });
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /Credential source: s1/);
    assert.match(res.stdout, /Resolution layer: 已保存凭据\(S1\) \(permanent, no expiry\)/);
    assert.doesNotMatch(res.stdout, /Credential source: none/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

function writeGlobalCredentialsAt(home, credentials) {
  const path = join(home, '.config', 'huaweicloud', 'credentials.json');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(credentials), { encoding: 'utf8', mode: 0o600 });
}

test('R2: auth status flags a temporary STS inside the 5-minute expiring window', () => {
  const home = mkdtempSync(join(tmpdir(), 'issue304-status-soon-'));
  try {
    // Fixed clock relative to "now": the assertion is a status class, not a
    // millisecond-exact timestamp, so it cannot flake on scheduler drift.
    const expiresAt = Math.floor(Date.now() / 1000) + 120;
    const token = Buffer.from(JSON.stringify({ exp: expiresAt })).toString('base64url');
    const res = runSetup(['auth', 'status', '--target', 'all'], home, {
      HW_ACCESS_KEY: 'ENV_AK_1234567890123456',
      HW_SECRET_KEY: 'ENV_SK_1234567890123456',
      HW_SECURITY_TOKEN: token,
      HW_REGION: 'cn-north-4',
    });
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /Temporary STS: expiring_soon/);
    assert.match(res.stdout, /Remaining: [0-9]+m/);
    assert.match(res.stdout, /请续期/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('R3: --no-guide is documented in the CLI help', () => {
  const home = mkdtempSync(join(tmpdir(), 'issue304-help-'));
  try {
    const res = runSetup(['help'], home);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /--no-guide/);
    assert.match(res.stdout, /install --no-guide/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
