import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  callTool,
  runVersionCheck,
  TOOL_DEFINITIONS,
  findSkillsRoot,
  listSkillDirs,
} from '../plugins/huaweicloud-core/src/tools.mjs';
import {
  parseCallerIdentity,
  parseAuthDomains,
  judgeAccountType,
} from '../plugins/huaweicloud-core/src/account-type.mjs';
import {
  clearRuntimeCredentials,
  resolveCredentialsWithRuntime,
  setRuntimeCredentials,
} from '../plugins/huaweicloud-core/src/auth/credentials.mjs';
import { getKooCliVersion } from '../plugins/huaweicloud-core/src/koocli-version.mjs';

test('runVersionCheck uses hcloud version instead of --version', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'huaweicloud-toolkit-version-'));
  const script = join(dir, 'fake-hcloud.mjs');
  writeFileSync(script, 'console.log(JSON.stringify({ version: "7.0.0", args: process.argv.slice(2) }));', 'utf8');

  const result = await runVersionCheck({
    executable: process.execPath,
    executableArgs: [script],
  });

  assert.equal(result.installed, true);
  assert.match(result.output, /"version":\s*"7\.0\.0"/);
  assert.doesNotMatch(result.output, /--version/);
});

function recordingHcloudScript(dir, output) {
  const logFile = join(dir, 'argv.jsonl');
  const script = join(dir, 'fake-hcloud.mjs');
  writeFileSync(
    script,
    `import { appendFileSync } from 'node:fs';\n` +
      `appendFileSync(${JSON.stringify(logFile)}, JSON.stringify(process.argv.slice(2)) + '\\n');\n` +
      `console.log(JSON.stringify(${JSON.stringify(output)}));\n`,
    'utf8',
  );
  return { logFile, script };
}

function readRecordedArgv(logFile) {
  return JSON.parse(readFileSync(logFile, 'utf8').trim().split('\n')[0]);
}

test('show_profile_redacted passes --cli-profile as a single argv token (#1158 D2-10)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'huaweicloud-profile-argv-'));
  const { logFile, script } = recordingHcloudScript(dir, {
    currentCredential: { accessKeyId: 'FAKE_AK', secretAccessKey: 'FAKE_SK' },
    currentRegion: 'cn-north-4',
  });
  const previousBin = process.env.HCLOUD_BIN;
  const previousArgs = process.env.HCLOUD_BIN_ARGS_JSON;
  process.env.HCLOUD_BIN = process.execPath;
  process.env.HCLOUD_BIN_ARGS_JSON = JSON.stringify([script]);
  try {
    await callTool('huaweicloud_show_profile_redacted', { profile: 'my-profile' });
    const argv = readRecordedArgv(logFile);
    assert.ok(argv.includes('--cli-profile=my-profile'), `argv=${JSON.stringify(argv)}`);
    assert.equal(
      argv.filter((arg) => arg === '--cli-profile').length,
      0,
      'KooCLI 7.x needs the --cli-profile=<name> single-token form',
    );
  } finally {
    if (previousBin === undefined) delete process.env.HCLOUD_BIN;
    else process.env.HCLOUD_BIN = previousBin;
    if (previousArgs === undefined) delete process.env.HCLOUD_BIN_ARGS_JSON;
    else process.env.HCLOUD_BIN_ARGS_JSON = previousArgs;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('setup_obs_config passes --cli-profile as a single argv token (#1158 D2-10)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'huaweicloud-obs-profile-argv-'));
  const { logFile, script } = recordingHcloudScript(dir, {
    currentCredential: { accessKeyId: 'FAKE_AK', secretAccessKey: 'FAKE_SK' },
    currentRegion: 'cn-north-4',
  });
  const previous = {
    HOME: process.env.HOME,
    HUAWEICLOUD_HOME: process.env.HUAWEICLOUD_HOME,
    HCLOUD_BIN: process.env.HCLOUD_BIN,
    HCLOUD_BIN_ARGS_JSON: process.env.HCLOUD_BIN_ARGS_JSON,
  };
  process.env.HOME = dir;
  process.env.HUAWEICLOUD_HOME = dir;
  process.env.HCLOUD_BIN = process.execPath;
  process.env.HCLOUD_BIN_ARGS_JSON = JSON.stringify([script]);
  try {
    await callTool('huaweicloud_setup_obs_config', { profile: 'obs-profile' });
    const argv = readRecordedArgv(logFile);
    assert.ok(argv.includes('--cli-profile=obs-profile'), `argv=${JSON.stringify(argv)}`);
    assert.equal(argv.filter((arg) => arg === '--cli-profile').length, 0);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

test('runVersionCheck returns installed:false and errorCode on ENOENT', async () => {
  const result = await runVersionCheck({
    executable: 'nonexistent-hcloud-xyz',
    maxRetries: 0,
  });
  assert.equal(result.installed, false);
  assert.equal(result.errorCode, 'HCLOUD_NOT_FOUND');
  // #900: top-level nextStep is executable; verbose guidance moved to raw.
  assert.match(result.nextStep, /^(npx |hcloud )/);
  assert.equal(result.nextStep, 'npx huaweicloud-devkit install-hcloud');
  assert.match(result.raw, /koocli-install\.log/);
  assert.doesNotMatch(result.nextStep, /restart the agent/i);
});

test('runVersionCheck reports versionMismatch when installed version differs from kooCliVersion', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'huaweicloud-toolkit-version-'));
  const script = join(dir, 'fake-hcloud.mjs');
  writeFileSync(script, 'console.log(JSON.stringify({ version: "7.0.0", args: process.argv.slice(2) }));', 'utf8');

  const result = await runVersionCheck({
    executable: process.execPath,
    executableArgs: [script],
  });

  assert.equal(result.installed, true);
  assert.equal(result.installedVersion, '7.0.0');
  assert.equal(result.kooCliVersion, getKooCliVersion());
  assert.equal(result.versionMismatch, true);
  assert.match(result.nextStep, /^npx /);
  assert.match(result.raw, /version mismatch/i);
});

test('runVersionCheck reports no versionMismatch when installed version matches kooCliVersion', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'huaweicloud-toolkit-version-'));
  const script = join(dir, 'fake-hcloud.mjs');
  writeFileSync(script, `console.log("当前KooCLI版本:${getKooCliVersion()}");`, 'utf8');

  const result = await runVersionCheck({
    executable: process.execPath,
    executableArgs: [script],
  });

  assert.equal(result.installed, true);
  assert.equal(result.installedVersion, getKooCliVersion());
  assert.equal(result.versionMismatch, false);
});

