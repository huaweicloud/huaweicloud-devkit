import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { pkg, run } from './agent-install-harness.ts';
import { fixtureDir } from './fixture-dir.ts';

function installOpencode(home: string, cwd: string): void {
  const res = run('opencode', home, cwd, 'install');
  assert.equal(res.status, 0, res.stderr);
}

function statusOutput(home: string, cwd: string): string {
  const res = run('opencode', home, cwd, 'status');
  assert.equal(res.status, 0, res.stderr);
  return res.stdout;
}

test('status shows installed devkit version matching the version command', () => {
  const home = fixtureDir('ai-home-');
  const cwd = fixtureDir('ai-proj-');
  try {
    installOpencode(home, cwd);

    const stdout = statusOutput(home, cwd);
    const versionLine = stdout.match(/Version:\s*(\S+)/);
    assert.ok(versionLine, `expected a Version line in status output:\n${stdout}`);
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
    const stdout = statusOutput(home, cwd);
    assert.doesNotMatch(stdout, /Version:/);
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(cwd, { recursive: true, force: true });
  }
});

test('status marks an installed agent unknown when package.json is missing or unreadable', () => {
  const home = fixtureDir('ai-home-');
  const cwd = fixtureDir('ai-proj-');
  try {
    installOpencode(home, cwd);
    const packageJson = join(home, '.config', 'opencode', 'huaweicloud-plugins', 'package.json');

    rmSync(packageJson, { force: true });
    assert.match(statusOutput(home, cwd), /Version:\s*unknown/);

    writeFileSync(packageJson, '{ invalid json');
    assert.match(statusOutput(home, cwd), /Version:\s*unknown/);
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(cwd, { recursive: true, force: true });
  }
});
