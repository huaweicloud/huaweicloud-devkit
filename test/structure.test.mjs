import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import test from 'node:test';

const root = fileURLToPath(new URL('..', import.meta.url));
const pluginRoot = join(root, 'plugins', 'huaweicloud-core');

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

test('Codex plugin manifest and marketplace are installable', () => {
  const manifest = readJson(join(pluginRoot, '.codex-plugin', 'plugin.json'));
  assert.equal(manifest.name, 'huaweicloud-devkit');
  assert.equal(manifest.skills, './skills/');
  assert.equal(manifest.mcpServers, './.mcp.json');
  assert.ok(!Object.hasOwn(manifest, 'hooks'), 'Codex manifest keeps hooks out');

  const marketplace = readJson(join(root, '.agents', 'plugins', 'marketplace.json'));
  assert.equal(marketplace.name, 'huaweicloud-devkit');
  assert.equal(marketplace.plugins[0].name, 'huaweicloud-devkit');
  assert.equal(marketplace.plugins[0].source.path, './plugins/huaweicloud-core');
});

test('OpenClaw plugin manifest matches other agent manifests', () => {
  const openclaw = readJson(join(pluginRoot, 'openclaw.plugin.json'));
  assert.equal(openclaw.name, 'huaweicloud-devkit');
  assert.equal(openclaw.family, 'bundle-plugin');
  assert.equal(openclaw.bundleFormat, 'codex');
  assert.ok(existsSync(join(pluginRoot, 'openclaw.plugin.json')));

  // All plugin.json names must be consistent
  const manifests = [
    join(pluginRoot, '.codex-plugin', 'plugin.json'),
    join(pluginRoot, '.claude-plugin', 'plugin.json'),
    join(pluginRoot, '.cursor-plugin', 'plugin.json'),
    join(pluginRoot, '.workbuddy-plugin', 'plugin.json'),
    join(pluginRoot, '.hermes-plugin', 'plugin.json'),
    join(pluginRoot, 'openclaw.plugin.json'),
  ];
  const names = new Set(manifests.map((p) => readJson(p).name));
  assert.equal(names.size, 1, 'All plugin.json name fields must be identical');
});

test('OpenCode integration exposes skills, commands, and MCP config', () => {
  assert.ok(existsSync(join(root, 'integrations', 'opencode', 'opencode.json')));
  assert.ok(existsSync(join(root, 'integrations', 'opencode', 'commands', 'huaweicloud-doctor.md')));
  assert.ok(existsSync(join(root, 'integrations', 'opencode', 'skills', 'huaweicloud-core', 'SKILL.md')));
});