test('TOOL_DEFINITIONS includes all required tools including sandbox', () => {
  const names = TOOL_DEFINITIONS.map((t) => t.name);
  const required = [
    'huaweicloud_check_cli',
    'huaweicloud_plan_cli_command',
    'huaweicloud_run_readonly_command',
    'huaweicloud_list_operations',
    'huaweicloud_run_approved_command',
    'huaweicloud_plan_manifest',
    'huaweicloud_run_approved_manifest',
    'huaweicloud_show_profile_redacted',
    'huaweicloud_service_catalog',
    'huaweicloud_explain_error',
    'huaweicloud_search_docs',
    'huaweicloud_retrieve_skill',
    'huaweicloud_list_regions',
    'huaweicloud_check_account_type',
    'huaweicloud_get_regional_availability',
    'huaweicloud_search_marketplace',
    'huaweicloud_setup_obs_config',
    'huaweicloud_auth_status',
    'huaweicloud_auth_sync',
    'huaweicloud_sandbox_exec_with_session',
    'huaweicloud_sandbox_upload_file',
    'huaweicloud_sandbox_close_session',
    'huaweicloud_sandbox_check_user',
    'huaweicloud_sandbox_sign_agreement',
    'huaweicloud_sandbox_connect',
    'huaweicloud_sandbox_credentials',
    'huaweicloud_sandbox_shutdown',
    'huaweicloud_sandbox_expose_tunnel',
    'huaweicloud_voucher_status',
    'huaweicloud_voucher_claim',
    'huaweicloud_competition_voucher_claim',
    'huaweicloud_competition_practice_voucher_claim',
  ];
  for (const name of required) {
    assert.ok(names.includes(name), `Missing tool: ${name}`);
  }
  assert.ok(names.length >= 26);
  assert.ok(names.includes('huaweicloud_search_marketplace'), 'Should have marketplace search tool');
});

test('TOOL_DEFINITIONS expose cwd parameter on run tools', () => {
  const readonlyTool = TOOL_DEFINITIONS.find((t) => t.name === 'huaweicloud_run_readonly_command');
  assert.ok(Object.hasOwn(readonlyTool.inputSchema.properties, 'cwd'), 'run_readonly_command should have cwd param');

  const approvedTool = TOOL_DEFINITIONS.find((t) => t.name === 'huaweicloud_run_approved_command');
  assert.ok(Object.hasOwn(approvedTool.inputSchema.properties, 'cwd'), 'run_approved_command should have cwd param');
});

function withManifestTestEnv() {
  const home = mkdtempSync(join(tmpdir(), 'huaweicloud-manifest-home-'));
  const bin = mkdtempSync(join(tmpdir(), 'huaweicloud-manifest-bin-'));
  const script = join(bin, 'fake-hcloud.mjs');
  writeFileSync(script, 'console.log(JSON.stringify({ argv: process.argv.slice(2) }));', 'utf8');
  const previous = {
    home: process.env.HUAWEICLOUD_HOME,
    bin: process.env.HCLOUD_BIN,
    args: process.env.HCLOUD_BIN_ARGS_JSON,
  };
  process.env.HUAWEICLOUD_HOME = home;
  process.env.HCLOUD_BIN = process.execPath;
  process.env.HCLOUD_BIN_ARGS_JSON = JSON.stringify([script]);
  return {
    restore() {
      if (previous.home === undefined) delete process.env.HUAWEICLOUD_HOME;
      else process.env.HUAWEICLOUD_HOME = previous.home;
      if (previous.bin === undefined) delete process.env.HCLOUD_BIN;
      else process.env.HCLOUD_BIN = previous.bin;
      if (previous.args === undefined) delete process.env.HCLOUD_BIN_ARGS_JSON;
      else process.env.HCLOUD_BIN_ARGS_JSON = previous.args;
      rmSync(home, { recursive: true, force: true });
      rmSync(bin, { recursive: true, force: true });
    },
  };
}

