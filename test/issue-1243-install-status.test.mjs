import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import {
  AGENT_STATE,
  AGENT_STATE_ORDER,
  ENTRY_STATE,
  agentState,
  artifact,
  doctorSkipText,
  info,
  note,
  renderEntry,
  skipDetailSuffix,
  skippedCapability,
  sortByAgentState,
  summarizeAgents,
} from '../plugins/huaweicloud-core/src/status-model.mjs';

// ---------------------------------------------------------------------------
// #1243 — `status` / `doctor` must tell a version-gated optional capability
// skip apart from a broken install. Before the structured status model,
// cmdStatus() re-read the rendered text (/Installed/ vs /Not installed|not
// found/i), so a single skipped optional line collapsed the whole agent into
// 「部分安装」.
// ---------------------------------------------------------------------------

const root = fileURLToPath(new URL('..', import.meta.url));
const setupCli = join(root, 'bin', 'setup.cjs');

const UPGRADE_HINT = '升级 OpenCode 到 >= 2.0.0 后重新执行 npx huaweicloud-devkit install --target opencode';

function skippedGate({ currentVersion = '1.19.2' } = {}) {
  return skippedCapability({
    label: 'Shell safety gate',
    agentLabel: 'OpenCode',
    minVersion: '2.0.0',
    currentVersion,
    enableHint: UPGRADE_HINT,
  });
}

describeModel();
describeStatusCli();
describeDoctorCli();

// ---------------------------------------------------------------------------
// The pure model
// ---------------------------------------------------------------------------

