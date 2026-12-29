import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { pkg, run } from './agent-install-harness.ts';
import { fixtureDir } from './fixture-dir.ts';

test('status shows installed devkit version matching the version command', () => {
  const home = fixtureDir('ai-home-');
  const cwd = fixtureDir('ai-proj-');
  try {
    const installed = run('opencode', home, cwd, 'install');
    assert.equal(installed.status, 0, installed.stderr);

    const status = run('opencode', home, cwd, 'status');
    assert.equal(status.status, 0, status.stderr);
    const versionLine = status.stdout.match(/Version:\s*(\S+)/);
    assert.ok(versionLine, `expected a Version line in status output:\n${status.stdout}`);
    assert.equal(versionLine[1], pkg.version);

    const versionCmd = run('opencode', home, cwd, 'version');
    assert.equal(versionCmd.status, 0, versionCmd.stderr);
    assert.ok(
      versionCmd.stdout.includes(`OpenCode: ${pkg.version}`),
      `expected version command to report the same version:\n${versionCmd.stdout}`,
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(cwd, { recursive: true, force: true });
  }
});

test('status omits a version line when the agent is not installed', () => {
  const home = fixtureDir('ai-home-');
  const cwd = fixtureDir('ai-proj-');
  try {
    const status = run('opencode', home, cwd, 'status');
    assert.equal(status.status, 0, status.stderr);
    assert.doesNotMatch(status.stdout, /Version:/);
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(cwd, { recursive: true, force: true });
  }
});

test('status marks an installed agent unknown when package.json is missing or unreadable', () => {
  const home = fixtureDir('ai-home-');
  const cwd = fixtureDir('ai-proj-');
  try {
    const installed = run('opencode', home, cwd, 'install');
    assert.equal(installed.status, 0, installed.stderr);
    const packageJson = join(home, '.config', 'opencode', 'huaweicloud-plugins', 'package.json');

    rmSync(packageJson, { force: true });
    const missing = run('opencode', home, cwd, 'status');
    assert.equal(missing.status, 0, missing.stderr);
    assert.match(missing.stdout, /Version:\s*unknown/);

    writeFileSync(packageJson, '{ invalid json');
    const corrupt = run('opencode', home, cwd, 'status');
    assert.equal(corrupt.status, 0, corrupt.stderr);
    assert.match(corrupt.stdout, /Version:\s*unknown/);
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(cwd, { recursive: true, force: true });
  }
});