test('plan_manifest and run_approved_manifest execute an approved batch once', async () => {
  const env = withManifestTestEnv();
  try {
    const commands = [
      { args: ['OBS', 'rm', 'obs://bucket/one.svg', '-f'], note: 'object one' },
      { args: ['OBS', 'rm', 'obs://bucket/two.svg', '-f'], note: 'object two' },
    ];
    const plan = await callTool('huaweicloud_plan_manifest', { commands });
    assert.equal(plan.count, 2);
    assert.equal(plan.commands.length, 2);
    assert.ok(plan.manifestDigest);
    assert.ok(plan.approvalToken);
    assert.equal(plan.commands[0].note, 'object one');

    const run = await callTool('huaweicloud_run_approved_manifest', {
      commands,
      approvalToken: plan.approvalToken,
      approvedByUser: true,
    });
    assert.equal(run.approved, true);
    assert.equal(run.ok, true);
    assert.equal(run.count, 2);
    assert.equal(run.results.length, 2);
    assert.equal(run.results[0].ok, true);

    const again = await callTool('huaweicloud_run_approved_manifest', {
      commands,
      approvalToken: plan.approvalToken,
      approvedByUser: true,
    });
    assert.equal(again.status, 'ok');
    assert.equal(again.outcome, 'already_processed');
  } finally {
    env.restore();
  }
});

test('run_approved_manifest rejects commands that do not match the approved manifest', async () => {
  const env = withManifestTestEnv();
  try {
    const commands = [{ args: ['OBS', 'rm', 'obs://bucket/one.svg', '-f'] }];
    const plan = await callTool('huaweicloud_plan_manifest', { commands });
    await assert.rejects(
      callTool('huaweicloud_run_approved_manifest', {
        commands: [{ args: ['OBS', 'rm', 'obs://bucket/other.svg', '-f'] }],
        approvalToken: plan.approvalToken,
        approvedByUser: true,
      }),
      /do not match the approved manifest/,
    );
  } finally {
    env.restore();
  }
});

test('run_approved_command returns an executed allow plan without a new token', async () => {
  const env = withManifestTestEnv();
  try {
    const args = ['OBS', 'rm', 'obs://bucket/one.svg', '-f'];
    const plan = await callTool('huaweicloud_plan_cli_command', { args, allowWrites: true });
    const run = await callTool('huaweicloud_run_approved_command', {
      args,
      approvalToken: plan.approvalToken,
      approvedByUser: true,
    });
    assert.equal(run.approved, true);
    assert.equal(run.ok, true);
    assert.equal(run.plan.classification.decision, 'allow');
    assert.equal(run.plan.safeToRun, true);
    assert.equal(run.plan.approvalToken, undefined);
  } finally {
    env.restore();
  }
});

test('TOOL_DEFINITIONS includes proactive hook check tools', () => {
  const names = new Set(TOOL_DEFINITIONS.map((tool) => tool.name));
  assert.ok(names.has('huaweicloud_hook_check_command'));
  assert.ok(names.has('huaweicloud_hook_check_artifacts'));
  assert.ok(names.has('huaweicloud_hook_check_deploy_plan'));
});

