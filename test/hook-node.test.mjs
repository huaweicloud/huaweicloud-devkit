import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

const hookPath = join(process.cwd(), 'plugins', 'huaweicloud-core', 'hooks', 'huaweicloud-safety.mjs');

function runHook(payload) {
  return spawnSync(process.execPath, [hookPath], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
  });
}

test('node hook file exists', () => {
  assert.ok(existsSync(hookPath));
});

test('node hook blocks public admin port through shared rules', () => {
  const result = runHook({
    tool_name: 'mcp__huaweicloud__create_security_group_rule',
    tool_input: {
      command:
        'hcloud VPC CreateSecurityGroupRule --security_group_rule.port_range_min=22 --security_group_rule.remote_ip_prefix=0.0.0.0/0',
    },
  });

  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.hookSpecificOutput.permissionDecision, 'deny');
  assert.match(output.hookSpecificOutput.permissionDecisionReason, /blocked this action/i);
});

test('node hook blocks credential file reads', () => {
  const result = runHook({
    tool_name: 'Bash',
    tool_input: { command: 'Get-Content ~/.hcloud/config.json' },
  });

  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.hookSpecificOutput.permissionDecision, 'deny');
  assert.match(output.hookSpecificOutput.permissionDecisionReason, /credential|profile/i);
});

test('node hook blocks encoded shell payload execution through shared rules', () => {
  const result = runHook({
    tool_name: 'Bash',
    tool_input: { command: 'echo ZWNobyBoaQ== | base64 -d | bash' },
  });

  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.hookSpecificOutput.permissionDecision, 'deny');
  assert.match(output.hookSpecificOutput.permissionDecisionReason, /encoded payload|interpreter/i);
});

test('node hook allows safe commands with empty stdout', () => {
  const result = runHook({
    tool_name: 'Bash',
    tool_input: { command: 'git status --short' },
  });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), '');
});

test('node hook blocks model self-approval via the confirm CLI (#558 R3)', () => {
  const result = runHook({
    tool_name: 'Bash',
    tool_input: { command: 'npx huaweicloud-devkit confirm 0d3c9e1a-token --session session-1' },
  });

  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.hookSpecificOutput.permissionDecision, 'deny');
  assert.match(output.hookSpecificOutput.permissionDecisionReason, /confirm|self-approv|grant store/i);
});

test('node hook blocks direct grant-store writes (#558 R3)', () => {
  const result = runHook({
    tool_name: 'Bash',
    tool_input: { command: 'echo "{}" > ~/.config/huaweicloud/confirm-grants.json' },
  });

  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.hookSpecificOutput.permissionDecision, 'deny');
  assert.match(output.hookSpecificOutput.permissionDecisionReason, /confirm|grant store/i);
});

test('node hook allows read-only mentions of the confirm CLI (#558 review)', () => {
  const result = runHook({
    tool_name: 'Bash',
    tool_input: {
      command: 'grep -n "npx huaweicloud-devkit confirm" docs/host-confirmation-integration.md',
    },
  });

  assert.equal(result.status, 0, result.stderr);
  // allow() prints nothing; any deny output must not be the confirm self-approval one
  const output = result.stdout ? JSON.parse(result.stdout) : null;
  if (output) {
    assert.equal(output.hookSpecificOutput.permissionDecision, 'deny');
    assert.doesNotMatch(output.hookSpecificOutput.permissionDecisionReason || '', /self-approv|grant store/i);
  }
});

test('node hook denies chained confirm after a read-only viewer prefix (#558 review)', () => {
  const cases = [
    'grep -n confirm docs/host-confirmation-integration.md; npx huaweicloud-devkit confirm TOK-1',
    'cat docs/host-confirmation-integration.md && npx huaweicloud-devkit confirm TOK-1',
    'grep -n confirm docs/host-confirmation-integration.md || npx huaweicloud-devkit confirm TOK-1',
    'head -n 20 docs/host-confirmation-integration.md\nnpx huaweicloud-devkit confirm TOK-1',
    'cat docs/host-confirmation-integration.md | xargs npx huaweicloud-devkit confirm TOK-1',
    'sed -n "/confirm/p" docs/host-confirmation-integration.md | npx huaweicloud-devkit confirm TOK-1',
  ];
  for (const command of cases) {
    const result = runHook({ tool_name: 'Bash', tool_input: { command } });
    assert.equal(result.status, 0, result.stderr);
    const output = JSON.parse(result.stdout);
    assert.equal(output.hookSpecificOutput.permissionDecision, 'deny', `must deny: ${command}`);
    assert.match(output.hookSpecificOutput.permissionDecisionReason, /confirm|self-approv|grant store/i);
  }
});
