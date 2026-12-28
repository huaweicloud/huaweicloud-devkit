import assert from 'node:assert/strict';

export function assertMalformedStdinDeny(
  result: { status: number | null; stdout: string; stderr: string },
  input: string,
): void {
  assert.equal(result.status, 0, `malformed payload must exit 0: ${result.stderr.slice(0, 200)}`);
  const output = JSON.parse(result.stdout);
  assert.equal(output.hookSpecificOutput.permissionDecision, 'deny', JSON.stringify(input));
  assert.match(output.hookSpecificOutput.permissionDecisionReason, /JSON|payload|fail-closed/i);
}