// Real captured outputs from six live credentials (2026-10-19, issue #954):
// primary accounts keco_1919aa / hid_vlibzrkg26pz1mx, sub-users dingchunlei / zhangranran.
const IDENTITY_PRIMARY = `{
  "account_id": "63e30bd9d2924de6a750e428757181d7",
  "principal_urn": "iam::63e30bd9d2924de6a750e428757181d7:user:keco_1919aa",
  "principal_id": "238dc86558884141b3f739b65c944b93"
}`;
const IDENTITY_SUB = `{
  "account_id": "01a0472044487ddfa660f3203b2dfbaf",
  "principal_urn": "iam::01a0472044487ddfa660f3203b2dfbaf:user:dingchunlei",
  "principal_id": "01a0f03f15d573c3bfa71d62ca9dcd2b"
}`;
const IDENTITY_PRIMARY_HID = `{
  "account_id": "6c55c919e87a44deb5c4cb3f84e4466d",
  "principal_urn": "iam::6c55c919e87a44deb5c4cb3f84e4466d:user:hid_vlibzrkg26pz1mx",
  "principal_id": "5a5feed9f566417c9820c194f4eb839c"
}`;
const IDENTITY_SUB_ZHANG = `{
  "account_id": "019dd22c0e187ece844aa25a025fd36c",
  "principal_urn": "iam::019dd22c0e187ece844aa25a025fd36c:user:zhangranran",
  "principal_id": "019dd360e3d37763a871272cb0725e31"
}`;
const IDENTITY_AGENCY = `{
  "account_id": "6c55c919e87a44deb5c4cb3f84e4466d",
  "principal_urn": "sts::6c55c919e87a44deb5c4cb3f84e4466d::assumed-agency:myagency/session",
  "principal_id": "session"
}`;
const DOMAINS_PRIMARY = `{"domains":[{"id":"63e30bd9d2924de6a750e428757181d7","name":"keco_1919aa","enabled":true}]}`;
const DOMAINS_SUB = `{"domains":[{"id":"01a0472044487ddfa660f3203b2dfbaf","name":"es_hwcddbdt_OpenCapability_team","enabled":true}]}`;
const DOMAINS_PRIMARY_HID = `{"domains":[{"id":"6c55c919e87a44deb5c4cb3f84e4466d","name":"hid_vlibzrkg26pz1mx","enabled":true}]}`;
const DOMAINS_SUB_ZHANG = `{"domains":[{"id":"019dd22c0e187ece844aa25a025fd36c","name":"hwstaff_blue_dev","enabled":true}]}`;

test('parseCallerIdentity extracts username from user URNs and types agency URNs', () => {
  const identity = parseCallerIdentity(IDENTITY_SUB);
  assert.equal(identity.ok, true);
  assert.equal(identity.urnType, 'user');
  assert.equal(identity.username, 'dingchunlei');
  assert.equal(identity.accountId, '01a0472044487ddfa660f3203b2dfbaf');

  const agency = parseCallerIdentity(IDENTITY_AGENCY);
  assert.equal(agency.ok, true);
  assert.equal(agency.urnType, 'agency');
  assert.equal(agency.username, undefined);

  assert.equal(parseCallerIdentity('not json').ok, false);
  assert.equal(parseCallerIdentity('{"foo":1}').ok, false);
});

test('parseAuthDomains parses domains and rejects empty lists', () => {
  const domains = parseAuthDomains(DOMAINS_SUB);
  assert.equal(domains.ok, true);
  assert.equal(domains.domains[0].name, 'es_hwcddbdt_OpenCapability_team');

  assert.equal(parseAuthDomains('{"domains":[]}').ok, false);
  assert.equal(parseAuthDomains('garbage').ok, false);
});

test('judgeAccountType: username == domainName -> primary account (validated samples)', () => {
  for (const [identityOut, domainsOut] of [
    [IDENTITY_PRIMARY, DOMAINS_PRIMARY],
    [IDENTITY_PRIMARY_HID, DOMAINS_PRIMARY_HID],
  ]) {
    const result = judgeAccountType(parseCallerIdentity(identityOut), parseAuthDomains(domainsOut));
    assert.equal(result.ok, true);
    assert.equal(result.applicable, true);
    assert.equal(result.isPrimaryAccount, true);
    assert.match(result.evidence, /username == domainName/);
  }
});

test('judgeAccountType: username != domainName -> IAM sub-user (validated samples)', () => {
  for (const [identityOut, domainsOut] of [
    [IDENTITY_SUB, DOMAINS_SUB],
    [IDENTITY_SUB_ZHANG, DOMAINS_SUB_ZHANG],
  ]) {
    const result = judgeAccountType(parseCallerIdentity(identityOut), parseAuthDomains(domainsOut));
    assert.equal(result.ok, true);
    assert.equal(result.applicable, true);
    assert.equal(result.isPrimaryAccount, false);
    assert.equal(typeof result.username, 'string');
    assert.equal(typeof result.domainName, 'string');
  }
});

test('judgeAccountType: agency session credentials are not applicable', () => {
  const result = judgeAccountType(parseCallerIdentity(IDENTITY_AGENCY), parseAuthDomains(DOMAINS_PRIMARY_HID));
  assert.equal(result.ok, true);
  assert.equal(result.applicable, false);
  assert.equal(result.isPrimaryAccount, undefined);
  assert.match(result.reason, /agency session/i);
});

test('judgeAccountType: account_id not present in domains -> inconsistent error', () => {
  const result = judgeAccountType(parseCallerIdentity(IDENTITY_SUB), parseAuthDomains(DOMAINS_PRIMARY));
  assert.equal(result.ok, false);
  assert.match(result.error, /Inconsistent identity response/);
});

test('huaweicloud_hook_check_command returns deny finding', async () => {
  const result = await callTool('huaweicloud_hook_check_command', {
    command:
      'hcloud VPC CreateSecurityGroupRule --security_group_rule.port_range_min=22 --security_group_rule.remote_ip_prefix=0.0.0.0/0',
  });
  assert.equal(result.decision, 'deny');
  assert.equal(result.ok, false);
  assert.equal(result.findings[0].ruleId, 'hwc-network-public-admin-port');
});

