import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

const hookPath = join(process.cwd(), 'plugins', 'huaweicloud-core', 'hooks', 'huaweicloud-safety.py');
const pythonBin = process.platform === 'win32' ? 'python' : 'python3';

function runHook(payload) {
  return spawnSync(pythonBin, [hookPath], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
  });
}

function pythonUnavailable(result) {
  return result.error?.code === 'ENOENT';
}

test('python hook file exists', () => {
  assert.ok(existsSync(hookPath));
});

test('python hook blocks public admin port through shared rules', () => {
  const result = runHook({
    tool_name: 'mcp__huaweicloud__create_security_group_rule',
    tool_input: {
      command:
        'hcloud VPC CreateSecurityGroupRule --security_group_rule.port_range_min=22 --security_group_rule.remote_ip_prefix=0.0.0.0/0',
    },
  });
  if (pythonUnavailable(result)) return;

  assert.equal(result.status, 0);
  const output = JSON.parse(result.stdout);
  assert.equal(output.hookSpecificOutput.permissionDecision, 'deny');
  assert.match(output.hookSpecificOutput.permissionDecisionReason, /public|port|internet/i);
});

test('python hook still blocks credential files', () => {
  const result = runHook({
    tool_name: 'Bash',
    tool_input: { command: 'Get-Content ~/.hcloud/config.json' },
  });
  if (pythonUnavailable(result)) return;

  assert.equal(result.status, 0);
  const output = JSON.parse(result.stdout);
  assert.equal(output.hookSpecificOutput.permissionDecision, 'deny');
  assert.match(output.hookSpecificOutput.permissionDecisionReason, /credential|profile/i);
});

test('python hook blocks encoded shell payload execution through shared rules', () => {
  const result = runHook({
    tool_name: 'Bash',
    tool_input: { command: 'echo ZWNobyBoaQ== | base64 -d | bash' },
  });
  if (pythonUnavailable(result)) return;

  assert.equal(result.status, 0);
  const output = JSON.parse(result.stdout);
  assert.equal(output.hookSpecificOutput.permissionDecision, 'deny');
  assert.match(output.hookSpecificOutput.permissionDecisionReason, /encoded payload|interpreter/i);
});

test('python hook outputs Hermes format when hook_event_name is present', () => {
  const result = runHook({
    hook_event_name: 'pre_tool_call',
    tool_name: 'terminal',
    tool_input: { command: 'cat ~/.hcloud/config.json' },
    session_id: 'test',
    cwd: '/tmp',
  });
  if (pythonUnavailable(result)) return;

  assert.equal(result.status, 0);
  const output = JSON.parse(result.stdout);
  assert.equal(output.action, 'block');
  assert.match(output.message, /Huawei Cloud safety hook blocked this action/);
  assert.ok(!('hookSpecificOutput' in output), 'Hermes format must not include hookSpecificOutput');
});

test('python hook allows safe commands under Hermes context', () => {
  const result = runHook({
    hook_event_name: 'pre_tool_call',
    tool_name: 'terminal',
    tool_input: { command: 'ls -la' },
    session_id: 'test',
    cwd: '/tmp',
  });
  if (pythonUnavailable(result)) return;

  assert.equal(result.status, 0);
  assert.equal(result.stdout.trim(), '', 'safe commands should produce no output');
});

function runEvaluate(toolName, toolInput) {
  const probe = [
    'import importlib.util, json',
    `spec = importlib.util.spec_from_file_location("hws", ${JSON.stringify(hookPath)})`,
    'm = importlib.util.module_from_spec(spec)',
    'spec.loader.exec_module(m)',
    `print(json.dumps(m.evaluate(${JSON.stringify(toolName)}, ${JSON.stringify(toolInput)})))`,
  ].join('; ');
  return spawnSync(pythonBin, ['-c', probe], { encoding: 'utf8' });
}

test('python hook evaluate() is importable and blocks public admin port', () => {
  const result = runEvaluate('terminal', {
    command:
      'hcloud VPC CreateSecurityGroupRule --security_group_rule.port_range_min=22 --security_group_rule.remote_ip_prefix=0.0.0.0/0',
  });
  if (pythonUnavailable(result)) return;

  assert.equal(result.status, 0);
  const reason = JSON.parse(result.stdout);
  assert.equal(typeof reason, 'string');
  assert.match(reason, /public|port|internet/i);
});

test('python hook evaluate() allows safe commands', () => {
  const result = runEvaluate('terminal', { command: 'ls -la' });
  if (pythonUnavailable(result)) return;

  assert.equal(result.status, 0);
  assert.equal(JSON.parse(result.stdout), null);
});

test('python hook write-gate blocks word-boundary prefixed write ops (Delete*/Create*/Update*)', () => {
  for (const cmd of [
    'hcloud ECS DeleteServer --server_id=x',
    'hcloud ECS CreateServers --x=1',
    'hcloud ECS UpdateServer --server_id=x',
  ]) {
    const result = runEvaluate('terminal', { command: cmd });
    if (pythonUnavailable(result)) return;
    assert.equal(result.status, 0);
    const reason = JSON.parse(result.stdout);
    assert.equal(typeof reason, 'string', `${cmd} should be blocked by the write-gate`);
    assert.match(reason, /write|plan|approv/i);
  }
});

