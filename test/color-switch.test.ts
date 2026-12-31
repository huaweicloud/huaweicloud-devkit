import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { fixtureDir } from './fixture-dir.ts';
import { createPalette, resolveColorEnabled } from '../plugins/huaweicloud-core/src/lib/color.ts';

// The centralized color switch (#902): NO_COLOR (set, any value) >
// FORCE_COLOR (0/false off, otherwise on) > non-TTY auto-off > default TTY
// keeps colors. The byte-level CLI assertions run the real installer entry
// (bin/setup.cjs -> dist/setup-cli.js) over stdout/stderr pipes.

const root = fileURLToPath(new URL('..', import.meta.url));
const setupCli = join(root, 'bin', 'setup.cjs');
const ESC = '\x1b[';

test('resolveColorEnabled follows the precedence matrix', () => {
  assert.equal(resolveColorEnabled({ env: {}, isTTY: false }), false);
  assert.equal(resolveColorEnabled({ env: {}, isTTY: true }), true);

  assert.equal(resolveColorEnabled({ env: { NO_COLOR: '1' }, isTTY: true }), false);
  assert.equal(resolveColorEnabled({ env: { NO_COLOR: '0' }, isTTY: true }), false);
  assert.equal(resolveColorEnabled({ env: { NO_COLOR: '' }, isTTY: true }), false);
  assert.equal(resolveColorEnabled({ env: { NO_COLOR: '1' }, isTTY: false }), false);

  assert.equal(resolveColorEnabled({ env: { FORCE_COLOR: '1' }, isTTY: false }), true);
  assert.equal(resolveColorEnabled({ env: { FORCE_COLOR: 'true' }, isTTY: false }), true);
  assert.equal(resolveColorEnabled({ env: { FORCE_COLOR: '0' }, isTTY: true }), false);
  assert.equal(resolveColorEnabled({ env: { FORCE_COLOR: 'false' }, isTTY: true }), false);

  assert.equal(resolveColorEnabled({ env: { NO_COLOR: '1', FORCE_COLOR: '1' }, isTTY: true }), false);
  assert.equal(resolveColorEnabled({ env: { NO_COLOR: '', FORCE_COLOR: '1' }, isTTY: false }), false);
});

test('createPalette paints only when enabled and resets after the text', () => {
  const on = createPalette({ env: {}, isTTY: true });
  assert.equal(on.enabled, true);
  assert.equal(on.paint('33', 'hello'), '\x1b[33mhello\x1b[0m');
  assert.equal(on.paint('1;33', 'hi'), '\x1b[1;33mhi\x1b[0m');

  const off = createPalette({ env: { NO_COLOR: '1' }, isTTY: true });
  assert.equal(off.enabled, false);
  assert.equal(off.paint('33', 'hello'), 'hello');
});

test('createPalette keeps colors on a default TTY and honors per-stream isTTY', () => {
  const tty = createPalette({ env: {}, isTTY: true });
  assert.equal(tty.paint('32', 'OK'), '\x1b[32mOK\x1b[0m');

  const stdoutPipe = createPalette({ env: {}, isTTY: false });
  assert.equal(stdoutPipe.paint('32', 'OK'), 'OK');
});

interface CliResult {
  stdout: string;
  stderr: string;
  status: number | null;
}

function runAuthInit(overrides: NodeJS.ProcessEnv): CliResult {
  const home = fixtureDir('color-switch-');
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    HOMEDRIVE: home.slice(0, 2),
    HOMEPATH: home.slice(2),
    HUAWEICLOUD_HOME: join(home, '.config', 'huaweicloud'),
  };
  for (const key of ['NO_COLOR', 'FORCE_COLOR', 'HW_ACCESS_KEY', 'HW_SECRET_KEY', 'HW_SECURITY_TOKEN']) {
    delete env[key];
  }
  Object.assign(env, overrides);
  const result = spawnSync(process.execPath, [setupCli, 'auth', 'init'], {
    cwd: root,
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 60000,
  });
  return { stdout: result.stdout ?? '', stderr: result.stderr ?? '', status: result.status };
}

function assertNoColorBytes(result: CliResult, label: string) {
  assert.ok(result.stdout.includes('HuaweiCloud DevKit Unified Authentication Setup'), `${label}: stdout ran`);
  assert.ok(result.stderr.includes('Non-interactive session detected'), `${label}: stderr ran`);
  assert.equal(result.stdout.includes(ESC), false, `${label}: stdout has no ANSI bytes`);
  assert.equal(result.stderr.includes(ESC), false, `${label}: stderr has no ANSI bytes`);
}

test('CLI bytes drop ANSI under NO_COLOR=1 / NO_COLOR=0 / NO_COLOR= empty', () => {
  for (const value of ['1', '0', '']) {
    assertNoColorBytes(runAuthInit({ NO_COLOR: value }), `NO_COLOR=${JSON.stringify(value)}`);
  }
});

test('CLI bytes drop ANSI when not a TTY and no override is set', () => {
  assertNoColorBytes(runAuthInit({}), 'default non-TTY');
});

test('CLI bytes keep ANSI under FORCE_COLOR=1 and NO_COLOR wins over FORCE_COLOR', () => {
  const forced = runAuthInit({ FORCE_COLOR: '1' });
  assert.ok(forced.stdout.includes(ESC), 'FORCE_COLOR=1: stdout carries ANSI bytes');
  assert.ok(forced.stderr.includes(ESC), 'FORCE_COLOR=1: stderr carries ANSI bytes');

  assertNoColorBytes(runAuthInit({ NO_COLOR: '1', FORCE_COLOR: '1' }), 'NO_COLOR + FORCE_COLOR');
});