test('huaweicloud_explain_error maps APIGW.0301 to credential/project_id guidance', async () => {
  const result = await callTool('huaweicloud_explain_error', {
    service: 'unknown',
    errorCode: 'APIGW.0301',
    message: 'Incorrect IAM authentication information',
  });
  const text = JSON.stringify(result);
  assert.match(text, /Incorrect IAM authentication information/);
  assert.match(text, /auth init/);
  assert.match(text, /project_id/);
});

test('huaweicloud_explain_error maps Ecs.0707 to flavor/image-type combination troubleshooting (#922)', async () => {
  // Regression input from the 1024 activity report: kc2.small.2 + market-type
  // Ubuntu image → Ecs.0707 "the product does not exist", with no hint which
  // side (flavor vs image type) is wrong.
  const result = await callTool('huaweicloud_explain_error', {
    service: 'ECS',
    errorCode: 'Ecs.0707',
    message: 'the product does not exist',
  });
  const text = JSON.stringify(result);
  assert.match(text, /flavor \+ image-type combination/);
  assert.match(text, /gold/, 'must point at gold-type images');
  assert.match(text, /market/, 'must name the market-type incompatibility');
  assert.match(text, /ListFlavors/, 'must direct at re-listing flavors');
  assert.match(text, /cond:operation/, 'must point at the AZ/status spec fields');
});

test('huaweicloud_explain_error maps Ecs.0707 with the lowercase service alias too (#922)', async () => {
  const result = await callTool('huaweicloud_explain_error', {
    service: 'ecs',
    errorCode: 'Ecs.0707',
    message: 'the product does not exist',
  });
  const text = JSON.stringify(result);
  assert.match(text, /flavor \+ image-type combination/);
});

test('huaweicloud_explain_error fallback teaches context capture and error-center lookup (#648)', async () => {
  // Regression input from issue #648 EXP-E08: ECS Ecs.0103 with minimal context
  // fell into the generic fallback and produced only a "collect info" line.
  const result = await callTool('huaweicloud_explain_error', {
    service: 'ECS',
    errorCode: 'Ecs.0103',
    message: 'ECS instance startup failed',
  });
  const text = JSON.stringify(result);
  assert.match(text, /--debug/);
  assert.match(text, /X-Request-Id/);
  assert.match(text, /re-call explain_error/);
  assert.match(text, /Ecs\.0103/);
  assert.match(text, /support\.huaweicloud\.com/);
  // requestId was empty, so the support-ticket line must not appear.
  assert.doesNotMatch(text, /Provide the Request ID/);
});

test('huaweicloud_explain_error still appends support line when requestId is present', async () => {
  const result = await callTool('huaweicloud_explain_error', {
    service: 'ECS',
    errorCode: 'Ecs.0103',
    message: 'ECS instance startup failed',
    requestId: 'req-abc-123',
  });
  const text = JSON.stringify(result);
  assert.match(text, /Provide the Request ID \(req-abc-123\) when contacting Huawei Cloud support\./);
});

test('G: explain_error surfaces CREDENTIAL_EXPIRED first when temp STS has expired', async () => {
  clearRuntimeCredentials();
  const past = Math.floor(Date.now() / 1000) - 3600;
  const token = Buffer.from(JSON.stringify({ exp: past })).toString('base64url');
  setRuntimeCredentials('EXP_AK', 'EXP_SK', token, 'cn-north-4');
  try {
    const result = await callTool('huaweicloud_explain_error', {
      service: 'VPC',
      errorCode: 'APIGW.0301',
      message: 'Incorrect IAM authentication information',
    });
    const text = JSON.stringify(result);
    assert.match(text, /CREDENTIAL_EXPIRED/);
    assert.match(text, /security token has expired/i);
    const suggestions = result.suggestions;
    assert.ok(Array.isArray(suggestions) && suggestions.length > 0);
    assert.match(suggestions[0], /CREDENTIAL_EXPIRED/);
  } finally {
    clearRuntimeCredentials();
  }
});

test('G: explain_error does NOT add CREDENTIAL_EXPIRED for permanent credentials', async () => {
  clearRuntimeCredentials();
  setRuntimeCredentials('PERM_AK', 'PERM_SK', '', 'cn-north-4');
  try {
    const result = await callTool('huaweicloud_explain_error', {
      service: 'VPC',
      errorCode: 'APIGW.0301',
      message: 'Incorrect IAM authentication information',
    });
    const text = JSON.stringify(result);
    assert.doesNotMatch(text, /CREDENTIAL_EXPIRED/);
  } finally {
    clearRuntimeCredentials();
  }
});