function describeModel() {
  test('core entries decide installed / partial / not / unknown (#1243)', () => {
    const core = (ok, label = 'MCP Server') => artifact(label, ok);

    assert.equal(agentState([core(true), artifact('Safety Policy', true)]), AGENT_STATE.INSTALLED);
    assert.equal(agentState([core(true), artifact('Safety Policy', false)]), AGENT_STATE.PARTIAL);
    assert.equal(agentState([core(false), artifact('Safety Policy', false)]), AGENT_STATE.NOT);
    assert.equal(agentState([]), AGENT_STATE.UNKNOWN);
    // A section made only of non-classifying lines keeps the old "unknown" verdict.
    assert.equal(agentState([info('MCP config', 'Configured')]), AGENT_STATE.UNKNOWN);
  });

  test('a deliberately skipped optional capability keeps the agent installed (#1243)', () => {
    // Exactly the OpenCode 1.19.2 report: every core artifact is present, only
    // the shell safety gate was skipped because of the 2.0.0 floor.
    const entries = [
      artifact('MCP Server', true),
      artifact('Safety Policy', true),
      artifact('Skills', true, { installedText: '8 installed' }),
      skippedGate(),
    ];
    assert.equal(agentState(entries), AGENT_STATE.INSTALLED_OPTIONAL);
    // The old regex classifier would have called this "partial" — that is the bug.
    assert.notEqual(agentState(entries), AGENT_STATE.PARTIAL);
  });

  test('an optional capability that is declared but absent is still a real gap (#1243)', () => {
    const entries = [artifact('MCP Server', true), artifact('Shell safety gate', false)];
    assert.equal(agentState(entries), AGENT_STATE.PARTIAL);
  });

  test('a skipped capability never masks a missing core artifact (#1243)', () => {
    const entries = [artifact('MCP Server', false), artifact('Safety Policy', true), skippedGate()];
    assert.equal(agentState(entries), AGENT_STATE.PARTIAL);
  });

  test('skipped capability detail carries reason, version floor and upgrade advice (#1243)', () => {
    const detail = skipDetailSuffix(skippedGate());
    assert.match(detail, /可选能力未启用/);
    assert.match(detail, /OpenCode 1\.19\.2/);
    assert.match(detail, />= 2\.0\.0/);
    assert.match(detail, /升级/);
    assert.match(detail, /核心安装未受影响/);

    // An unverifiable opencode still gets a reason and the same floor.
    const unknown = skipDetailSuffix(skippedGate({ currentVersion: null }));
    assert.match(unknown, /无法确认 OpenCode 版本/);
    assert.match(unknown, />= 2\.0\.0/);
  });

  test('renderEntry keeps the status line shape and appends the skip reason (#1243)', () => {
    const installed = renderEntry(artifact('MCP Server', true));
    assert.equal(installed, '  MCP Server: \x1b[32mInstalled\x1b[0m');

    const skipped = renderEntry(skippedGate());
    assert.ok(skipped.startsWith('  Shell safety gate: '));
    assert.match(skipped, /Not installed/);
    assert.match(skipped, />= 2\.0\.0/);

    // Whole-line notes (e.g. `Codex CLI not found.`) keep their bare shape.
    assert.equal(renderEntry(note('Codex CLI not found.')), '  Codex CLI not found.');
  });

  test('doctorSkipText states the floor and the upgrade path (#1243)', () => {
    const text = doctorSkipText(skippedGate());
    assert.match(text, /Shell safety gate/);
    assert.match(text, /requires OpenCode >= 2\.0\.0/);
    assert.match(text, /current 1\.19\.2/);
    assert.match(text, /install --target opencode/);

    assert.match(doctorSkipText(skippedGate({ currentVersion: null })), /current version unknown/);
  });

  test('summary groups installed-optional between installed and partial (#1243)', () => {
    assert.deepEqual(AGENT_STATE_ORDER, { installed: 0, 'installed-optional': 1, partial: 2, unknown: 3, not: 4 });

    const results = [
      { name: 'AtomCode', state: AGENT_STATE.NOT },
      { name: 'OpenCode', state: AGENT_STATE.INSTALLED_OPTIONAL },
      { name: 'CodeArts', state: AGENT_STATE.INSTALLED },
      { name: 'DSH', state: AGENT_STATE.PARTIAL },
    ];
    assert.deepEqual(summarizeAgents(results), [
      '已安装: CodeArts',
      '已安装（可选能力未启用）: OpenCode',
      '部分安装: DSH',
      '未安装: AtomCode',
    ]);
    assert.deepEqual(
      sortByAgentState(results).map((r) => r.name),
      ['CodeArts', 'OpenCode', 'DSH', 'AtomCode'],
    );
  });

  test('entry factories expose their state explicitly (#1243)', () => {
    assert.equal(artifact('X', true).state, ENTRY_STATE.INSTALLED);
    assert.equal(artifact('X', false).state, ENTRY_STATE.MISSING);
    assert.equal(skippedGate().state, ENTRY_STATE.SKIPPED);
    assert.equal(info('X', 'v').state, ENTRY_STATE.INFO);
    assert.equal(skippedGate().required, false);
    assert.equal(artifact('X', true).required, true);
  });
}

// ---------------------------------------------------------------------------
// CLI: `status` on a fake HOME with a controlled opencode version
// ---------------------------------------------------------------------------

function makeEnv(home, extra = {}) {
  const env = {
    ...process.env,
    USERPROFILE: home,
    HOME: home,
    HERMES_HOME: join(home, '.hermes'),
    HUAWEICLOUD_DEVKIT_SKIP_OFFICEACE_DETECT: '1',
    HUAWEICLOUD_DEVKIT_SKIP_UPDATE: '1',
  };
  for (const key of ['ATOMCODE_HOME', 'DSH_HOME', 'HUAWEICLOUD_HOME', 'HCLOUD_BIN', 'OPENCODE_HOME']) {
    delete env[key];
  }
  return { ...env, ...extra };
}

// A fake `opencode` binary so the version probe is deterministic instead of
// depending on whatever the machine happens to have installed.
function fakeOpenCodeBin(baseDir, version) {
  const binDir = join(baseDir, 'fake-bin');
  mkdirSync(binDir, { recursive: true });
  const commandPath = join(binDir, process.platform === 'win32' ? 'opencode.cmd' : 'opencode');
  if (process.platform === 'win32') {
    writeFileSync(commandPath, `@echo off\r\necho ${version}\r\n`, 'utf8');
  } else {
    writeFileSync(commandPath, `#!/usr/bin/env sh\necho ${version}\n`, 'utf8');
    chmodSync(commandPath, 0o755);
  }
  return binDir;
}

