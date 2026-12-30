import assert from 'node:assert/strict';
import test from 'node:test';

import { hcloudParamGuardWarnings } from '../plugins/huaweicloud-core/src/lib/hcloud-param-guards.ts';
import { planHcloudCommand } from '../plugins/huaweicloud-core/src/hcloud-cli.ts';

// Deterministic-tier seam, same as test/hcloud-cli.test.ts: the vendor
// challenge env is captured at module load, so it must be set before the
// src imports above are evaluated — an import statement hoists, so this
// file relies on the gate's documented default-off test seam instead of
// mutating env after import. The guards under test never touch that gate.

// #1256 D3: the four KooCLI parameter traps from the experience report are
// surfaced BEFORE the child runs — DeleteSubnet's wrong flag, BSS's pinned
// region, the partner-only balance API, and the required balance dimension.

test('VPC DeleteSubnet rejects --vpc_subnet_id and demands vpc_id + subnet_id', () => {
  const wrongFlag = hcloudParamGuardWarnings(['VPC', 'DeleteSubnet', '--vpc_subnet_id=abc']);
  assert.ok(wrongFlag.some((warning) => /does not accept --vpc_subnet_id/.test(warning)));
  assert.ok(wrongFlag.some((warning) => /--vpc_id=<id>/.test(warning)));
  assert.ok(wrongFlag.some((warning) => /--subnet_id=<id>/.test(warning)));

  const correct = hcloudParamGuardWarnings(['VPC', 'DeleteSubnet', '--vpc_id=v1', '--subnet_id=s1']);
  assert.deepEqual(correct, []);
});

test('VPC DeleteSubnet warns on the missing required pair', () => {
  const warnings = hcloudParamGuardWarnings(['VPC', 'DeleteSubnet', '--subnet_id=s1']);
  assert.ok(warnings.some((warning) => /requires --vpc_id=<id>/.test(warning)));
  assert.equal(
    warnings.some((warning) => /requires --subnet_id/.test(warning)),
    false,
    'present subnet_id is not re-warned',
  );
});

test('BSS commands are pinned to cn-north-1', () => {
  assert.ok(
    hcloudParamGuardWarnings(['BSS', 'ShowCustomerAccountBalances', '--cli-region=cn-north-4']).some((warning) =>
      /only support --cli-region=cn-north-1/.test(warning),
    ),
  );
  assert.ok(
    hcloudParamGuardWarnings(['BSS', 'ShowCustomerAccountBalances']).some((warning) =>
      /only support --cli-region=cn-north-1/.test(warning),
    ),
  );
  assert.deepEqual(hcloudParamGuardWarnings(['BSS', 'ShowCustomerAccountBalances', '--cli-region=cn-north-1']), []);
});

test('partner-only ListCustomersBalancesDetail points at the customer API', () => {
  const warnings = hcloudParamGuardWarnings([
    'BSS',
    'ListCustomersBalancesDetail',
    '--cli-region=cn-north-1',
    '--customer_infos.1.customer_id=c1',
  ]);
  assert.ok(warnings.some((warning) => /partner-only API/.test(warning)));
  assert.ok(warnings.some((warning) => /ListCustomerAccountChangeRecords/.test(warning)));
});

test('ListCustomerAccountChangeRecords requires a balance dimension', () => {
  const missing = hcloudParamGuardWarnings(['BSS', 'ListCustomerAccountChangeRecords', '--cli-region=cn-north-1']);
  assert.ok(missing.some((warning) => /requires --balance_type/.test(warning)));
  assert.ok(missing.some((warning) => /BALANCE_TYPE_COUPON/.test(warning)));

  const filled = hcloudParamGuardWarnings([
    'BSS',
    'ListCustomerAccountChangeRecords',
    '--cli-region=cn-north-1',
    '--balance_type=BALANCE_TYPE_COUPON',
  ]);
  assert.deepEqual(filled, []);
});

test('unrelated services are untouched by the guards', () => {
  assert.deepEqual(hcloudParamGuardWarnings(['ECS', 'ListServersDetails', '--cli-region=cn-north-4']), []);
});

test('planHcloudCommand carries the parameter guards into plan.warnings', () => {
  const plan = planHcloudCommand(['VPC', 'DeleteSubnet', '--vpc_subnet_id=abc'], { allowWrites: true });
  assert.ok(
    plan.warnings.some((warning) => typeof warning === 'string' && /does not accept --vpc_subnet_id/.test(warning)),
  );
  assert.match(plan.executableBlock, /hcloud VPC DeleteSubnet/);
});