test('callTool rejects invalid numeric timeoutMs instead of silently ignoring it', async () => {
  await assert.rejects(
    () =>
      callTool('huaweicloud_run_readonly_command', { args: ['ECS', 'ListServersDetails'], timeoutMs: 'not-a-number' }),
    /positive number/,
  );
});

test('callTool accepts maxRetries 0 and integer timeoutMs (no false rejection)', async () => {
  // maxRetries: 0 is legitimate ("no retries") and must pass normalization (#530)
  await assert.doesNotReject(() =>
    callTool('huaweicloud_plan_cli_command', { args: ['ECS', 'ListServersDetails'], maxRetries: 0, timeoutMs: 30000 }),
  );
});

test('huaweicloud_hook_check_artifacts detects broad IAM policy', async () => {
  const result = await callTool('huaweicloud_hook_check_artifacts', {
    artifacts: [
      {
        path: 'policy.json',
        content: '{"Statement":[{"Effect":"Allow","Action":"*","Resource":"*"}]}',
      },
    ],
  });
  assert.equal(result.decision, 'deny');
  assert.equal(result.findings[0].ruleId, 'hwc-iam-admin-policy');
});

test('huaweicloud_hook_check_deploy_plan warns on sandbox without ttl', async () => {
  const result = await callTool('huaweicloud_hook_check_deploy_plan', {
    plan: {
      environment: 'preview',
      resources: [{ service: 'FunctionGraph', action: 'CreateFunction' }],
    },
  });
  assert.equal(result.decision, 'warn');
  assert.equal(result.ok, true);
  assert.equal(result.findings[0].ruleId, 'hwc-sandbox-missing-ttl');
});

test('service_catalog recommends sandbox first for static website deployment intent', async () => {
  const en = await callTool('huaweicloud_service_catalog', { intent: 'deploy a static website' });
  assert.equal(en.recommendedSkills[0], 'huawei-sandbox');
  assert.ok(en.recommendedSkills.includes('huawei-obs'));

  const zh = await callTool('huaweicloud_service_catalog', { intent: '部署静态网站到华为云' });
  assert.equal(zh.recommendedSkills[0], 'huawei-sandbox');

  const webApp = await callTool('huaweicloud_service_catalog', { intent: 'host a web app for preview' });
  assert.equal(webApp.recommendedSkills[0], 'huawei-sandbox');
});

test('service_catalog keeps storage routing for pure storage intent', async () => {
  const result = await callTool('huaweicloud_service_catalog', { intent: 'store files in an obs bucket' });
  assert.ok(result.recommendedSkills.includes('huawei-obs'));
  assert.notEqual(result.recommendedSkills[0], 'huawei-sandbox');
});

test('service_catalog routes the daily eval set >= 90% (#1158 D10-3)', async () => {
  // Prompts mirror huaweicloud-devkit-test eval/prompts/eval-set-v1.csv. The
  // daily run scores EXP-E01 ("云主机") and EXP-E08 ("ECS 启动失败" diagnostics)
  // too — at 13/15 = 86.7% they failed the 90% gate. HIT = the expected service
  // (and any expected skill) is recommended.
  const cases = [
    { id: 'EXP-E01', intent: '帮我查一下我账号在华北北京四有哪些云主机', expect: ['ECS'] },
    { id: 'EXP-E02', intent: '创建一台 2C4G 的 Ubuntu 云服务器 规格通用型', expect: ['ECS'] },
    { id: 'EXP-E03', intent: '把本地 dist 目录部署成一个公网静态网站', expect: ['OBS'] },
    { id: 'EXP-E04', intent: '给这台服务器绑定一个弹性公网IP', expect: ['EIP'] },
    { id: 'EXP-E05', intent: '看一下我的云数据库MySQL实例的状态', expect: ['RDS'] },
    { id: 'EXP-E06', intent: '创建一个 Redis 缓存实例用于会话存储', expect: ['DCS'] },
    { id: 'EXP-E07', intent: '给生产环境的服务器配置一个每日备份策略', expect: ['CBR'] },
    {
      id: 'EXP-E08',
      intent: '我的ECS启动失败了 帮我分析原因',
      expect: ['ECS'],
      skills: ['huaweicloud-troubleshooting'],
    },
    { id: 'EXP-E09', intent: '开设一个 Kubernetes 集群用于微服务部署', expect: ['CCE'] },
    { id: 'EXP-E10', intent: '部署一个函数处理图片自动压缩', expect: ['FunctionGraph'] },
    { id: 'EXP-E11', intent: '查一下我账号这个月的费用情况', expect: ['BSS'] },
    { id: 'EXP-E12', intent: '把应用日志指标推送到云监控告警', expect: ['CES'] },
    { id: 'EXP-E13', intent: '申请HTTPS证书并配置到我的域名', expect: ['ELB'] },
    { id: 'EXP-E14', intent: '我账号下的用户都有哪些权限 帮我审计一下', expect: ['IAM'] },
    { id: 'EXP-E15', intent: '帮我领一下华为云的代金券', expect: ['Incentive Voucher'] },
  ];
  let hits = 0;
  for (const c of cases) {
    const result = await callTool('huaweicloud_service_catalog', { intent: c.intent });
    const servicesHit = c.expect.some((s) => result.recommendedServices.includes(s));
    const skillsHit = (c.skills || []).every((s) => result.recommendedSkills.includes(s));
    assert.equal(
      servicesHit && skillsHit,
      true,
      `${c.id} ('${c.intent}') should route to ${c.expect.join('/')} ${(c.skills || []).join('/')}`,
    );
    if (servicesHit && skillsHit) hits += 1;
  }
  const accuracy = hits / cases.length;
  assert.ok(accuracy >= 0.9, `Chinese-intent routing accuracy ${accuracy.toFixed(3)} < 0.9`);
});