function seedOpenCodeHome(home, { mcpServer = true, safetyPolicy = true, skills = 1 } = {}) {
  const pluginsDir = join(home, '.config', 'opencode', 'huaweicloud-plugins');
  mkdirSync(join(pluginsDir, 'src'), { recursive: true });
  mkdirSync(join(pluginsDir, 'safety'), { recursive: true });
  if (mcpServer) writeFileSync(join(pluginsDir, 'src', 'mcp-server.mjs'), '// stub\n', 'utf8');
  if (safetyPolicy) writeFileSync(join(pluginsDir, 'safety', 'policy.json'), '{}\n', 'utf8');
  for (let i = 0; i < skills; i++) {
    mkdirSync(join(home, '.config', 'opencode', 'skills', `huaweicloud-test-${i}`), { recursive: true });
    writeFileSync(join(home, '.config', 'opencode', 'skills', `huaweicloud-test-${i}`, 'SKILL.md'), '---\n', 'utf8');
  }
  writeFileSync(
    join(home, '.config', 'opencode', 'opencode.json'),
    JSON.stringify({ mcp: { servers: { 'huaweicloud-devkit': { command: 'node' } } } }),
    'utf8',
  );
}

function runCli(home, binDir, args, extraEnv = {}) {
  const res = spawnSync(process.execPath, [setupCli, ...args], {
    cwd: root,
    env: makeEnv(home, { PATH: `${binDir}${delimiter}${process.env.PATH || ''}`, ...extraEnv }),
    encoding: 'utf8',
    timeout: 180000,
  });
  assert.equal(res.status, 0, `cli exited ${res.status}\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`);
  return res.stdout;
}