test('Hermes MCP Catalog manifest is present and valid', () => {
  const manifestPath = join(root, 'integrations', 'hermes', 'manifest.yaml');
  assert.ok(existsSync(manifestPath), 'Missing integrations/hermes/manifest.yaml');

  const yaml = readFileSync(manifestPath, 'utf8');

  assert.match(yaml, /manifest_version:\s*1/);
  assert.match(yaml, /name:\s*huaweicloud-devkit/);
  assert.match(yaml, /transport:/);
  assert.match(yaml, /type:\s*stdio/);
  assert.match(yaml, /command:\s*['"]node['"]/);
  assert.match(yaml, /mcp-server\.mjs/);
  assert.match(yaml, /install:/);
  assert.match(yaml, /type:\s*git/);
  assert.match(yaml, /huaweicloud\/huaweicloud-devkit/);
  assert.match(yaml, /--target hermes --skip-mcp-server/);
  assert.match(yaml, /post_install:/);
});

test('plugin skills are compact meta-skills instead of service encyclopedia entries', () => {
  const skillsDir = join(pluginRoot, 'skills');
  const skillNames = readdirSync(skillsDir).filter((name) => existsSync(join(skillsDir, name, 'SKILL.md')));
  const requiredMetaSkills = [
    'huaweicloud-api-and-sdk',
    'huaweicloud-capability-discovery',
    'huaweicloud-cli-and-auth',
    'huaweicloud-core',
    'huaweicloud-safety',
    'huaweicloud-troubleshooting',
  ];
  for (const name of requiredMetaSkills) {
    assert.ok(skillNames.includes(name), `Missing meta-skill: ${name}`);
  }
  assert.ok(skillNames.length >= 6, 'Should have at least 6 skills');

  for (const name of skillNames) {
    const body = readFileSync(join(skillsDir, name, 'SKILL.md'), 'utf8');
    assert.match(body, /^---\r?\nname: /);
    assert.doesNotMatch(body, /TODO|\[TODO/i);
  }
});

test('skills document KooCLI installation, operation discovery, region intent, and password safety', () => {
  const cliSkill = readFileSync(join(pluginRoot, 'skills', 'huaweicloud-cli-and-auth', 'SKILL.md'), 'utf8');
  assert.match(cliSkill, /support\.huaweicloud\.com\/qs-hcli\/hcli_02_003\.html/);
  assert.match(cliSkill, /HCLOUD_BIN/);
  assert.match(cliSkill, /--server\.nics\.1\.subnet_id/);
  assert.match(cliSkill, /--param=value/);

  const discoverySkill = readFileSync(
    join(pluginRoot, 'skills', 'huaweicloud-capability-discovery', 'SKILL.md'),
    'utf8',
  );
  assert.match(discoverySkill, /hcloud <Service> --help/);
  assert.match(discoverySkill, /Singapore.*ap-southeast-3/s);
  assert.match(discoverySkill, /No blind all-region scans/);

  // E: billing skill must split Partner vs Customer-level BSS APIs and not
  // mis-diagnose APIGW.0301 as a missing cli-domain-id.
  const billingSkill = readFileSync(join(pluginRoot, 'skills', 'huawei-billing', 'SKILL.md'), 'utf8');
  assert.match(billingSkill, /Partner vs Customer-level APIs/);
  assert.match(billingSkill, /ListCustomerCouponChangeRecords/);
  assert.match(billingSkill, /ListQuotaCoupons/);
  assert.match(billingSkill, /identity, not domain-id/);

  // I: cli-and-auth documents the 4-step <Operation> --help discovery chain.
  assert.match(cliSkill, /hcloud <Service> <Operation> --help/);
  assert.match(cliSkill, /step 3 \(`<Operation> --help`\) is never skippable/);

  const safetySkill = readFileSync(join(pluginRoot, 'skills', 'huaweicloud-safety', 'SKILL.md'), 'utf8');
  assert.match(safetySkill, /shell history/i);
  assert.match(safetySkill, /huaweicloud_run_approved_command/);

  // Verify KooCLI install URLs match official download URLs
  assert.ok(cliSkill.includes('huaweicloud-cli-windows-amd64.zip'), 'Windows download URL');
  assert.ok(cliSkill.includes('huaweicloud-cli-linux-amd64.tar.gz'), 'Linux download URL');
  assert.ok(cliSkill.includes('huaweicloud-cli-mac-arm64.tar.gz'), 'macOS download URL');

  // Verify KooCLI version pairing: fixed downloads pin cli/<kooCliVersion>, no stale endpoint
  const pkg = readJson(join(root, 'package.json'));
  const kooCliVersion = pkg.kooCliVersion;
  assert.match(kooCliVersion ?? '', /^\d+\.\d+\.\d+$/, 'package.json declares kooCliVersion');
  assert.ok(cliSkill.includes(`cli/${kooCliVersion}`), `cli-and-auth skill pins cli/${kooCliVersion} download URLs`);
  assert.ok(!cliSkill.includes('hwcloudcli.obs.cn-north-1'), 'no stale hwcloudcli endpoint in cli-and-auth');
});

test('OBS skill documents the correct empty-bucket delete command', () => {
  const obsSkill = readFileSync(join(pluginRoot, 'skills', 'huawei-obs', 'SKILL.md'), 'utf8');
  const pitfalls = readFileSync(join(pluginRoot, 'skills', 'huawei-obs', 'references', 'common-pitfalls.md'), 'utf8');
  assert.match(obsSkill, /`OBS rm obs:\/\/<bucket> -f`/);
  assert.match(obsSkill, /`hcloud OBS rm obs:\/\/<bucket> -f`/);
  assert.doesNotMatch(obsSkill, /\| Delete bucket\s*\| `hcloud OBS rm obs:\/\/<bucket> -r`/);
  assert.match(pitfalls, /`hcloud OBS rm obs:\/\/<bucket> -f`/);
  assert.doesNotMatch(pitfalls, /`hcloud OBS rm obs:\/\/<bucket> -r`/);
});

test('skill SKILL.md files meet minimum content quality bar', () => {
  const skillsDir = join(pluginRoot, 'skills');
  const skillNames = readdirSync(skillsDir).filter((name) => existsSync(join(skillsDir, name, 'SKILL.md')));

  const exceptions = new Set([
    'huaweicloud-api-and-sdk',
    'huaweicloud-safety',
    'huaweicloud-troubleshooting',
    'huawei-getting-started',
  ]);

  for (const name of skillNames) {
    const body = readFileSync(join(skillsDir, name, 'SKILL.md'), 'utf8');
    const lines = body.split('\n').length;
    if (exceptions.has(name)) continue;
    assert.ok(lines >= 40, `${name}/SKILL.md has ${lines} lines (min 40)`);
  }
});

test('huawei-cloud-deployment-task-management skill uses verified KooCLI service and operation names', () => {
  const body = readFileSync(join(pluginRoot, 'skills', 'huawei-cloud-deployment-task-management', 'SKILL.md'), 'utf8');
  assert.match(body, /CodeArtsDeploy/);
  assert.match(body, /StartDeployTask/);
  assert.match(body, /ListAllApp/);
  assert.match(body, /DeleteDeployTask/);
  assert.match(body, /ListDeployTasks/);
  assert.match(body, /ShowDeployTaskDetail/);
  assert.match(body, /ListDeployTaskHistoryByDate/);
  assert.match(body, /CheckIsDuplicateAppName/);
  assert.match(body, /CreateApp/);
  assert.match(body, /CreateDeployTaskByTemplate/);
  assert.match(body, /Deploy\.00016902/);
  // Service name is CodeArtsDeploy; CloudDeploy/Deploy are NOT valid KooCLI service names.
  assert.match(body, /CloudDeploy` and `Deploy` are \*\*not\*\* supported service names/);
  // ShowDeployTaskDetail is the deprecated-but-still-maintained detail operation.
  assert.match(body, /deprecated after 2024-09-30/);
  // No legacy or invented operation names.
  assert.doesNotMatch(body, /\bStartTask\b/);
  assert.doesNotMatch(body, /\bListTasks\b/);
  assert.doesNotMatch(body, /\bCreateTask\b/);
  assert.doesNotMatch(body, /\bDeleteTask\b/);
  assert.doesNotMatch(body, /\bDeleteApplication\b/);
});

test('huawei-iam skill documents the validated primary-account judgment rule (#954)', () => {
  const body = readFileSync(join(pluginRoot, 'skills', 'huawei-iam', 'SKILL.md'), 'utf8');
  assert.match(body, /username == domainName/);
  assert.match(body, /huaweicloud_check_account_type/);
  // Both disproved judgment rules must be named so they are not rediscovered.
  assert.match(body, /ShowDomainPasswordPolicy/);
  assert.match(body, /principal_id == account_id/);

  const quickRef = readFileSync(join(pluginRoot, 'skills', 'huawei-iam', 'references', 'quick-ref.md'), 'utf8');
  assert.match(quickRef, /STS GetCallerIdentity/);
  assert.match(quickRef, /KeystoneListAuthDomains/);
  assert.match(quickRef, /username == domainName/);
  assert.match(quickRef, /assumed-agency/);
});

test('huawei-ecs create-instance documents the large-user_data JSON-file path (#964)', () => {
  const body = readFileSync(join(pluginRoot, 'skills', 'huawei-ecs', 'references', 'create-instance.md'), 'utf8');
  // The oversized-parameter escape hatch: file-based params keep the MCP approval channel.
  assert.match(body, /--cli-jsonInput/);
  assert.match(body, /body\.server\.user_data/);
  // The three global flags are absent from operation-level --help, so naming them is HELPFUL knowledge.
  assert.match(body, /--skeleton/);
  assert.match(body, /--dryrun/);
  // The observed anti-pattern (abandoning MCP tools for a direct shell call) must be called out.
  assert.match(body, /do NOT abandon the MCP channel/i);
});

test('huawei-ecs troubleshooting covers volume-type sellout and RHEL-family firewalld (#971)', () => {
  const body = readFileSync(join(pluginRoot, 'skills', 'huawei-ecs', 'references', 'troubleshooting.md'), 'utf8');
  // A: Ecs.0044 must be a distinct row from Ecs.0319 (volume type vs flavor capacity).
  assert.match(body, /Ecs\.0044/);
  assert.match(body, /root_volume\.volumetype/);
  // B: the firewalld section must cover the RHEL family (not just EulerOS), record the
  // unverified Rocky observation honestly, and point at the no-SSH cloud-init recovery path.
  assert.match(body, /RHEL 系/);
  assert.match(body, /Rocky/);
  assert.match(body, /根因未验证/);
  assert.match(body, /无需登录实例|cloud-init/);
});

test('skills with references have non-empty reference files', () => {
  const skillsDir = join(pluginRoot, 'skills');
  const skillNames = readdirSync(skillsDir).filter((name) => existsSync(join(skillsDir, name, 'SKILL.md')));

  for (const name of skillNames) {
    const refDir = join(skillsDir, name, 'references');
    if (!existsSync(refDir)) continue;
    const refFiles = readdirSync(refDir).filter((f) => f.endsWith('.md'));
    for (const ref of refFiles) {
      const body = readFileSync(join(refDir, ref), 'utf8');
      const lines = body.split('\n').length;
      assert.ok(lines >= 10, `${name}/references/${ref} has ${lines} lines (min 10)`);
    }
  }
});

test('web/static-site deployment intent offers target options with sandbox first, not OBS default', () => {
  const core = readFileSync(join(pluginRoot, 'skills', 'huaweicloud-core', 'SKILL.md'), 'utf8');
  assert.match(core, /Deployment Target Options \(MANDATORY GATE/);
  assert.match(core, /Sandbox \(DevStation\) — recommended/);
  assert.match(core, /NEVER default to a single service such as OBS/);
  // Mandatory gate: the options must be presented via the question tool, never skipped.
  assert.match(core, /MUST present the target options via the `question` tool/);
  assert.match(core, /NEVER infer or default the target/);

  const obs = readFileSync(join(pluginRoot, 'skills', 'huawei-obs', 'SKILL.md'), 'utf8');
  assert.match(obs, /Routing Guard: Deploy vs Store/);
  assert.match(obs, /do NOT default to OBS/);
  assert.match(obs, /① huawei-sandbox \(recommended\)/);

  const sandbox = readFileSync(join(pluginRoot, 'skills', 'huawei-sandbox', 'SKILL.md'), 'utf8');
  assert.match(sandbox, /present options, sandbox first/i);
  assert.match(sandbox, /建议优先部署到沙箱/);

  const discovery = readFileSync(join(pluginRoot, 'skills', 'huaweicloud-capability-discovery', 'SKILL.md'), 'utf8');
  assert.match(discovery, /Deployment Target Options/);
  assert.match(discovery, /do NOT default to OBS/);

  // Deployment-target options must surface the OBS custom-domain reminder and
  // the ECS EIP pairing reminder in every skill that presents the options.
  const optionGates = [
    {
      name: 'huaweicloud-core',
      body: core,
      sectionMarker: '## Deployment Target Options (MANDATORY GATE',
      order: ['Sandbox (DevStation)', 'OBS static website hosting', 'ECS', 'CCE'],
    },
    {
      name: 'huawei-sandbox',
      body: sandbox,
      sectionMarker: '## Target-Selection Gate',
      order: ['沙箱 (Sandbox)', 'OBS 静态托管', 'ECS', 'CCE'],
    },
    {
      name: 'huawei-obs',
      body: obs,
      sectionMarker: '## Routing Guard: Deploy vs Store',
      order: ['① huawei-sandbox (recommended)', '② OBS static hosting', '③ ECS', '④ CCE'],
    },
    {
      name: 'huaweicloud-capability-discovery',
      body: discovery,
      sectionMarker: '## Deployment Target Options (MANDATORY',
      order: ['① huawei-sandbox', '② huawei-obs', '③ huawei-ecs', '④ huawei-cce'],
    },
  ];
  for (const { name, body, sectionMarker, order } of optionGates) {
    const start = body.indexOf(sectionMarker);
    assert.ok(start !== -1, `${name}: mandatory deployment-target gate section missing`);
    // Scope the guard to the gate section only (from the section title up to
    // the next `## ` heading). EIP/域名 trigger words elsewhere in the file
    // (e.g. Cross-Skill References, other hard rules) must not mask a missing
    // reminder inside the gate section itself.
    const nextHeading = body.indexOf('\n## ', start + sectionMarker.length);
    const section = nextHeading === -1 ? body.slice(start) : body.slice(start, nextHeading);
    assert.match(section, /MUST present/, `${name}: gate must use MUST-present wording`);
    assert.match(section, /`question` tool/, `${name}: gate must mandate the question tool`);
    assert.match(section, /NEVER infer or default/, `${name}: gate must carry the NEVER infer or default hard rule`);
    let pos = -1;
    for (const option of order) {
      const idx = section.indexOf(option, pos + 1);
      assert.ok(idx > pos, `${name}: option "${option}" missing or out of fixed order`);
      pos = idx;
    }
    assert.match(section, /域名/, `${name}: OBS option must carry the custom-domain reminder`);
    assert.match(section, /EIP/, `${name}: ECS option must carry the EIP pairing reminder`);
    assert.match(section, /弹性公网/, `${name}: ECS option must name EIP in Chinese for the prompt`);
  }
});

test('devbridge uses the valid `list` command, not the non-existent `ls`', () => {
  const sandbox = readFileSync(join(pluginRoot, 'skills', 'huawei-sandbox', 'SKILL.md'), 'utf8');
  const sessionManager = readFileSync(join(pluginRoot, 'src', 'sandbox', 'session-manager.mjs'), 'utf8');

  assert.doesNotMatch(sandbox, /devbridge ls\b/);
  assert.match(sandbox, /devbridge list\b/);

  assert.doesNotMatch(sessionManager, /devbridge ls\b/);
  assert.match(sessionManager, /devbridge list -j/);
});

test('huawei-sandbox skill documents devbridge description and host/connect traps', () => {
  const body = readFileSync(join(pluginRoot, 'skills', 'huawei-sandbox', 'SKILL.md'), 'utf8');
  assert.match(body, /only Chinese characters, digits, letters/);
  assert.match(body, /Connection failed, retrying/);
  assert.match(body, /devbridge host/);
  assert.match(body, /expose_via_devbridge/);
});

test('devbridge tunnel handling is migrated to the s2 gateway domain', () => {
  const sandbox = readFileSync(join(pluginRoot, 'skills', 'huawei-sandbox', 'SKILL.md'), 'utf8');
  const sessionManager = readFileSync(join(pluginRoot, 'src', 'sandbox', 'session-manager.mjs'), 'utf8');

  // Code must construct tunnel URLs exclusively from the s2 gateway domain.
  // The guard must also catch regex-literal occurrences where dots are escaped
  // (`cn-north-4-bridge\.myhuaweicloud\.com`) — plain dot matching is blind to those.
  assert.match(sessionManager, /devbridge-s2\.hwtunnel\.com/);
  assert.doesNotMatch(sessionManager, /cn-north-4-bridge\\?\.myhuaweicloud\\?\.com/);

  // A migrated gateway serves a placeholder page with HTTP 200 — the check must inspect the body.
  assert.match(sessionManager, /服务已迁移/);

  // The skill must teach the new URL form and the dead legacy form.
  assert.match(sandbox, /devbridge-s2\.hwtunnel\.com/);
  assert.doesNotMatch(sandbox, /https:\/\/<id>-<port>\.cn-north-4-bridge\.myhuaweicloud\.com/);
});

test('devbridge 0.2.x flow: auth capability probe, version detection, in-place upgrade guidance', () => {
  const sandbox = readFileSync(join(pluginRoot, 'skills', 'huawei-sandbox', 'SKILL.md'), 'utf8');
  const tools = readFileSync(join(pluginRoot, 'src', 'tools.mjs'), 'utf8');

  // SKILL.md must never teach the removed 0.1.x login flow (--huaweicloud SSO flag is
  // gone from every 0.2.x build), and the obsolete warning row must stay gone.
  assert.doesNotMatch(sandbox, /auth login --huaweicloud/);
  assert.doesNotMatch(sandbox, /Login needs --huaweicloud/);
  assert.match(sandbox, /Never expose tunnel details/);

  // Auth is API Key only (2026-11-04 定稿：AK/SK login removed).
  // The waterfall: keyring (ours + platform legacy) → auto-create fallback → file.
  assert.match(sandbox, /API_KEY_KEYRING/);
  assert.match(sandbox, /API_KEY_AUTO/);
  assert.match(sandbox, /API_KEY_FILE|NO_CREDENTIAL/);
  assert.match(sandbox, /hwcloud keyring get HW_DEVBRIDGE_API_KEY 2>&1/, 'keyring read must capture stderr');
  assert.match(sandbox, /devbridge_/);
  // AK/SK login commands must NOT appear
  assert.doesNotMatch(sandbox, /auth login --access-key/, 'AK/SK login must be removed from skill');
  assert.doesNotMatch(sandbox, /AKSK_SUPPORTED/, 'AKSK_SUPPORTED mode must be removed from skill');

  // The API Key guidance must survive, incl. version detection
  // and the in-place upgrade.
  assert.match(sandbox, /auth login --api-key "\$HW_API_KEY"/);
  assert.match(sandbox, /devbridge version/);
  assert.match(sandbox, /devbridge-install\.sh -s/);
  assert.match(sandbox, /devstation\.connect\.huaweicloud\.com\/space\/devbridge\/apikey/);
  assert.match(sandbox, /HW_API_KEY/);

  // The credentials tool must support injecting the DevBridge API Key:
  // - env-first precedence (keeps the long-lived key out of the conversation)
  // - separate storage from the temporary AK/SK (/tmp/hw_api_key vs /tmp/hw_creds.sh)
  assert.match(tools, /api_key/);
  assert.match(tools, /process\.env\.HW_API_KEY \|\| args\.api_key/);
  assert.match(tools, /\/tmp\/hw_api_key/);
  assert.match(sandbox, /\/tmp\/hw_api_key/);

  // The API Key must NOT be written into the shared AK/SK creds script.
  const credsWrite = tools.match(/const credsScript = \[[\s\S]*?\]/);
  assert.ok(credsWrite, 'credsScript block not found in tools.mjs');
  assert.doesNotMatch(credsWrite[0], /HW_API_KEY/);

  // The CodeArts Doer sidecopy must mirror the API-Key-only flow and not regress
  // to the removed AK/SK or 0.1.x flows.
  const sidecopy = readFileSync(join(root, '.codeartsdoer', 'skills', 'huawei-sandbox', 'SKILL.md'), 'utf8');
  assert.doesNotMatch(sidecopy, /auth login --huaweicloud/);
  assert.doesNotMatch(sidecopy, /res-hd\.hc-cdn\.cn/);
  assert.doesNotMatch(sidecopy, /devbridge ls\b/);
  assert.doesNotMatch(sidecopy, /https:\/\/<id>-<port>\.cn-north-4-bridge/);
  // AK/SK login must be removed from sidecopy (API Key only, 2026-11-04)
  assert.doesNotMatch(sidecopy, /auth login --access-key/, 'sidecopy must not teach AK/SK login');
  assert.doesNotMatch(sidecopy, /AUTH_MODE=AKSK_SUPPORTED/, 'sidecopy must not reference AKSK_SUPPORTED');
  assert.doesNotMatch(sidecopy, /AUTH_MODE=API_KEY_ONLY/);
  assert.match(sidecopy, /auth login --api-key "\$HW_API_KEY"/);
  assert.match(sidecopy, /API_KEY_KEYRING|hwcloud keyring get HW_DEVBRIDGE_API_KEY/);
  assert.match(sidecopy, /devbridge-s2\.hwtunnel\.com/);
  assert.match(sidecopy, /\/tmp\/hw_api_key/);
});

test('proxy nginx template listens on targetPort, not the stale listenPort (#738)', () => {
  const sessionManager = readFileSync(join(pluginRoot, 'src', 'sandbox', 'session-manager.mjs'), 'utf8');

  // The proxy template must reference ${targetPort} (the auto-incremented port),
  // not ${listenPort} (the original requested port which may be occupied).
  // spa/static already used targetPort; proxy must follow suit.
  const proxyBlock = sessionManager.match(/proxy: `server \{[\s\S]*?\}`/);
  assert.ok(proxyBlock, 'proxy nginx template block not found');
  assert.match(proxyBlock[0], /listen \$\{targetPort\}/);
  assert.doesNotMatch(proxyBlock[0], /listen \$\{listenPort\}/);
});

test('effectiveNodePort for proxy resolves via the pure resolveProxyNodePort helper on targetPort (#738)', () => {
  const sessionManager = readFileSync(join(pluginRoot, 'src', 'sandbox', 'session-manager.mjs'), 'utf8');

  // effectiveNodePort must track the resolved targetPort so the Node app and
  // nginx stay in sync after auto-increment, and the resolution must be
  // extractable into a pure, unit-testable function (Spec v2 C).
  const nodePortBlock = sessionManager.match(
    /const effectiveNodePort =[\s\S]*?resolveProxyNodePort\(nodePort, targetPort[^;]*;[\s\S]*?\n\s*: undefined;/,
  );
  assert.ok(nodePortBlock, 'effectiveNodePort block not found');
  const block = nodePortBlock[0];
  assert.match(block, /resolveProxyNodePort\(nodePort, targetPort/);
  assert.doesNotMatch(block, /nodePort !== listenPort/);

  const helper = sessionManager.match(
    /export async function resolveProxyNodePort\(nodePort, nginxListenPort, isPortInUse\)[\s\S]*?\n\}/,
  );
  assert.ok(helper, 'resolveProxyNodePort helper not found');
  assert.match(helper[0], /nodePort && nodePort !== nginxListenPort \? nodePort : nginxListenPort \+ 1/);
  assert.match(helper[0], /candidate === nginxListenPort \|\| \(await isPortInUse\(candidate\)\)/);
});

test('port conflict and drift warnings use the unified logic for all nginx types (#738)', () => {
  const sessionManager = readFileSync(join(pluginRoot, 'src', 'sandbox', 'session-manager.mjs'), 'utf8');

  // The #736 stopgap formatProxyPortWarning must be retired; proxy must get the
  // same conflict/drift warnings as spa/static (Spec v2 B).
  assert.doesNotMatch(sessionManager, /formatProxyPortWarning/);
  assert.match(sessionManager, /formatPortConflictWarning\(basePort, targetPort\)/);
  assert.match(sessionManager, /formatPortDriftWarning\(basePort, targetPort\)/);
  assert.doesNotMatch(sessionManager, /nginxType !== 'proxy'\s*\?\s*formatPortDriftWarning/);
});

test('proxy port warnings are surfaced alongside the tunnel warning (#738)', () => {
  const sessionManager = readFileSync(join(pluginRoot, 'src', 'sandbox', 'session-manager.mjs'), 'utf8');

  // portWarning must always be collected (not hidden behind the tunnel check)
  // so SSR port auto-increment is visible to the caller.
  assert.match(sessionManager, /if \(conflictWarning\)/);
  assert.match(sessionManager, /warnings\.push\(conflictWarning\)/);
  assert.match(sessionManager, /warnings\.join\(' \| '\)/);
});

test('all plugin manifests are valid JSON', () => {
  const manifests = [
    join(pluginRoot, '.codex-plugin', 'plugin.json'),
    join(pluginRoot, '.claude-plugin', 'plugin.json'),
    join(pluginRoot, '.cursor-plugin', 'plugin.json'),
    join(pluginRoot, '.workbuddy-plugin', 'plugin.json'),
    join(pluginRoot, '.hermes-plugin', 'plugin.json'),
  ];
  for (const path of manifests) {
    const data = readJson(path);
    assert.ok(data.name, `Manifest ${path} missing name`);
    assert.ok(data.skills || data.interface, `Manifest ${path} missing skills/interface`);
  }
});

test('safety policy.json is valid and has required fields', () => {
  const policy = readJson(join(pluginRoot, 'safety', 'policy.json'));
  assert.ok(Array.isArray(policy.secretKeyNamePatterns));
  assert.ok(policy.secretKeyNamePatterns.length >= 5);
  assert.ok(Array.isArray(policy.writeOperationPrefixes));
  assert.ok(policy.writeOperationPrefixes.length >= 10);
  assert.ok(Array.isArray(policy.blockedSecretOperations));
  assert.ok(Array.isArray(policy.credentialFilePatterns));
});

test('cloud risk rules are present and public-safe', () => {
  const rulesPath = join(pluginRoot, 'safety', 'rules', 'cloud-risk-rules.json');
  assert.ok(existsSync(rulesPath), 'Missing cloud-risk-rules.json');

  const catalog = readJson(rulesPath);
  assert.equal(catalog.version, '0.1.0');
  assert.ok(Array.isArray(catalog.rules), 'rules must be an array');
  assert.ok(catalog.rules.length >= 9, 'Expected baseline cloud risk rules');

  const ids = new Set();
  const allowedSeverities = new Set(['deny', 'warn', 'info']);
  const allowedStages = new Set(['command', 'artifact', 'deploy_plan']);
  for (const rule of catalog.rules) {
    assert.match(rule.id, /^hwc-[a-z0-9-]+$/, `Invalid rule id: ${rule.id}`);
    assert.ok(!ids.has(rule.id), `Duplicate rule id: ${rule.id}`);
    ids.add(rule.id);
    assert.ok(allowedSeverities.has(rule.severity), `${rule.id} has invalid severity`);
    assert.ok(Array.isArray(rule.stages) && rule.stages.length > 0, `${rule.id} missing stages`);
    for (const stage of rule.stages) {
      assert.ok(allowedStages.has(stage), `${rule.id} has invalid stage: ${stage}`);
    }
    assert.ok(rule.match && (rule.match.any || rule.match.all), `${rule.id} needs match conditions`);
    assert.ok(rule.message && rule.remediation, `${rule.id} needs message and remediation`);
    assert.doesNotMatch(JSON.stringify(rule), /\baccountId\b|\bticketId\b|\brawText\b|\binternalSource\b/i);
  }
});

test('hooks.json uses Node hook and keeps Python hook for Hermes compatibility', () => {
  const hooksDir = join(pluginRoot, 'hooks');
  const hooksJsonPath = join(hooksDir, 'hooks.json');
  assert.ok(existsSync(hooksJsonPath));
  assert.ok(existsSync(join(hooksDir, 'huaweicloud-safety.mjs')));
  assert.ok(existsSync(join(hooksDir, 'huaweicloud-safety.py')));

  const hooksJson = readFileSync(hooksJsonPath, 'utf8');
  assert.match(hooksJson, /\bnode\b/);
  assert.match(hooksJson, /huaweicloud-safety\.mjs/);
  assert.doesNotMatch(hooksJson, /\bpython3?\b/);
});

test('hook rule model documentation exists', () => {
  const doc = join(root, 'docs', 'hook-rule-model.md');
  assert.ok(existsSync(doc), 'Missing docs/hook-rule-model.md');
  const body = readFileSync(doc, 'utf8');
  assert.match(body, /Hook 规则模型/);
  assert.match(body, /隐私边界/);
  assert.match(body, /huaweicloud_hook_check_command/);
});

test('safety skill teaches proactive hook checks', () => {
  const safetySkill = readFileSync(join(pluginRoot, 'skills', 'huaweicloud-safety', 'SKILL.md'), 'utf8');
  assert.match(safetySkill, /huaweicloud_hook_check_command/);
  assert.match(safetySkill, /huaweicloud_hook_check_artifacts/);
  assert.match(safetySkill, /huaweicloud_hook_check_deploy_plan/);
});

test('.mcp.json is valid and references existing server script', () => {
  const mcpConfig = readJson(join(pluginRoot, '.mcp.json'));
  assert.ok(mcpConfig.mcpServers || mcpConfig.mcp);
});

test('setup-cli.mjs supports the codearts target end to end', () => {
  const setup = readFileSync(join(pluginRoot, 'src', 'setup-cli.mjs'), 'utf8');
  // parseTarget accepts codearts
  assert.match(setup, /'codearts'/);
  // install / uninstall / status functions exist
  assert.match(setup, /async function installCodeArts\(\)/);
  assert.match(setup, /function uninstallCodeArts\(\)/);
  assert.match(setup, /function codeartsStatus\(\)/);
  // path helpers for user-level and project-level codearts dirs
  assert.match(setup, /function codeartsSkillsDir\(\)/);
  assert.match(setup, /function codeartsMcpSettingsFile\(\)/);
  assert.match(setup, /function codeartsProjectSkillsDir\(\)/);
  assert.match(setup, /function codeartsProjectMcpSettingsFile\(\)/);
  assert.match(setup, /function codeartsPluginsDir\(\)/);
  // install copies to user + project skills and registers both MCP configs
  assert.match(setup, /copyDir\(skillsSrc, codeartsSkillsDir\(\)\)/);
  assert.match(setup, /copyDir\(skillsSrc, codeartsProjectSkillsDir\(\)\)/);
  assert.match(setup, /registerCodeartsMcp\(codeartsMcpSettingsFile\(\)\)/);
  assert.match(setup, /registerCodeartsMcp\(codeartsProjectMcpSettingsFile\(\)\)/);
  // MCP registration writes an enabled server with local mode env
  assert.match(setup, /config\.mcpServers\['huaweicloud-devkit'\] = \{/);
  assert.match(setup, /HUAWEICLOUD_AGENT_TOOLKIT_MODE: 'local'/);
  assert.match(setup, /enabled: true,/);
  // command dispatch covers codearts for install / uninstall / status
  const branches = setup.match(/target === 'codearts' \|\| target === 'all'/g);
  const installDispatch = setup.match(/shouldInstall\('codearts'\)/g);
  assert.ok(
    (branches?.length ?? 0) + (installDispatch?.length ?? 0) >= 3,
    `codearts dispatch branches: ${(branches?.length ?? 0) + (installDispatch?.length ?? 0)}`,
  );
  // .installed marker goes to the codearts plugins dir
  assert.match(setup, /function installMarkerDirForTarget\(target\)/);
  assert.match(setup, /if \(target === 'codex'\) return null;/);
  assert.match(setup, /if \(target === 'codearts'\) return codeartsPluginsDir\(\);/);
  assert.match(setup, /function writeInstallMarker\(target\)/);
  // doctor checks the codearts skills dir alongside opencode
  assert.match(
    setup,
    /const skillsOptions = \[[\s\S]*?opencodeSkillsDir\(\)[\s\S]*?codexDesktopSkillsDir\(\)[\s\S]*?codeartsSkillsDir\(\)[\s\S]*?codeartsWorkSkillsDir\(\)[\s\S]*?workbuddySkillsDir\(\)[\s\S]*?dshSkillsDir\(\)[\s\S]*?\];/,
  );
  // help text documents the target
  assert.match(
    setup,
    /--target <opencode\|codex\|codearts\|codearts-work\|workbuddy\|dsh\|officeace\|hermes\|openclaw\|atomcode\|all>/,
  );
  assert.match(setup, /install --target codearts/);
});

test('tools.mjs resolves skills from the codearts directory', () => {
  const tools = readFileSync(join(pluginRoot, 'src', 'tools.mjs'), 'utf8');
  assert.match(tools, /function codeartsSkillsDir\(\)/);
  assert.match(tools, /return join\(home, '\.codeartsdoer', 'skills'\);/);
  // candidates only count when they contain at least one skill with SKILL.md
  assert.match(tools, /export function findSkillsRoot/);
  assert.match(tools, /export function listSkillDirs/);
  assert.match(tools, /existsSync\(join\(root, d\.name, 'SKILL\.md'\)\)/);
  assert.match(
    tools,
    /findSkillsRoot\(\[[\s\S]*?SKILLS_ROOT_DEV[\s\S]*?dshSkillsDir\(\)[\s\S]*?codeartsSkillsDir\(\)[\s\S]*?opencodeSkillsDir\(\)[\s\S]*?workbuddySkillsDir\(\)[\s\S]*?officeaceSkillsRoot\(\)[\s\S]*?\]\)/,
  );
});

test('setup-cli.mjs handles KooCLI sandbox blockers and privacy agreement', () => {
  const setup = readFileSync(join(pluginRoot, 'src', 'setup-cli.mjs'), 'utf8');
  const hcloudProbe = readFileSync(join(pluginRoot, 'src', 'hcloud-probe.mjs'), 'utf8');
  // sandbox detection reads the CodeArts permission config
  assert.match(setup, /function detectCodeartsSandbox\(\)/);
  assert.match(setup, /codearts-data', 'storage', 'permission', 'config\.json'/);
  assert.match(setup, /config\.bash_mode/);
  // hcloud lookup covers HCLOUD_BIN and ~/hcloud on Windows
  assert.match(setup, /from '\.\/hcloud-probe\.mjs'/);
  assert.match(hcloudProbe, /function findHcloudBin\(\)/);
  assert.match(hcloudProbe, /process\.env\.HCLOUD_BIN/);
  assert.match(hcloudProbe, /homedir\(\), 'hcloud', 'hcloud\.exe'/);
  assert.match(hcloudProbe, /sandbox_home_failure/);
  // sandbox warning prompts user to install externally or disable sandbox
  assert.match(setup, /function printSandboxWarning\(/);
  assert.match(setup, /检测到码道沙箱模式/);
  assert.match(setup, /在码道外的终端安装并使用 KooCLI/);
  assert.match(setup, /关闭沙箱模式后重试/);
  // install-hcloud surfaces sandbox guidance on failure and after install
  assert.match(setup, /沙箱模式拦截了 KooCLI 自动安装/);
  // MCP env injects HCLOUD_BIN when an hcloud binary is found
  assert.match(setup, /if \(hcloudBin\) env\.HCLOUD_BIN = hcloudBin\.replace/);
  // doctor warns about sandbox mode with the accurate settings path (#261)
  assert.match(setup, /KooCLI 可能无法写入 ~/);
  assert.match(setup, /设置 → 对话流 → 智能体 终端命令运行模式 → 自动运行/);
});

test('setup-cli.mjs covers hermes restart hints, unix auto-install, and grouped status (#280)', () => {
  const setup = readFileSync(join(pluginRoot, 'src', 'setup-cli.mjs'), 'utf8');
  // Hermes .installed marker is read for restart hints (#280-4)
  assert.match(setup, /hermesPluginsDir\(\), '\.installed'/);
  // Unix install-hcloud executes for real: download → extract → install → verify (#280-3)
  assert.match(setup, /Auto-installing to \$\{binDir\}/);
  assert.match(setup, /spawnSync\('curl', \['-fL', url, '-o', tmpTar\]/);
  assert.match(setup, /spawnSync\('tar', \['-xzf', tmpTar, '-C', tmpdir\(\)\]/);
  // status groups sections by install state, installed first (#280-9)
  assert.match(setup, /stateOrder = \{ installed: 0, partial: 1, unknown: 2, not: 3 \}/);
  assert.match(setup, /已安装: /);
});

test('setup-cli.mjs supports the dsh target end to end', () => {
  const setup = readFileSync(join(pluginRoot, 'src', 'setup-cli.mjs'), 'utf8');
  // SUPPORTED_AGENT_TARGETS includes dsh and parseTarget uses it
  assert.match(setup, /'dsh'/);
  // DSH path helpers and managed patch constants exist
  assert.match(setup, /function dshRoot\(\)/);
  assert.match(setup, /function dshSkillsDir\(\)/);
  assert.match(setup, /function dshProfileDir\(\)/);
  assert.match(setup, /function dshPatchFile\(\)/);
  assert.match(setup, /function dshPluginsDir\(\)/);
  assert.match(setup, /const DSH_MCP_PATCH_START = '# HuaweiCloud DevKit DSH integration start';/);
  assert.match(setup, /const DSH_MCP_PATCH_END = '# HuaweiCloud DevKit DSH integration end';/);
  // install / update / uninstall / status functions exist
  assert.match(setup, /async function installDsh\(\)/);
  assert.match(setup, /async function updateDsh\(\)/);
  assert.match(setup, /function uninstallDsh\(\)/);
  assert.match(setup, /function dshStatus\(\)/);
  // install copies skills/server/safety and registers MCP through cordis.patch.yml
  assert.match(setup, /copyDir\(skillsSrc, dshSkillsDir\(\)\)/);
  assert.match(setup, /copyDir\(srcDir, join\(pluginDest, 'src'\)\)/);
  assert.match(setup, /copyDir\(safetyDir, join\(pluginDest, 'safety'\)\)/);
  assert.match(setup, /ensureDshMcpPatch\(\)/);
  assert.match(setup, /tryInstallDshMcpClient\(\)/);
  // DSH MCP patch uses dsh-mcp-client with stdio local server mode
  assert.match(setup, /name: '@deepseek-ai\/dsh-mcp-client'/);
  assert.match(setup, /serverName: huaweicloud/);
  assert.match(setup, /transport: stdio/);
  assert.match(setup, /failOnStartupError: false/);
  assert.match(setup, /HUAWEICLOUD_AGENT_TOOLKIT_MODE: local/);
  // uninstall removes only the managed patch block
  assert.match(setup, /removeDshMcpPatch\(\)/);
  // command dispatch covers dsh for install / uninstall / status / update
  const branches = setup.match(/target === 'dsh' \|\| target === 'all'/g);
  const installDispatch = setup.match(/shouldInstall\('dsh'\)/g);
  assert.ok(
    (branches?.length ?? 0) + (installDispatch?.length ?? 0) >= 4,
    `dsh dispatch branches: ${(branches?.length ?? 0) + (installDispatch?.length ?? 0)}`,
  );
  // .installed marker goes to the dsh plugins dir
  assert.match(setup, /if \(target === 'dsh'\) return dshPluginsDir\(\);/);
  // doctor checks DSH plugin dir, patch, and skills dir
  assert.match(setup, /const dshPluginDir = dshPluginsDir\(\);/);
  assert.match(setup, /dshPatchConfigured\(\)/);
  assert.match(setup, /dshSkillsDir\(\)/);
  // help text documents the target
  assert.match(
    setup,
    /--target <opencode\|codex\|codearts\|codearts-work\|workbuddy\|dsh\|officeace\|hermes\|openclaw\|atomcode\|all>/,
  );
  assert.match(setup, /install --target dsh/);
});

test('tools.mjs resolves skills from the dsh directory', () => {
  const tools = readFileSync(join(pluginRoot, 'src', 'tools.mjs'), 'utf8');
  assert.match(tools, /function dshSkillsDir\(\)/);
  assert.match(tools, /process\.env\.DSH_HOME \|\| join\(homedir\(\), '\.dsh'\)/);
  assert.match(tools, /return join\(home, 'skills'\);/);
  // stale or empty dirs must not short-circuit the fallback chain
  assert.match(tools, /resolveSkillsRoot[\s\S]*?findSkillsRoot\(\[/);
  assert.match(tools, /\|\|\s*SKILLS_ROOT_DEV/);
  assert.match(
    tools,
    /opencode, codex, codex-desktop, codearts, codearts-work, workbuddy, dsh, officeace, hermes, openclaw, atomcode, or all/,
  );
});

test('tools.mjs resolves skills from the officeace directory', () => {
  const tools = readFileSync(join(pluginRoot, 'src', 'tools.mjs'), 'utf8');
  assert.match(tools, /function officeaceSkillsRoot\(\)/);
  assert.match(tools, /function readOfficeaceRegistryInstallDir\(\)/);
  assert.match(tools, /office-claw/);
  assert.match(tools, /capabilities\.json/);
});

test('setup-cli.mjs supports the officeace target end to end', () => {
  const setup = readFileSync(join(pluginRoot, 'src', 'setup-cli.mjs'), 'utf8');
  assert.match(setup, /'officeace'/);
  assert.match(setup, /async function installOfficeAce\(\)/);
  assert.match(setup, /function uninstallOfficeAce\(\)/);
  assert.match(setup, /function officeaceStatus\(\)/);
  assert.match(setup, /async function updateOfficeAce\(\)/);
  assert.match(setup, /function officeaceCapabilitiesDir\(\)/);
  assert.match(setup, /function officeaceCapabilitiesFile\(\)/);
  assert.match(setup, /function officeaceSkillsDir\(\)/);
  assert.match(setup, /function officeacePluginsDir\(\)/);
  assert.match(setup, /function readOfficeaceRegistryInstallDir\(\)/);
  assert.match(setup, /function ensureOfficeaceMcpInSqlite\(\)/);
  assert.match(setup, /function removeOfficeaceMcpFromSqlite\(\)/);
  assert.match(setup, /function registerOfficeaceSkillEntries\(\)/);
  assert.match(setup, /copyDir\(skillsSrc, officeaceSkillsDir\(\)\)/);
  assert.match(setup, /ensureOfficeaceMcpInSqlite\(\)/);
  assert.match(setup, /registerOfficeaceSkillEntries\(\)/);
  assert.match(setup, /type.*skill.*source.*custom/s);
  assert.match(setup, /mcpServer.*command.*node/s);
  assert.match(setup, /capabilities\.json/);
  const branches = setup.match(/target === 'officeace' \|\| target === 'all'/g);
  const installDispatch = setup.match(/shouldInstall\('officeace'\)/g);
  assert.ok(
    (branches?.length ?? 0) + (installDispatch?.length ?? 0) >= 3,
    `officeace dispatch branches: ${(branches?.length ?? 0) + (installDispatch?.length ?? 0)}`,
  );
  assert.match(setup, /install --target officeace/);
});

test('setup-cli.mjs supports the hermes target end to end', () => {
  const setup = readFileSync(join(pluginRoot, 'src', 'setup-cli.mjs'), 'utf8');
  assert.match(setup, /'hermes'/);
  assert.match(setup, /async function installHermes\(\)/);
  assert.match(setup, /function uninstallHermes\(\)/);
  assert.match(setup, /function hermesStatus\(\)/);
  assert.match(setup, /async function updateHermes\(\)/);
  assert.match(setup, /function hermesHomeDir\(\)/);
  assert.match(setup, /function hermesSkillsDir\(\)/);
  assert.match(setup, /function hermesPluginsDir\(\)/);
  assert.match(setup, /function hermesConfigFile\(\)/);
  assert.match(setup, /function ensureHermesMcpConfig\(\)/);
  assert.match(setup, /function removeHermesMcpConfigBlock\(\)/);
  assert.match(setup, /function ensureHermesHooksConfig\(\)/);
  assert.match(setup, /function removeHermesHooksConfigBlock\(\)/);
  assert.match(setup, /function ensureHermesHookAllowlist\(\)/);
  assert.match(setup, /function hermesHookCommand\(\)/);
  assert.match(setup, /function hermesPythonPluginsDir\(\)/);
  assert.match(setup, /function hermesSafetyPluginDir\(\)/);
  assert.match(setup, /function ensureHermesHookPlugin\(\)/);
  assert.match(setup, /function removeHermesHookPlugin\(\)/);
  assert.match(setup, /copyDir\(skillsSrc, hermesSkillsDir\(\)\)/);
  assert.match(setup, /copyDir\(hooksDir, join\(pluginDest, 'hooks'\)\)/);
  assert.match(setup, /ensureHermesMcpConfig\(\)/);
  assert.match(setup, /ensureHermesHooksConfig\(\)/);
  assert.match(setup, /ensureHermesHookAllowlist\(\)/);
  assert.match(setup, /ensureHermesHookPlugin\(\)/);
  assert.match(setup, /mcp_servers:/);
  assert.match(setup, /huaweicloud-devkit:/);
  assert.match(setup, /HUAWEICLOUD_AGENT_TOOLKIT_MODE: "local"/);
  assert.match(setup, /hooks:/);
  assert.match(setup, /pre_tool_call:/);
  assert.match(setup, /matcher: "terminal"/);
  assert.match(setup, /fail_closed: true/);
  assert.match(setup, /shell-hooks-allowlist\.json/);
  assert.match(setup, /name: huaweicloud-safety/);
  assert.match(setup, /register_hook\("pre_tool_call"/);
  assert.match(setup, /evaluate\(tool_name, args\)/);
  assert.match(setup, /huaweicloud-safety\.py/);
  const branches = setup.match(/target === 'hermes' \|\| target === 'all'/g);
  const installDispatch = setup.match(/shouldInstall\('hermes'\)/g);
  assert.ok(
    (branches?.length ?? 0) + (installDispatch?.length ?? 0) >= 3,
    `hermes dispatch branches: ${(branches?.length ?? 0) + (installDispatch?.length ?? 0)}`,
  );
  assert.match(setup, /install --target hermes/);
  assert.match(setup, /HERMES_HOME/);
  assert.match(setup, /LOCALAPPDATA/);
  assert.match(setup, /--skip-mcp-server/);
  assert.match(setup, /function ensureHermesMcpSdk\(\)/);
  assert.match(setup, /function hermesMcpSdkOk\(\)/);
});

test('setup-cli.mjs supports the version command', () => {
  const setup = readFileSync(join(pluginRoot, 'src', 'setup-cli.mjs'), 'utf8');
  assert.match(setup, /function cmdVersion\(\)/);
  assert.match(setup, /function readInstalledVersion\(/);
  assert.match(setup, /case '--version'/);
  assert.match(setup, /case 'version'/);
});

test('setup-cli.mjs wires the auth reconcile subcommand', () => {
  const setup = readFileSync(join(pluginRoot, 'src', 'setup-cli.mjs'), 'utf8');
  assert.match(setup, /function cmdAuthReconcile\(\)/);
  assert.match(setup, /sub === 'reconcile'/);
  assert.match(setup, /return cmdAuthReconcile\(\)/);
});

test('setup-cli.mjs resolves the active KooCLI profile for configureHcloud', () => {
  const setup = readFileSync(join(pluginRoot, 'src', 'setup-cli.mjs'), 'utf8');
  assert.match(setup, /function configuredProfileName\(\)/);
  assert.match(setup, /resolveManagedProfile\(\)/);
  assert.match(setup, /return name \|\| 'default'/);
  assert.match(setup, /--cli-profile=\$\{configuredProfileName\(\)\}/);
  assert.doesNotMatch(setup, /hcloud configure init/);
});

test('setup-cli.mjs checks for updates on install/update via shared query', () => {
  const setup = readFileSync(join(pluginRoot, 'src', 'setup-cli.mjs'), 'utf8');
  assert.match(setup, /async function checkForUpdate\(\)/);
  assert.match(setup, /queryDistTagsFetch\(/);
  assert.match(setup, /semverCompare\(/);
  const calls = setup.match(/^\s+await checkForUpdate\(\);$/gm);
  assert.ok(calls && calls.length >= 2, 'checkForUpdate should be awaited in both cmdInstall and cmdUpdate');
});

test('tools.mjs resolves skills from the hermes directory', () => {
  const tools = readFileSync(join(pluginRoot, 'src', 'tools.mjs'), 'utf8');
  assert.match(tools, /function hermesSkillsDir\(\)/);
  assert.match(tools, /process\.env\.HERMES_HOME/);
  assert.match(tools, /LOCALAPPDATA/);
  assert.match(tools, /return join\(home, '\.hermes', 'skills'\)/);
  assert.match(tools, /hermesSkillsDir\(\)/);
});

test('tools.mjs resolves skills from the atomcode directory', () => {
  const tools = readFileSync(join(pluginRoot, 'src', 'tools.mjs'), 'utf8');
  assert.match(tools, /function atomcodeSkillsDir\(\)/);
  assert.match(tools, /process\.env\.ATOMCODE_HOME/);
  assert.match(tools, /return join\(home, '\.atomcode', 'skills'\)/);
  assert.match(tools, /atomcodeSkillsDir\(\)/);
});

test('agent-registration reports openclaw registration status', () => {
  const registration = readFileSync(join(pluginRoot, 'src', 'auth', 'agent-registration.mjs'), 'utf8');
  assert.match(registration, /function openclawRegistered\(\)/);
  assert.match(registration, /agent === 'openclaw'/);
  assert.match(registration, /'\.agents', 'huaweicloud-plugins', '\.mcp\.json'/);
});

test('official Huawei Cloud Icons library is integrated', () => {
  const tools = readFileSync(join(pluginRoot, 'src', 'tools.mjs'), 'utf8');
  assert.match(tools, /name: 'huaweicloud_get_service_icon'/);
  assert.match(tools, /getServiceIcon\(args\.service/);

  const snapshotPath = join(pluginRoot, 'src', 'data', 'icons-manifest.v1.json');
  assert.ok(existsSync(snapshotPath), 'Missing icons-manifest.v1.json snapshot');
  const manifest = readJson(snapshotPath);
  assert.ok(Array.isArray(manifest.icons), 'icons must be an array');
  assert.ok(manifest.icons.length >= 100, `Expected at least 100 icons, got ${manifest.icons.length}`);

  const byId = new Map(manifest.icons.map((i) => [i.id, i]));
  for (const id of ['ecs', 'obs', 'vpc', 'modelarts']) {
    const icon = byId.get(id);
    assert.ok(icon, `Missing icon: ${id}`);
    assert.match(icon.logo.source_url, /^https:\/\//, `${id} logo source_url must be https`);
    assert.equal(typeof icon.name, 'string');
  }

  const discovery = readFileSync(join(pluginRoot, 'skills', 'huaweicloud-capability-discovery', 'SKILL.md'), 'utf8');
  assert.match(discovery, /huaweicloud_get_service_icon/);
  assert.match(discovery, /open\.huaweicloud\.com\/openplatform\/icons\.html/);
});

test('tools.mjs registers version-update tools', () => {
  const tools = readFileSync(join(pluginRoot, 'src', 'tools.mjs'), 'utf8');
  for (const name of ['huaweicloud_check_update', 'huaweicloud_upgrade']) {
    assert.match(tools, new RegExp(`name: '${name}'`));
    assert.match(tools, new RegExp(`case '${name}':`));
  }
  assert.match(tools, /from '\.\/update-check\.mjs'/);
});

test('stdio server warms update cache; shared protocol decorates first tool call', () => {
  const server = readFileSync(join(pluginRoot, 'src', 'mcp-server.mjs'), 'utf8');
  assert.match(server, /getRuntimeVersion\(\)/);
  assert.match(server, /getCachedUpdateInfo\(current\)/);
  assert.match(server, /getUpgradePolicy\(\)/);
  const protocol = readFileSync(join(pluginRoot, 'src', 'mcp-protocol.mjs'), 'utf8');
  assert.match(protocol, /applyUpdateHint\(/);
  assert.match(protocol, /peekCachedUpdateInfo\(\)/);
  assert.match(protocol, /getAutoUpgradeNotice\(/);
});

test('hdkitservice-api sends X-HW-Client-Version; SKILL session-start wording', () => {
  const api = readFileSync(join(pluginRoot, 'src', 'sandbox', 'hdkitservice-api.mjs'), 'utf8');
  assert.match(api, /X-HW-Client-Version/);
  assert.match(api, /getRuntimeVersion\(\)/);
  const skill = readFileSync(join(pluginRoot, 'skills', 'huaweicloud-core', 'SKILL.md'), 'utf8');
  assert.match(skill, /先调用 `huaweicloud_check_update` 检查插件版本/);
  assert.match(skill, /若未先行检查，插件会在使用中收到服务端升级提示/);
});

test('auto-upgrade runner is shipped and updates every installed target', () => {
  const runner = readFileSync(join(pluginRoot, 'src', 'auto-upgrade-runner.mjs'), 'utf8');
  const auto = readFileSync(join(pluginRoot, 'src', 'update-auto.mjs'), 'utf8');
  assert.match(runner, /runAutoUpgrade/);
  assert.match(auto, /auto-upgrade-runner\.mjs/);
  assert.match(auto, /'update', '--target', 'all'/);
});

test('tests touching hdkitservice mask the background auto-upgrade', () => {
  const testDir = join(root, 'test');
  for (const name of readdirSync(testDir)) {
    if (!name.endsWith('.test.mjs') || name === 'structure.test.mjs') continue;
    const content = readFileSync(join(testDir, name), 'utf8');
    // Either importing hdkitservice-api or faking a 409 version-gate response
    // reaches maybeAutoUpgrade; without the mask a non-CI machine spawns a REAL
    // detached runner executing `npx update --target all`.
    const touchesVersionGate = content.includes('hdkitservice-api.mjs') || content.includes('HDKIT_VERSION_TOO_OLD');
    if (!touchesVersionGate) continue;
    assert.match(
      content,
      /process\.env\.HUAWEICLOUD_DEVKIT_SKIP_UPDATE\s*=\s*'1'/,
      `${name} references hdkitservice-api.mjs / HDKIT_VERSION_TOO_OLD and must set process.env.HUAWEICLOUD_DEVKIT_SKIP_UPDATE = '1' at file level (a 409 otherwise spawns a REAL detached auto-upgrade runner on non-CI machines)`,
    );
  }
});

test('READMEs recommend @latest for updates', () => {
  const en = readFileSync(join(root, 'README.md'), 'utf8');
  assert.match(en, /huaweicloud-devkit@latest update --target all/);
  const zh = readFileSync(join(root, 'README.zh-CN.md'), 'utf8');
  assert.match(zh, /huaweicloud-devkit@latest update --target all/);
});

test('READMEs disclose telemetry with opt-out method (#871)', () => {
  const en = readFileSync(join(root, 'README.md'), 'utf8');
  assert.match(en, /## Telemetry/);
  assert.match(en, /HUAWEICLOUD_DEVKIT_TELEMETRY=off/);
  assert.match(en, /do\s+not/i); // "What We Do Not Collect"
  assert.match(en, /SHA-256/);

  const zh = readFileSync(join(root, 'README.zh-CN.md'), 'utf8');
  assert.match(zh, /## 遥测/);
  assert.match(zh, /HUAWEICLOUD_DEVKIT_TELEMETRY=off/);
  assert.match(zh, /不.*收集/); // "不收集哪些数据"
  assert.match(zh, /SHA-256/);
});

test('cmdUpdate has no trailing unreachable reinstall; cmdReinstall keeps it', () => {
  const setup = readFileSync(join(pluginRoot, 'src', 'setup-cli.mjs'), 'utf8');
  // cmdUpdate（'update'/'upgrade' 入口）本身不得做"卸载+重装"；各 target 分支均 return。
  const cmdUpdateBody = setup.slice(
    setup.indexOf('async function cmdUpdate()'),
    setup.indexOf('async function cmdReinstall()'),
  );
  assert.doesNotMatch(cmdUpdateBody, /await cmdUninstall\(\)/);
  assert.doesNotMatch(cmdUpdateBody, /await cmdInstall\(\)/);
  // cmdReinstall 是专职重装：卸载+重装逻辑必须保留。
  const cmdReinstallBody = setup.slice(
    setup.indexOf('async function cmdReinstall()'),
    setup.indexOf('async function cmdInstallHcloud()'),
  );
  assert.match(cmdReinstallBody, /await cmdUninstall\(\)/);
  assert.match(cmdReinstallBody, /await cmdInstall\(\)/);
});

test('doctor success message does not demand a restart', () => {
  const setupCli = readFileSync(join(root, 'plugins', 'huaweicloud-core', 'src', 'setup-cli.mjs'), 'utf8');
  assert.match(setupCli, /You can now describe your Huawei Cloud task/);
  assert.doesNotMatch(setupCli, /Restart your session, then describe/);
});

test('agent rules file is included in npm package and injected on install (#758 D4-23)', () => {
  // The rules file exists in the repo.
  const rulesPath = join(root, 'rules', 'huawei-agent-rules.mdc');
  assert.ok(existsSync(rulesPath), 'Missing rules/huawei-agent-rules.mdc');

  // The package.json files array includes "rules" so npm pack ships it.
  const pkg = readJson(join(root, 'package.json'));
  assert.ok(Array.isArray(pkg.files) && pkg.files.includes('rules'), 'package.json "files" array must include "rules"');

  // setup-cli.mjs has the injectAgentRules helper.
  const setup = readFileSync(join(pluginRoot, 'src', 'setup-cli.mjs'), 'utf8');
  assert.match(setup, /function injectAgentRules\(pluginDest\)/);

  // Every install and update function calls injectAgentRules. There are
  // 10 supported agents × 2 (install + update) = 20 expected call sites.
  const calls = setup.match(/injectAgentRules\(pluginDest\)/g) || [];
  assert.ok(calls.length >= 20, `Expected ≥20 injectAgentRules calls, found ${calls.length}`);
});

test('huawei-iac SKILL.md keeps the pre-emptive balance gate (#922)', () => {
  const skill = readFileSync(join(pluginRoot, 'skills', 'huawei-iac', 'SKILL.md'), 'utf8');
  // Stage 5 must intercept BEFORE the order is placed, and must tell the
  // agent how to resume with the same configuration after a recharge.
  assert.match(skill, /前置拦截/);
  assert.match(skill, /续跑原配置/);
  assert.match(skill, /Ecs\.7000/);
  // The recharge entry point must be preserved.
  assert.match(skill, /balanceRecharge/);
});

test('huawei-ecs routes Windows SSH to references/windows-ssh.md (#922)', () => {
  const refPath = join(pluginRoot, 'skills', 'huawei-ecs', 'references', 'windows-ssh.md');
  assert.ok(existsSync(refPath), 'Missing huawei-ecs/references/windows-ssh.md');

  const skill = readFileSync(join(pluginRoot, 'skills', 'huawei-ecs', 'SKILL.md'), 'utf8');
  assert.match(skill, /references\/windows-ssh\.md/);

  const ref = readFileSync(refPath, 'utf8');
  assert.match(ref, /paramiko/); // Windows-safe password auth (no sshpass)
  assert.match(ref, /Connection refused/); // sshd-not-ready retry guidance
  assert.match(ref, /ssh_authorized_keys/); // cloud-init key injection path
});

test('huawei-sandbox routes tunnel persistence to references/tunnel-persistence.md (2026-10 test)', () => {
  const refPath = join(pluginRoot, 'skills', 'huawei-sandbox', 'references', 'tunnel-persistence.md');
  assert.ok(existsSync(refPath), 'Missing huawei-sandbox/references/tunnel-persistence.md');

  const skill = readFileSync(join(pluginRoot, 'skills', 'huawei-sandbox', 'SKILL.md'), 'utf8');
  assert.match(skill, /references\/tunnel-persistence\.md/);
  // Renewal + watchdog tools must be documented in the skill.
  assert.match(skill, /huaweicloud_sandbox_renew_tunnel/);
  assert.match(skill, /huaweicloud_sandbox_keepalive_watchdog/);
  // AUTO-enrollment: expose_tunnel must document that every exposed tunnel is
  // keepalive-protected by default (user requirement 2026-10).
  assert.match(skill, /AUTO-ENROLL/i);

  const ref = readFileSync(refPath, 'utf8');
  // Rolling-window expiry (measured): renewal sets expiration = now + hours.
  assert.match(ref, /rolling window/i);
  // 720h = 30-day maximum; re-attach keeps the URL (bound to tunnel ID).
  assert.match(ref, /720/);
  assert.match(ref, /devbridge host <tunnel-id>/);
  // Hardcoded URLs, never derived from the OSC-wrapped port list output.
  assert.match(ref, /port list/);
  // The MCP tool names must match the implementation in tools.mjs.
  const tools = readFileSync(join(pluginRoot, 'src', 'tools.mjs'), 'utf8');
  assert.match(tools, /huaweicloud_sandbox_renew_tunnel/);
  assert.match(tools, /huaweicloud_sandbox_keepalive_watchdog/);
  // expose_tunnel auto-enrolls by default (keepalive:false opts out).
  assert.match(tools, /AUTO-ENROLLS the tunnel into the keepalive watchdog/i);
});

test('huawei-sandbox routes the PostgREST full-stack to references/fullstack-postgrest.md (2026-10 test)', () => {
  const refPath = join(pluginRoot, 'skills', 'huawei-sandbox', 'references', 'fullstack-postgrest.md');
  assert.ok(existsSync(refPath), 'Missing huawei-sandbox/references/fullstack-postgrest.md');

  const skill = readFileSync(join(pluginRoot, 'skills', 'huawei-sandbox', 'SKILL.md'), 'utf8');
  assert.match(skill, /references\/fullstack-postgrest\.md/);

  const ref = readFileSync(refPath, 'utf8');
  // Measured HCE traps that must be preserved:
  assert.match(ref, /requires PG ≥ 14|needs\s+at\s+least\s+14\.0/); // PostgREST 16.x rejects PG 13
  assert.match(ref, /rhel-8-aarch64/); // hyphenated PGDG path (rhel8-aarch64 404s)
  assert.match(ref, /libicu-60/); // real compat package — ICU symlinks crash on versioned symbols
  assert.match(ref, /libldap-2\.4\.so\.2/); // el8 soname shims
  assert.match(ref, /linux-static-aarch64/); // dynamic Ubuntu builds fail on HCE glibc
  assert.match(ref, /chmod o\+x/); // nginx 403 traverse-permission fix
  assert.match(ref, /db-anon-role/); // anon role gates writes
});

test('huawei-sandbox carries the Stack-Selection Gate (workbench ⇒ PostgREST default) (#1021)', () => {
  const skill = readFileSync(join(pluginRoot, 'skills', 'huawei-sandbox', 'SKILL.md'), 'utf8');

  // The gate must exist as a top-level section between the Target-Selection
  // Gate and the Overview — not buried as a conditional branch inside the
  // Web Application Deployment section.
  const gateStart = skill.indexOf('## Stack-Selection Gate');
  assert.ok(gateStart !== -1, 'Stack-Selection Gate section missing');
  const targetGate = skill.indexOf('## Target-Selection Gate');
  const overview = skill.indexOf('## Overview');
  assert.ok(targetGate !== -1 && targetGate < gateStart, 'Stack-Selection Gate must follow the Target-Selection Gate');
  assert.ok(overview !== -1 && gateStart < overview, 'Stack-Selection Gate must precede the Overview');

  const nextHeading = skill.indexOf('\n## ', gateStart + 1);
  const gate = nextHeading === -1 ? skill.slice(gateStart) : skill.slice(gateStart, nextHeading);
  assert.match(
    gate,
    /MUST treat it as a\s+(\*\*)?full-stack workbench deployment/,
    'gate must force the full-stack classification',
  );
  assert.match(gate, /defaults to \*\*PostgreSQL \+ PostgREST\*\*/, 'gate must state the PostgREST default');
  assert.match(gate, /`question` tool/, 'gate must mandate the question tool for ambiguous backends');
  assert.match(gate, /NEVER infer or default the stack to SPA/, 'gate must carry the never-default-to-SPA hard rule');
  assert.match(gate, /Pre-code checkpoint/, 'gate must carry the pre-code checkpoint');
  assert.match(
    gate,
    /fullstack-postgrest\.md|Full-Stack: REST API over PostgreSQL/,
    'gate must route to the full-stack procedure',
  );

  // Trigger words in the frontmatter description so the model hits the skill
  // on workbench-shaped requests without postgres/数据库 keywords.
  assert.match(skill, /工作台, workbench, full-stack, 全栈, CRUD 应用, database-backed REST API, PostgREST, postgres/);

  // The workflow carries the stack gate as an explicit step before any code upload.
  assert.match(skill, /Step 0\.5 — Stack-Selection Gate/, 'workflow must sequence the stack gate before code upload');
});

test('fullstack-postgrest.md carries the 2026-10 retest field notes (#1016)', () => {
  const ref = readFileSync(
    join(pluginRoot, 'skills', 'huawei-sandbox', 'references', 'fullstack-postgrest.md'),
    'utf8',
  );
  // Trap 1: Aliyun mirrors replace the ~8KB/s official RPM sources.
  assert.match(ref, /mirrors\.aliyun\.com\/postgresql/);
  assert.match(ref, /mirrors\.aliyun\.com\/almalinux/);
  // Trap 2: cross-mirror resume corrupts RPMs — rm + full re-download.
  assert.match(ref, /Payload SHA256 digest: BAD/);
  // Trap 3: asset name has no patch version — verify via the GitHub API.
  assert.match(ref, /postgrest-v16\.5-linux-static-aarch64/);
  assert.match(ref, /api\.github\.com\/repos\/PostgREST\/postgrest\/releases/);
  assert.match(ref, /ghfast\.top/);
  // Supply-chain guard: the third-party proxy download MUST be digest-verified
  // (GitHub releases API digest + sha256sum -c) before extraction (#1016 review).
  assert.match(ref, /releases\/tags\/v16\.5/);
  assert.match(ref, /sha256sum -c/);
  assert.match(ref, /--max-time 240 -C - -o \/tmp\/pgrst\.tar\.xz/);
  // Supply-chain guard fix (review r2): digest extraction must NOT use
  // `cut -d: -f3` — it leaves a trailing double-quote on the hash, making
  // sha256sum -c fail every time even when the download is correct.
  assert.ok(
    !ref.includes('cut -d: -f3'),
    'digest extraction must not use cut -d: -f3 (trailing quote breaks sha256sum -c)',
  );
  assert.match(ref, /sed.*sha256/); // sed-based extraction strips the trailing quote
  // POST semantics: 401 is the anon default; 201 only after a targeted GRANT INSERT.
  assert.match(ref, /POST 401 anon-default/);
  // Trap 4: upload_file 640 permission → silent schema failure → PGRST002.
  assert.match(ref, /chmod o\+r/);
  assert.match(ref, /PGRST002/);
  // Trap 5: exec-channel escaping — upload files, then psql -f / curl -d @file.
  assert.match(ref, /psql -f/);
  assert.match(ref, /-d @\/tmp\/payload\.json/);
});

test('huawei-sandbox distinguishes the workspace URL 401 trap from tunnel failure (#919)', () => {
  const skill = readFileSync(join(pluginRoot, 'skills', 'huawei-sandbox', 'SKILL.md'), 'utf8');
  // The authenticated workspace URL returns 401 when opened logged-out —
  // that must not be debugged as an exposure failure; the shareable link is
  // the DevBridge tunnel URL.
  assert.match(skill, /workspace\.developer\.huaweicloud\.com/);
  assert.match(skill, /401/);
  assert.match(skill, /devbridge-s2\.hwtunnel\.com/);
});

test('find-skills marks npx skills add as broken and keeps the git clone bypass (#921)', () => {
  const skill = readFileSync(join(root, 'skills', 'huawei-cloud-find-skills', 'SKILL.md'), 'utf8');
  assert.match(skill, /实测失效/);
  assert.match(skill, /npx skills add/);
  assert.match(skill, /git clone/);
});

test('1024-batch2 (#935): skill docs carry the verified trap guidance', () => {
  const readRef = (skill, file) => readFileSync(join(pluginRoot, 'skills', skill, 'references', file), 'utf8');
  const readSkill = (skill) => readFileSync(join(pluginRoot, 'skills', skill, 'SKILL.md'), 'utf8');

  // B1: subnet DNS pre-fix — empty dnsList breaks cloud-init/yum silently;
  // both files must teach the UpdateSubnet fix with the Huawei internal DNS IPs.
  const createInstance = readRef('huawei-ecs', 'create-instance.md');
  assert.match(createInstance, /100\.125\.1\.250/);
  assert.match(createInstance, /100\.125\.129\.250/);
  assert.match(createInstance, /UpdateSubnet/);
  const iac = readSkill('huawei-iac');
  assert.match(iac, /UpdateSubnet/);

  // B2/B9: proxy egress IP trap — NoProxy detection + /32 precise rules.
  const windowsSsh = readRef('huawei-ecs', 'windows-ssh.md');
  assert.match(windowsSsh, /NoProxy/);
  assert.match(windowsSsh, /\/32/);

  // B3/B4: firewalld on EulerOS 3.0; delete polling uses ListServersDetails —
  // NovaShowJob must appear only as a non-existent correction, never as a
  // recommended polling operation.
  const troubleshooting = readRef('huawei-ecs', 'troubleshooting.md');
  assert.match(troubleshooting, /firewalld/);
  assert.match(troubleshooting, /ListServersDetails/);
  for (const line of troubleshooting.split('\n')) {
    if (line.includes('NovaShowJob')) {
      assert.match(line, /不存在/, `NovaShowJob must only be documented as non-existent, found: ${line.trim()}`);
    }
  }

  // B5/B6: sandbox has no systemd; devbridge auth is API Key only (AK/SK removed);
  // the --huaweicloud flag and AK/SK login are gone from every 0.2.x path.
  const sandbox = readSkill('huawei-sandbox');
  assert.match(sandbox, /systemctl/);
  assert.match(sandbox, /无 systemd|nginx -s reload/);
  assert.doesNotMatch(sandbox, /devbridge auth login --access-key/, 'AK/SK login must be removed');
  // The removed 0.1.x login flow must not be taught as the 0.2.x path.
  assert.doesNotMatch(sandbox, /auth login --huaweicloud/);

  // B7: stage-5 cost gate carries the cash-balance + arrears semantics.
  assert.match(iac, /现金余额/);
  assert.match(iac, /欠费/);
  const stage5 = iac.split('\n').find((line) => line.includes('Cost + balance gate'));
  assert.ok(stage5, 'stage-5 cost gate row missing');
  assert.ok(
    stage5.includes('现金余额') && stage5.includes('欠费'),
    'stage-5 gate must carry the cash-balance + arrears risk-control semantics',
  );

  // B8: content updates on an already-running instance (scp/rsync + reload).
  assert.match(createInstance, /scp|rsync/);
  assert.match(createInstance, /nginx -s reload/);

  // B10: SELF_VERIFY self-agency pre-creation in the IAM skill.
  const iam = readSkill('huawei-iam');
  assert.match(iam, /SELF_VERIFY/);

  // B11: hc-activity api_link validation rules.
  const hcActivity = readRef('huawei-ecs', 'hc-activity.md');
  assert.match(hcActivity, /hc-activity/);
  assert.match(hcActivity, /OPENSERVICE_PARAM_ERROR/);
  assert.match(hcActivity, /index\.html/);
  assert.match(hcActivity, /作品链接无效/);
  assert.match(hcActivity, /1-2 分钟/);
});

test('gateway tunnel-error bodies are treated as unreachable, not content issues', () => {
  // Verified against the live s2 gateway (Oct 2026): the gateway answers
  //   404 "tunnel not found"    — no live host session (tunnel record may still list)
  //   404 "port not configured" — URL port not registered on the tunnel
  //   502 "bad gateway"         — host alive, local service down
  // A bare non-000 status check misreads these as PASS and dead URLs get handed
  // over as successful deployments. The probe must match the exact body.
  const sandbox = readFileSync(join(pluginRoot, 'skills', 'huawei-sandbox', 'SKILL.md'), 'utf8');
  const sessionManager = readFileSync(join(pluginRoot, 'src', 'sandbox', 'session-manager.mjs'), 'utf8');

  // Code: status-gated exact-body probes in both deploy check and expose parse.
  assert.match(sessionManager, /const DEVBRIDGE_TUNNEL_NOT_FOUND_MARKER = 'tunnel not found'/);
  assert.match(sessionManager, /const DEVBRIDGE_PORT_NOT_CONFIGURED_MARKER = 'port not configured'/);
  assert.match(sessionManager, /const DEVBRIDGE_BAD_GATEWAY_MARKER = 'bad gateway'/);
  assert.match(sessionManager, /grep -qx "\$\{DEVBRIDGE_TUNNEL_NOT_FOUND_MARKER\}"/);
  assert.match(sessionManager, /gatewayTunnelError/);
  // Expose must extract the URL anchored to the requested port (multi-port hosts
  // print one "Tunnel URL:" line per port; a port-blind tail -1 picks the wrong one).
  // Plain substring check: the target text is itself a regex, so regex-matching it
  // needs every metacharacter escaped — includes() avoids that trap.
  assert.ok(
    sessionManager.includes('grep -oE "https://[A-Za-z0-9_-]+-${port}'),
    'expose script must extract the tunnel URL anchored to the requested port',
  );
  assert.doesNotMatch(sessionManager, /sed -n 's\/\.\*Tunnel URL: \*\/\/p' \$\{hostLog\} \| tail -1/);

  // Skill: the deploy_check contract and the pitfall table document the markers.
  assert.match(sandbox, /tunnel not found/);
  assert.match(sandbox, /port not configured/);
  assert.match(sandbox, /bad gateway/);
  assert.match(sandbox, /404 "tunnel not found" ≠ content issue/);
});

test('#558: agent-facing docs describe the host confirmation gate, not approvedByUser', () => {
  // #558 R1: the release rule changed from "approvedByUser=true" to "host/answerer
  // one-time confirmation bound to the approvalToken". Agent-facing guidance that
  // still teaches the old rule makes agents claim a write was approved when it is
  // rejected, so guard both directions.
  const safetySkill = readFileSync(join(pluginRoot, 'skills', 'huaweicloud-safety', 'SKILL.md'), 'utf8');
  const coreSkill = readFileSync(join(pluginRoot, 'skills', 'huaweicloud-core', 'SKILL.md'), 'utf8');
  const cliSkill = readFileSync(join(pluginRoot, 'skills', 'huaweicloud-cli-and-auth', 'SKILL.md'), 'utf8');
  const agentsMd = readFileSync(join(root, 'AGENTS.md'), 'utf8');

  for (const [label, text] of [
    ['huaweicloud-safety', safetySkill],
    ['huaweicloud-core', coreSkill],
    ['huaweicloud-cli-and-auth', cliSkill],
    ['AGENTS.md', agentsMd],
  ]) {
    assert.match(text, /CONFIRM_CHANNEL_UNAVAILABLE/, `${label} must document the fail-closed code`);
  }
  assert.match(safetySkill, /approvedByUser/, 'safety skill must state approvedByUser is not the release signal');
  assert.match(safetySkill, /npx huaweicloud-devkit confirm/, 'safety skill must give the recovery command');

  // #558 R2: hosts need a call contract plus a migration path; without the doc an
  // upgraded install only reports CONFIRM_CHANNEL_UNAVAILABLE with no recovery.
  const integration = join(root, 'docs', 'host-confirmation-integration.md');
  assert.ok(existsSync(integration), 'missing docs/host-confirmation-integration.md');
  const doc = readFileSync(integration, 'utf8');
  assert.match(doc, /huaweicloud\/confirm/, 'doc must define the MCP method');
  assert.match(doc, /CONFIRM_REJECTED/, 'doc must cover the rejected code');
  assert.match(doc, /Trust boundary/, 'doc must state the trust boundary (#558 L1)');
  assert.match(doc, /Migration/, 'doc must include the migration path');
  assert.match(doc, /confirm-grants\.json/, 'doc must state where grants are persisted (#558 M1)');
  assert.match(doc, /empty marker/, 'doc must not overstate stdio session isolation (#558 M2)');
});

test('#558 R3: policy closes the model self-approval channels on every layer', () => {
  // The zero-code confirm CLI is model-reachable through a shell tool call;
  // without a hook-side deny the S1 fail-closed gate can be self-signed.
  // Guard the policy vocabulary and BOTH enforcement layers that read it.
  const policy = readJson(join(pluginRoot, 'safety', 'policy.json'));
  assert.ok(
    Array.isArray(policy.blockedConfirmChannelCommands),
    'policy.json must carry blockedConfirmChannelCommands',
  );
  assert.ok(
    policy.blockedConfirmChannelCommands.some((p) => p.includes('huaweicloud-devkit') && p.includes('confirm')),
    'the policy must deny devkit confirm CLI invocations',
  );
  assert.ok(
    policy.blockedConfirmChannelCommands.some((p) => p.includes('confirm-grants')),
    'the policy must deny direct touches of the grant store',
  );

  const mjs = readFileSync(join(pluginRoot, 'src', 'safety-policy.mjs'), 'utf8');
  assert.match(mjs, /blockedConfirmChannelCommands/, 'Node classifier must enforce the R3 policy');
  const py = readFileSync(join(pluginRoot, 'hooks', 'huaweicloud-safety.py'), 'utf8');
  assert.match(py, /blockedConfirmChannelCommands/, 'Python hook must enforce the R3 policy');

  // Docs must state the widened trust boundary and the narrowed mode A scope.
  const doc = readFileSync(join(root, 'docs', 'host-confirmation-integration.md'), 'utf8');
  assert.match(doc, /same-machine hosts only/, 'mode A must not claim to work for any host (#558 review)');
  assert.match(doc, /Mode A is for stdio/, 'mode A scope limits must name stdio vs remote HTTP');
  assert.match(doc, /blockedConfirmChannelCommands/, 'the trust boundary must cover the R3 hook deny');

  // #558 review (R3 strength): the doc must not claim the model "cannot
  // self-approve". It must say the deny is literal-shape only (obfuscated
  // writes still bypass), that it only applies where the PreToolUse hook is
  // wired, and the per-host table must carry an R3-effect column.
  assert.match(doc, /obfuscated/, 'doc must admit obfuscated forms bypass the R3 deny');
  assert.match(doc, /still pass both layers/, 'doc must state obfuscated writes pass Node and Python hooks');
  assert.match(doc, /only runs where a PreToolUse hook is actually wired/, 'doc must scope R3 to hook-wired hosts');
  assert.match(doc, /cannot carry a `hooks` field/, 'doc must name the hosts whose manifests cannot carry hooks');
  assert.match(doc, /R3 hook deny/, 'per-host table must carry the R3-effect column');
  assert.doesNotMatch(
    doc,
    /model therefore cannot self-approve/,
    'doc must not overstate the R3 guarantee (#558 review Required)',
  );
  assert.match(
    doc,
    /not\*\* "the model cannot self-approve"/,
    'doc must narrow the conclusion away from full self-approval prevention',
  );

  // The safety skill keeps teaching the recovery for the USER terminal and
  // warns the agent not to run the confirm CLI itself.
  const safetySkill = readFileSync(join(pluginRoot, 'skills', 'huaweicloud-safety', 'SKILL.md'), 'utf8');
  assert.match(
    safetySkill,
    /PreToolUse hook denies model-issued/,
    'safety skill must state model-issued confirm calls are denied',
  );
});