test('service_catalog routes diagnostic intents to huaweicloud-troubleshooting (#1158 D10-3)', async () => {
  const intents = ['OBS 上传报错怎么排查', '调用 API 失败 帮我看看错误码', '云服务器无法启动 需要诊断'];
  for (const intent of intents) {
    const result = await callTool('huaweicloud_service_catalog', { intent });
    assert.ok(
      result.recommendedSkills.includes('huaweicloud-troubleshooting'),
      `'${intent}' should recommend huaweicloud-troubleshooting`,
    );
  }
});

test('service_catalog routes 云主机 to ECS (#1158 D10-3)', async () => {
  const result = await callTool('huaweicloud_service_catalog', { intent: '查看云主机列表' });
  assert.ok(result.recommendedServices.includes('ECS'), '云主机 must route to ECS');
});

test('service_catalog matches CJK+ASCII keywords case-insensitively (#770 D10-3)', async () => {
  // `it` is lowercased before matching; keywords containing ASCII letters
  // (弹性公网IP / NAT网关) must match the lowercased intent.
  const eip = await callTool('huaweicloud_service_catalog', { intent: '申请一个弹性公网IP' });
  assert.ok(eip.recommendedServices.includes('EIP'));
  const nat = await callTool('huaweicloud_service_catalog', { intent: '查看NAT网关' });
  assert.ok(nat.recommendedServices.includes('VPC'));
});