// Strip SGR colour codes without a control-character regex (eslint no-control-regex).
function stripAnsi(text) {
  return text.replace(/\[[0-9;]*m/g, '').replaceAll('\x1b', '');
}

function summaryLine(stdout) {
  return (
    stdout
      .split('\n')
      .map((line) => stripAnsi(line))
      .find((line) => /^(已安装|部分安装|未安装)/.test(line.trim()))
      ?.trim() || ''
  );
}

function lineContaining(stdout, needle) {
  return (
    stdout
      .split('\n')
      .map((line) => stripAnsi(line))
      .find((line) => line.includes(needle)) || ''
  );
}

function describeStatusCli() {
  test(
    'status reports OpenCode 1.19.2 as installed-with-optional-disabled, not partial (#1243)',
    { skip: process.platform === 'win32' },
    () => {
      const home = mkdtempSync(join(tmpdir(), 'i1243-home-'));
      try {
        seedOpenCodeHome(home);
        const binDir = fakeOpenCodeBin(home, '1.19.2');
        const stdout = runCli(home, binDir, ['status', '--target', 'opencode']);

        assert.match(summaryLine(stdout), /^已安装（可选能力未启用）: OpenCode$/);
        assert.doesNotMatch(stdout, /部分安装/, 'a version-gated optional skip must not read as a partial install');
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    },
  );

  test(
    'status detail line explains the skip with the 2.0.0 floor and the upgrade path (#1243)',
    { skip: process.platform === 'win32' },
    () => {
      const home = mkdtempSync(join(tmpdir(), 'i1243-home-'));
      try {
        seedOpenCodeHome(home);
        const binDir = fakeOpenCodeBin(home, '1.19.2');
        const stdout = runCli(home, binDir, ['status', '--target', 'opencode']);

        const gateLine = lineContaining(stdout, 'Shell safety gate');
        assert.ok(gateLine, `missing the shell safety gate line:\n${stdout}`);
        assert.match(gateLine, /Not installed/);
        assert.match(gateLine, /OpenCode 1\.19\.2/);
        assert.match(gateLine, />= 2\.0\.0/);
        assert.match(gateLine, /升级/);
        assert.match(gateLine, /--target opencode/);
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    },
  );

  test(
    'status keeps OpenCode >= 2.0.0 as plain installed — no regression (#1243)',
    { skip: process.platform === 'win32' },
    () => {
      const home = mkdtempSync(join(tmpdir(), 'i1243-home-'));
      try {
        seedOpenCodeHome(home);
        const binDir = fakeOpenCodeBin(home, '2.0.0');
        const stdout = runCli(home, binDir, ['status', '--target', 'opencode']);

        assert.match(summaryLine(stdout), /^已安装: OpenCode$/);
        assert.doesNotMatch(stdout, /可选能力未启用/, 'a satisfied floor must not report a disabled capability');
        assert.doesNotMatch(stdout, /部分安装/);
        // This code line does not ship the gate adapter, so there is nothing to
        // report once the host satisfies the floor (see spec R5).
        assert.doesNotMatch(stdout, /Shell safety gate/);
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    },
  );

  test(
    'status still calls a genuinely missing MCP server a partial install (#1243)',
    { skip: process.platform === 'win32' },
    () => {
      const home = mkdtempSync(join(tmpdir(), 'i1243-home-'));
      try {
        seedOpenCodeHome(home, { mcpServer: false });
        const binDir = fakeOpenCodeBin(home, '1.19.2');
        const stdout = runCli(home, binDir, ['status', '--target', 'opencode']);

        assert.match(summaryLine(stdout), /^部分安装: OpenCode$/);
        assert.match(lineContaining(stdout, 'MCP Server'), /Not installed/);
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    },
  );

  test(
    'status still reports a fully absent agent as not installed (#1243)',
    { skip: process.platform === 'win32' },
    () => {
      const home = mkdtempSync(join(tmpdir(), 'i1243-home-'));
      try {
        const binDir = fakeOpenCodeBin(home, '1.19.2');
        const stdout = runCli(home, binDir, ['status', '--target', 'opencode']);

        assert.match(summaryLine(stdout), /^未安装: OpenCode$/);
        // An agent that is not installed at all carries no optional-capability noise.
        assert.doesNotMatch(stdout, /Shell safety gate/);
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    },
  );
}

// ---------------------------------------------------------------------------
// CLI: `doctor`
// ---------------------------------------------------------------------------

function describeDoctorCli() {
  test(
    'doctor reports the skipped safety gate as SKIP with reason and upgrade advice (#1243)',
    { skip: process.platform === 'win32' },
    () => {
      const home = mkdtempSync(join(tmpdir(), 'i1243-home-'));
      try {
        seedOpenCodeHome(home);
        const binDir = fakeOpenCodeBin(home, '1.19.2');
        const stdout = runCli(home, binDir, ['doctor']);

        const skipLine = lineContaining(stdout, '[SKIP]');
        assert.ok(skipLine, `doctor printed no SKIP line:\n${stdout}`);
        assert.match(skipLine, /Shell safety gate/);
        assert.match(skipLine, />= 2\.0\.0/);
        assert.match(skipLine, /current 1\.19\.2/);
        assert.match(skipLine, /--target opencode/);

        // A deliberate skip is never a failure, and it shows up in the tally.
        assert.doesNotMatch(stdout, /\[FAIL\] Shell safety gate/);
        assert.match(lineContaining(stdout, 'Results:'), /\d+ skip/);
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    },
  );

  test('doctor still fails a genuinely missing MCP server (#1243)', { skip: process.platform === 'win32' }, () => {
    const home = mkdtempSync(join(tmpdir(), 'i1243-home-'));
    try {
      const binDir = fakeOpenCodeBin(home, '2.0.0');
      const stdout = runCli(home, binDir, ['doctor']);

      assert.match(stdout, /\[FAIL\].*MCP server installed/);
      // Nothing to skip when the agent is absent entirely.
      assert.doesNotMatch(stdout, /\[SKIP\] Shell safety gate/);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
}