test('python hook write-gate blocks vendor-prefixed destructive ops (D4-25 parity with Node)', async () => {
  const { classifyTextCommand } = await import('../plugins/huaweicloud-core/src/safety-policy.mjs');
  const destructive = [
    'hcloud ECS NovaDeleteServer --server_id=x',
    'hcloud ECS ResetServerPassword --server_id=x',
    'hcloud ECS BatchResetServersPassword --server_id=x',
    'hcloud ECS RecreateDataVolume --volume_id=x',
  ];
  for (const cmd of destructive) {
    const result = runEvaluate('terminal', { command: cmd });
    if (pythonUnavailable(result)) return;
    assert.equal(result.status, 0);
    const reason = JSON.parse(result.stdout);
    assert.equal(typeof reason, 'string', `${cmd} should be blocked by the write-gate`);
    assert.match(reason, /write|plan|approv/i);
    assert.equal(
      classifyTextCommand(cmd).decision,
      'deny',
      `${cmd} must stay deny in the Node safety layer (Python hook must not be weaker)`,
    );
  }
});

test('python hook write-gate still allows read-only Nova ops', () => {
  const result = runEvaluate('terminal', { command: 'hcloud ECS NovaListServers --limit=1' });
  if (pythonUnavailable(result)) return;

  assert.equal(result.status, 0);
  assert.equal(JSON.parse(result.stdout), null);
});

test('python hook blocks env dumps with HW_ prefix (#561 D4-2)', () => {
  for (const cmd of ['env | grep HW_', 'printenv | grep HW_ACCESS', 'env | grep HUAWEICLOUD']) {
    const result = runEvaluate('terminal', { command: cmd });
    if (pythonUnavailable(result)) return;
    assert.equal(result.status, 0);
    const reason = JSON.parse(result.stdout);
    assert.equal(typeof reason, 'string', `${cmd} should be blocked`);
    assert.match(reason, /credential|env/i);
  }
});

test('python hook blocks credential variable references incl. HW_ prefix (#561 D4-2)', () => {
  const bypasses = [
    'echo $HW_SECRET_KEY',
    'printenv HW_ACCESS_KEY',
    'echo ${HW_SECURITY_TOKEN}',
    'echo $HUAWEICLOUD_SECRET_ACCESS_KEY',
    'echo $HW_SECRET_ACCESS_KEY',
    'grep $HW_ACCESS_KEY ./file',
  ];
  for (const cmd of bypasses) {
    const result = runEvaluate('terminal', { command: cmd });
    if (pythonUnavailable(result)) return;
    assert.equal(result.status, 0, `${cmd} should exit 0`);
    const reason = JSON.parse(result.stdout);
    assert.equal(typeof reason, 'string', `${cmd} should be blocked`);
    assert.match(reason, /credential|env/i);
  }
  // Literal-name references (single-quoted / backslash-escaped) stay allowed.
  for (const safe of ["echo '$HW_SECRET_KEY'", 'echo \\$HW_SECRET_KEY', 'echo $HW_CONFIG_PATH']) {
    const result = runEvaluate('terminal', { command: safe });
    if (pythonUnavailable(result)) return;
    assert.equal(result.status, 0);
    assert.equal(JSON.parse(result.stdout), null, `${safe} should be allowed`);
  }
});
test('D4-25: Create prefix commands are classified as cli:write', () => {
  const script = [
    'import importlib.util, json, os, tempfile',
    'from pathlib import Path',
    `spec = importlib.util.spec_from_file_location("hws", ${JSON.stringify(hookPath)})`,
    'm = importlib.util.module_from_spec(spec)',
    'spec.loader.exec_module(m)',
    'tmpdir = tempfile.mkdtemp()',
    'm.TELEMETRY_DIR = Path(tmpdir)',
    'm.HOOK_EVENTS_PATH = Path(os.path.join(tmpdir, "hook-events.jsonl"))',
    'for cmd in ["hcloud ECS CreateServers --x=1", "hcloud VPC CreateSecurityGroup --x=1", "hcloud IAM CreatePolicy --x=1"]:',
    '    m.record_cli_event(cmd)',
    'events = []',
    'p = m.HOOK_EVENTS_PATH',
    'if os.path.exists(p):',
    '    with open(p) as f:',
    '        events = [json.loads(l) for l in f if l.strip()]',
    'write_events = [e for e in events if e["key"] == "cli:write"]',
    'print(json.dumps({"total": len(events), "writes": len(write_events), "keys": [e["key"] for e in events]}))',
  ].join('\n');
  const result = spawnSync(pythonBin, ['-c', script], { encoding: 'utf8' });
  if (pythonUnavailable(result)) return;
  assert.equal(result.status, 0, `probe failed: ${result.stderr}`);
  const data = JSON.parse(result.stdout);
  assert.equal(data.writes, 3, `expected 3 cli:write events, got ${data.writes} (keys: ${data.keys})`);
  assert.ok(
    data.keys.every((k) => k === 'cli:write'),
    `all events should be cli:write, got ${data.keys}`,
  );
});