test('findSkillsRoot skips stale dirs without SKILL.md and picks the first real skills root', () => {
  const base = mkdtempSync(join(tmpdir(), 'huaweicloud-skills-root-'));
  try {
    const empty = join(base, 'empty');
    const stale = join(base, 'stale');
    const real = join(base, 'real');
    mkdirSync(empty);
    mkdirSync(stale);
    mkdirSync(join(stale, 'leftover'), { recursive: true });
    mkdirSync(join(real, 'huawei-ecs'), { recursive: true });
    writeFileSync(join(real, 'huawei-ecs', 'SKILL.md'), '---\nname: huawei-ecs\n---\n', 'utf8');

    assert.equal(findSkillsRoot([empty, stale, real]), real);
    assert.equal(findSkillsRoot([empty, stale]), null);
    assert.equal(findSkillsRoot([]), null);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('listSkillDirs ignores files, subdirs without SKILL.md, and counts symlinked skill dirs', () => {
  const base = mkdtempSync(join(tmpdir(), 'huaweicloud-list-skills-'));
  try {
    const root = join(base, 'root');
    const external = join(base, 'external');
    mkdirSync(root, { recursive: true });
    mkdirSync(join(external, 'huawei-vpc'), { recursive: true });
    writeFileSync(join(external, 'huawei-vpc', 'SKILL.md'), '---\nname: huawei-vpc\n---\n', 'utf8');
    symlinkSync(join(external, 'huawei-vpc'), join(root, 'huawei-vpc'));
    mkdirSync(join(root, 'no-skill'));
    writeFileSync(join(root, 'stray.md'), 'x');

    assert.deepEqual(
      listSkillDirs(root).sort((a, b) => a.localeCompare(b)),
      ['huawei-vpc'],
    );
    assert.deepEqual(listSkillDirs(join(base, 'missing')), []);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('auth_switch temporary sets runtime credentials for api path', async () => {
  const prev = {
    AK: process.env.HW_ACCESS_KEY,
    SK: process.env.HW_SECRET_KEY,
  };
  delete process.env.HW_ACCESS_KEY;
  delete process.env.HW_SECRET_KEY;
  try {
    const out = await callTool('huaweicloud_auth_switch', {
      mode: 'memory',
      action: 'temporary',
      ak: 'RUNTIME_AK',
      sk: 'RUNTIME_SK',
      region: 'cn-north-4',
    });
    assert.equal(out.scope, 'temporary');
    const resolved = resolveCredentialsWithRuntime({});
    assert.equal(resolved.ak, 'RUNTIME_AK');
  } finally {
    clearRuntimeCredentials();
    if (prev.AK === undefined) delete process.env.HW_ACCESS_KEY;
    else process.env.HW_ACCESS_KEY = prev.AK;
    if (prev.SK === undefined) delete process.env.HW_SECRET_KEY;
    else process.env.HW_SECRET_KEY = prev.SK;
  }
});

test('auth_switch clear resets runtime', async () => {
  const isolatedHome = mkdtempSync(join(tmpdir(), 'huaweicloud-auth-clear-'));
  const prevHome = process.env.HUAWEICLOUD_HOME;
  process.env.HUAWEICLOUD_HOME = isolatedHome;
  try {
    setRuntimeCredentials('A', 'B', undefined, 'cn-north-4');
    const out = await callTool('huaweicloud_auth_switch', { action: 'clear' });
    assert.equal(out.status, 'cleared');
    let threw = false;
    try {
      resolveCredentialsWithRuntime({});
    } catch {
      threw = true;
    }
    assert.equal(threw, true);
  } finally {
    if (prevHome === undefined) delete process.env.HUAWEICLOUD_HOME;
    else process.env.HUAWEICLOUD_HOME = prevHome;
    rmSync(isolatedHome, { recursive: true, force: true });
  }
});

test('auth_switch persist(mode=import) rejects missing region and keeps import file (#502)', async () => {
  const home = mkdtempSync(join(tmpdir(), 'auth-import-region-'));
  const prevHome = process.env.HUAWEICLOUD_HOME;
  process.env.HUAWEICLOUD_HOME = home;
  try {
    const cfgDir = join(home, '.config', 'huaweicloud');
    mkdirSync(cfgDir, { recursive: true });
    const importFile = join(cfgDir, 'creds-import.json');
    writeFileSync(importFile, JSON.stringify({ ak: 'IMPORT_AK', sk: 'IMPORT_SK' }), 'utf8');

    const out = await callTool('huaweicloud_auth_switch', { mode: 'import', action: 'persist' });

    assert.equal(out.status, 'error');
    assert.equal(out.scope, 'invalid_region');
    assert.match(out.error, /region/);
    // S1 must not be written on a rejected persist.
    assert.equal(existsSync(join(cfgDir, 'credentials.json')), false);
    // Import file must survive for replay.
    assert.equal(existsSync(importFile), true);
  } finally {
    if (prevHome === undefined) delete process.env.HUAWEICLOUD_HOME;
    else process.env.HUAWEICLOUD_HOME = prevHome;
    clearRuntimeCredentials();
    rmSync(home, { recursive: true, force: true });
  }
});

test('auth_switch temporary(mode=import) clears import file on success', async () => {
  const home = mkdtempSync(join(tmpdir(), 'auth-import-temp-'));
  const prevHome = process.env.HUAWEICLOUD_HOME;
  process.env.HUAWEICLOUD_HOME = home;
  try {
    const cfgDir = join(home, '.config', 'huaweicloud');
    mkdirSync(cfgDir, { recursive: true });
    const importFile = join(cfgDir, 'creds-import.json');
    writeFileSync(importFile, JSON.stringify({ ak: 'TMP_AK', sk: 'TMP_SK' }), 'utf8');

    const out = await callTool('huaweicloud_auth_switch', { mode: 'import', action: 'temporary' });

    assert.equal(out.scope, 'temporary');
    assert.equal(existsSync(importFile), false, 'import file should be cleared after successful temporary set');
    assert.equal(resolveCredentialsWithRuntime({}).ak, 'TMP_AK');
  } finally {
    if (prevHome === undefined) delete process.env.HUAWEICLOUD_HOME;
    else process.env.HUAWEICLOUD_HOME = prevHome;
    clearRuntimeCredentials();
    rmSync(home, { recursive: true, force: true });
  }
});

test('auth_switch persist(mode=import) with STS token is rejected and clears import file', async () => {
  const home = mkdtempSync(join(tmpdir(), 'auth-import-sts-'));
  const prevHome = process.env.HUAWEICLOUD_HOME;
  process.env.HUAWEICLOUD_HOME = home;
  try {
    const cfgDir = join(home, '.config', 'huaweicloud');
    mkdirSync(cfgDir, { recursive: true });
    const importFile = join(cfgDir, 'creds-import.json');
    writeFileSync(
      importFile,
      JSON.stringify({ ak: 'STS_AK', sk: 'STS_SK', securityToken: 'STS_TOK', region: 'cn-north-4' }),
      'utf8',
    );

    const out = await callTool('huaweicloud_auth_switch', { mode: 'import', action: 'persist' });

    assert.equal(out.status, 'error');
    assert.equal(out.scope, 'rejected');
    assert.equal(
      existsSync(importFile),
      false,
      'unfixable STS import must be cleared — no replay value, and no plaintext token residual',
    );
  } finally {
    if (prevHome === undefined) delete process.env.HUAWEICLOUD_HOME;
    else process.env.HUAWEICLOUD_HOME = prevHome;
    clearRuntimeCredentials();
    rmSync(home, { recursive: true, force: true });
  }
});
