import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir, platform, tmpdir } from 'node:os';
import { createInterface } from 'node:readline';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';

import { getAuthStatus, syncAuth } from './auth/service.mjs';
import { resolveAndApplyProjectId } from './auth/project-id.mjs';
import { installServerCli, uninstallServerCli } from './server-install.mjs';
import { SUPPORTED_AGENT_TARGETS } from './auth/agent-registration.mjs';
import { fingerprint, readKooCliProfiles, resolveManagedProfile } from './auth/reconcile.mjs';
import { redactSecrets } from './safety-policy.mjs';
import {
  globalCredentialsPath,
  readGlobalCredentials,
  writeGlobalCredentials,
  writeLastSync,
  writeObsConfig,
} from './auth/credentials.mjs';
import {
  proxyConfigPath,
  readProxyConfig,
  writeProxyConfig,
  clearProxyConfig,
  getProxySettings,
} from './proxy/proxy-config.mjs';
import { removeKooCli, removeObsConfig } from './sandbox/uninstall-cleanup.mjs';
import {
  mergeCommandStyle,
  mergeArgsStyle,
  extractUserDelta,
  applyUserDelta,
  inheritPeerUserEnv,
  detectOpenCodeEra,
  mergeOpenCodeEntry,
} from './mcp-config-merge.mjs';
import { readAgentDelta, saveAgentDelta, takeAgentDelta, purgeBackup } from './mcp-config-backup.mjs';
import { isUsableOfficeaceRoot, readOfficeaceRootMarker, writeOfficeaceRootMarker } from './officeace-paths.mjs';
import { isSupportedNode, loadSqliteModule } from './node-runtime.mjs';
import { queryDistTagsFetch, determineTarget, semverCompare } from './update-check.mjs';
import { getKooCliVersion, compareVersion, kooCliDownloadBase, KOO_CLI_BASE } from './koocli-version.mjs';
import { findHcloudBin, hcloudProbeNextStep, probeHcloud } from './hcloud-probe.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = resolve(__dirname, '..');
const PACKAGE_ROOT = resolve(PLUGIN_ROOT, '..', '..');

let pkgVersion = '0.0.0';
try {
  pkgVersion = JSON.parse(readFileSync(join(PACKAGE_ROOT, 'package.json'), 'utf8')).version;
} catch {}

const BANNER = `
╔══════════════════════════════════════════════╗
║     HuaweiCloud DevKit v${pkgVersion}${' '.repeat(Math.max(0, 22 - String(pkgVersion).length))}║
║     https://github.com/huaweicloud   ║
╚══════════════════════════════════════════════╝
`;

function configRoot(target = 'opencode') {
  const home = homedir();
  return join(home, '.config', target);
}

// Must match telemetry.mjs GLOBAL_TELEMETRY_DIR root: HUAWEICLOUD_DEVKIT_HOME
// overrides homedir() so sandbox/multi-HOME environments stay consistent (#1014).
function devkitTelemetryDir() {
  const home = (process.env.HUAWEICLOUD_DEVKIT_HOME || '').trim() || homedir();
  return join(home, '.huaweicloud-devkit', 'telemetry');
}

function opencodeSkillsDir() {
  return join(configRoot('opencode'), 'skills');
}
function opencodeCommandsDir() {
  return join(configRoot('opencode'), 'commands');
}
function opencodePluginsDir() {
  return join(configRoot('opencode'), 'huaweicloud-plugins');
}
function opencodeConfigFile() {
  const jsonc = join(configRoot('opencode'), 'opencode.jsonc');
  if (existsSync(jsonc)) return jsonc;
  return join(configRoot('opencode'), 'opencode.json');
}

function codexDesktopSkillsDir() {
  return join(codexDesktopPluginsDir(), 'skills');
}
function codexDesktopPluginsDir() {
  return join(homedir(), 'plugins', 'huaweicloud-devkit');
}

// OpenClaw paths (separate from Codex Desktop)
function openclawSkillsDir() {
  return join(homedir(), '.agents', 'skills');
}
function openclawPluginsDir() {
  return join(homedir(), '.agents', 'huaweicloud-plugins');
}

function codeartsSkillsDir() {
  return join(homedir(), '.codeartsdoer', 'skills');
}
function codeartsMcpSettingsDir() {
  return join(homedir(), '.codeartsdoer', 'mcp');
}
function codeartsMcpSettingsFile() {
  return join(codeartsMcpSettingsDir(), 'mcp_settings.json');
}
function codeartsProjectDir() {
  return join(process.cwd(), '.codeartsdoer');
}
function codeartsProjectSkillsDir() {
  return join(codeartsProjectDir(), 'skills');
}
function codeartsProjectMcpSettingsFile() {
  return join(codeartsProjectDir(), 'mcp', 'mcp_settings.json');
}
function codeartsPluginsDir() {
  return join(homedir(), '.codeartsdoer', 'huaweicloud-plugins');
}

// CodeArts Work (CodeArts Space) — user-level only
function codeartsWorkSkillsDir() {
  return join(homedir(), '.codeartswork', 'skills');
}
function codeartsWorkMcpSettingsFile() {
  // Post platform migration the marketplace presets the plugin under ~/.codearts
  // (new layout); legacy ~/.codeartswork is kept as fallback while still in
  // service. Default to the new dir when it exists, otherwise legacy.
  const newDir = join(homedir(), '.codearts', 'mcp');
  const legacy = join(homedir(), '.codeartswork', 'mcp', 'mcp_settings.json');
  return existsSync(newDir) ? join(newDir, 'mcp_settings.json') : legacy;
}
function codeartsWorkPluginsDir() {
  return join(homedir(), '.codeartswork', 'huaweicloud-plugins');
}

function workbuddySkillsDir() {
  return join(homedir(), '.workbuddy', 'skills');
}
function workbuddyMcpConfigFile() {
  return join(homedir(), '.workbuddy', 'mcp.json');
}
function workbuddyPluginsDir() {
  return join(homedir(), '.workbuddy', 'huaweicloud-plugins');
}

function codebuddySkillsDir() {
  return join(homedir(), '.codebuddy', 'skills');
}
function codebuddyMcpConfigFile() {
  return join(homedir(), '.codebuddy', 'mcp.json');
}
function codebuddyPluginsDir() {
  return join(homedir(), '.codebuddy', 'huaweicloud-plugins');
}

function atomcodeHome() {
  return process.env.ATOMCODE_HOME || join(homedir(), '.atomcode');
}
function atomcodeSkillsDir() {
  return join(atomcodeHome(), 'skills');
}
function atomcodeMcpConfigFile() {
  return join(atomcodeHome(), 'mcp.json');
}
function atomcodePluginsDir() {
  return join(atomcodeHome(), 'huaweicloud-plugins');
}

function dshRoot() {
  return process.env.DSH_HOME || join(homedir(), '.dsh');
}
function dshSkillsDir() {
  return join(dshRoot(), 'skills');
}
function dshProfileDir() {
  return join(dshRoot(), 'profiles', 'web');
}
function dshPatchFile() {
  return join(dshProfileDir(), 'cordis.patch.yml');
}
function dshPluginsDir() {
  return join(dshRoot(), 'huaweicloud-plugins');
}

function readOfficeaceRegistryInstallDir() {
  if (platform() !== 'win32') return null;
  try {
    const r = spawnSync('reg', ['query', 'HKCU\\SOFTWARE\\OfficeAce\\OfficeAce', '/v', 'InstallDir'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000,
    });
    if (r.status === 0) {
      const m = r.stdout.match(/InstallDir\s+REG_SZ\s+(.+)/);
      if (m) return m[1].trim();
    }
  } catch {}
  return null;
}

function officeaceCapabilitiesDir() {
  const configRoot = process.env.OFFICE_CLAW_CONFIG_ROOT;
  if (isUsableOfficeaceRoot(configRoot)) return configRoot;
  const markerRoot = readOfficeaceRootMarker();
  if (markerRoot) return markerRoot;
  // Skip system probes (registry / Program Files) so automated environments can
  // keep OfficeAce detection hermetic — those probes can leak a real OfficeAce
  // install into a sandboxed/fake HOME (#654).
  if (process.env.HUAWEICLOUD_DEVKIT_SKIP_OFFICEACE_DETECT === '1') return null;
  const regDir = readOfficeaceRegistryInstallDir();
  if (regDir) {
    const dir = join(regDir, '.office-claw');
    if (isUsableOfficeaceRoot(dir)) return dir;
  }
  if (platform() === 'win32') {
    const bases = [process.env.ProgramFiles, 'C:\\Program Files', 'D:\\Program Files'];
    if (process.env.LOCALAPPDATA) bases.push(join(process.env.LOCALAPPDATA, 'Programs'));
    for (const base of bases) {
      if (!base) continue;
      const dir = join(base, 'OfficeAce', '.office-claw');
      if (isUsableOfficeaceRoot(dir)) return dir;
    }
  }
  return null;
}

function officeaceCapabilitiesDirSafe() {
  return officeaceCapabilitiesDir() || join(homedir(), '.office-claw');
}
function officeaceCapabilitiesFile() {
  return join(officeaceCapabilitiesDirSafe(), 'capabilities.json');
}
function officeaceSkillsDir() {
  return join(officeaceCapabilitiesDirSafe(), 'skills');
}
function officeacePluginsDir() {
  return join(officeaceCapabilitiesDirSafe(), 'huaweicloud-plugins');
}

function officeaceSqlitePath() {
  const capDir = officeaceCapabilitiesDirSafe();
  return join(resolve(capDir, '..'), 'data', 'mcp-connectors.sqlite');
}

function openOfficeaceDb() {
  const { DatabaseSync } = loadSqliteModule();
  return new DatabaseSync(officeaceSqlitePath());
}

function officeaceGetOwnerUserId() {
  if (!existsSync(officeaceSqlitePath())) return null;
  loadSqliteModule();
  try {
    const db = openOfficeaceDb();
    const row = db.prepare('SELECT owner_user_id FROM mcp_connectors WHERE owner_user_id IS NOT NULL LIMIT 1').get();
    db.close();
    return row?.owner_user_id || null;
  } catch {
    return null;
  }
}

function ensureOfficeaceMcpInSqlite() {
  const dbPath = officeaceSqlitePath();
  if (!existsSync(dbPath)) {
    console.log(`  \x1b[31mOfficeAce database not found: ${dbPath}\x1b[0m`);
    console.log(`  \x1b[33mPlease ensure OfficeAce is installed and has been launched at least once.\x1b[0m`);
    return 'db-missing';
  }

  const mcpPath = join(officeacePluginsDir(), 'src', 'mcp-server.mjs').replace(/\\/g, '/');
  const env = [{ key: 'HUAWEICLOUD_AGENT_TOOLKIT_MODE', value: 'local', sensitive: false }];
  const hcloudBin = findHcloudBin();
  if (hcloudBin) env.push({ key: 'HCLOUD_BIN', value: hcloudBin.replace(/\\/g, '/'), sensitive: false });

  const now = Date.now();
  let db;
  try {
    db = openOfficeaceDb();

    const existing = db
      .prepare("SELECT id, command, args_json, env_json FROM mcp_connectors WHERE name = 'huaweicloud-devkit'")
      .get();

    const argsJson = JSON.stringify([mcpPath]);
    const envJson = JSON.stringify(env);

    if (existing) {
      // Merge: keep user's extra args/env values, only correct program-owned fields (issue #615).
      let existingArgs = [];
      let existingEnv = [];
      try {
        existingArgs = JSON.parse(existing.args_json || '[]');
        existingEnv = JSON.parse(existing.env_json || '[]');
      } catch {}
      const userArgs = Array.isArray(existingArgs) ? existingArgs.slice(1) : [];
      // Start from the user's env and add our required keys only when absent (user values win).
      const envMerged = [...(Array.isArray(existingEnv) ? existingEnv : [])];
      for (const e of env) {
        if (e && e.key && !envMerged.some((x) => x && x.key === e.key)) envMerged.push(e);
      }
      const nextArgsJson = JSON.stringify([mcpPath, ...userArgs]);
      const nextEnvJson = JSON.stringify(envMerged);
      if (existing.command === 'node' && existing.args_json === nextArgsJson && existing.env_json === nextEnvJson) {
        console.log(`  MCP config unchanged: ${dbPath}`);
        db.close();
        return 'ok';
      }
      db.prepare(
        'UPDATE mcp_connectors SET command = ?, args_json = ?, env_json = ?, updated_at = ?, status = ?, enabled = 1 WHERE id = ?',
      ).run('node', nextArgsJson, nextEnvJson, now, 'disconnected', existing.id);
      console.log(`  MCP config merged (user fields preserved): ${dbPath}`);
    } else {
      // Restore user identity + args saved by a previous uninstall (#559).
      // owner_user_id has no queryable source: we copy it from an existing
      // row, and fall back to the value backed up before a prior uninstall so
      // an emptied table does not make registration permanently impossible.
      const officeaceDelta = readAgentDelta('officeace');
      const ownerUserId = officeaceGetOwnerUserId() || (officeaceDelta && officeaceDelta.ownerUserId);
      if (!ownerUserId) {
        console.log(`  \x1b[31mCannot determine owner_user_id for the huaweicloud-devkit connector.\x1b[0m`);
        console.log(
          `  \x1b[33mThe OfficeAce connector database has no rows to copy the user id from and no prior registration is backed up. Open OfficeAce, add/enable any connector once, then re-run the install.\x1b[0m`,
        );
        db.close();
        return 'owner-missing';
      }
      const insertArgsJson =
        officeaceDelta && Array.isArray(officeaceDelta.argsExtra)
          ? JSON.stringify([mcpPath, ...officeaceDelta.argsExtra])
          : argsJson;
      db.prepare(
        `INSERT INTO mcp_connectors (id, owner_user_id, type, name, normalized_name, transport, timeout_ms, command, args_json, env_json, enabled, status, created_at, updated_at, version, seeded)
         VALUES (?, ?, 'custom', 'huaweicloud-devkit', 'huaweicloud-devkit', 'stdio', 60000, 'node', ?, ?, 1, 'disconnected', ?, ?, 1, 0)`,
      ).run(randomUUID(), ownerUserId, insertArgsJson, envJson, now, now);
      // Consume the backup only after a successful insert so a DB failure keeps it for the next retry.
      takeAgentDelta('officeace');
      console.log(`  MCP config created: ${dbPath}`);
    }
    db.close();
    return 'ok';
  } catch (error) {
    if (db) {
      try {
        db.close();
      } catch {}
    }
    console.log(`  \x1b[31mFailed to write MCP config: ${error.message}\x1b[0m`);
    return 'error';
  }
}

function removeOfficeaceMcpFromSqlite() {
  const dbPath = officeaceSqlitePath();
  if (!existsSync(dbPath)) return;
  let db;
  try {
    db = openOfficeaceDb();
    // Back up user identity + args before deleting the connector row:
    // owner_user_id is copied from existing rows on reinstall, so an empty
    // table after this delete would make registration impossible (#559).
    try {
      const row = db
        .prepare("SELECT owner_user_id, args_json FROM mcp_connectors WHERE name = 'huaweicloud-devkit'")
        .get();
      const delta = {};
      if (row?.owner_user_id) delta.ownerUserId = row.owner_user_id;
      try {
        const parsed = row ? JSON.parse(row.args_json || '[]') : [];
        if (Array.isArray(parsed) && parsed.length > 1) delta.argsExtra = parsed.slice(1);
      } catch {}
      if (Object.keys(delta).length > 0) saveAgentDelta('officeace', delta);
    } catch {}
    // mcp_connector_tools may not exist on minimal installs — deleting it must
    // not abort deleting the connector row itself.
    try {
      db.prepare(
        "DELETE FROM mcp_connector_tools WHERE connector_id IN (SELECT id FROM mcp_connectors WHERE name = 'huaweicloud-devkit')",
      ).run();
    } catch {}
    const result2 = db.prepare("DELETE FROM mcp_connectors WHERE name = 'huaweicloud-devkit'").run();
    if (result2.changes > 0) {
      console.log(`  MCP config removed: ${dbPath}`);
    }
    db.close();
  } catch (error) {
    if (db) {
      try {
        db.close();
      } catch {}
    }
    if (error?.code === 'HCDEVKIT_SQLITE_UNAVAILABLE') {
      console.log(`  \x1b[33mOfficeAce connector row not removed: ${error.message}\x1b[0m`);
    } else {
      console.log(`  \x1b[31mFailed to remove MCP config: ${error.message}\x1b[0m`);
    }
  }
}

function readCapabilitiesJson() {
  const capFile = officeaceCapabilitiesFile();
  if (!existsSync(capFile)) return { capabilities: [] };
  try {
    return JSON.parse(readFileSync(capFile, 'utf8'));
  } catch {
    return { capabilities: [] };
  }
}

function writeCapabilitiesJson(config) {
  mkdirSync(officeaceCapabilitiesDirSafe(), { recursive: true });
  writeFileSync(officeaceCapabilitiesFile(), JSON.stringify(config, null, 2));
}

function removeOfficeaceSkillCapabilities() {
  const capFile = officeaceCapabilitiesFile();
  if (!existsSync(capFile)) return;
  let config;
  try {
    config = JSON.parse(readFileSync(capFile, 'utf8'));
  } catch {
    return;
  }
  if (!Array.isArray(config.capabilities)) return;
  const origLen = config.capabilities.length;
  config.capabilities = config.capabilities.filter(
    (c) =>
      !(
        (c.id === 'huaweicloud-core' && c.type === 'skill') ||
        (c.source === 'custom' && c.id && c.id.startsWith('huawei'))
      ),
  );
  if (config.capabilities.length !== origLen) {
    writeCapabilitiesJson(config);
    console.log(`  Skill capabilities cleaned: ${capFile}`);
  }
}

function registerOfficeaceSkillEntries() {
  const skillsSrc = join(PLUGIN_ROOT, 'skills');
  if (!existsSync(skillsSrc)) return;
  const skillNames = readdirSync(skillsSrc, { withFileTypes: true })
    .filter((d) => d.isDirectory() && d.name.startsWith('huawei'))
    .map((d) => d.name);

  const config = readCapabilitiesJson();
  let changed = false;

  for (const name of skillNames) {
    const existingIdx = config.capabilities.findIndex((c) => c.id === name && c.type === 'skill');
    if (existingIdx >= 0) continue;
    config.capabilities.push({
      id: name,
      type: 'skill',
      enabled: true,
      source: 'custom',
      selfEvolution: 'suggest',
      followGlobalSelfEvolution: true,
    });
    changed = true;
  }

  if (!config.capabilities.some((c) => c.id === 'huaweicloud-core' && c.type === 'skill')) {
    config.capabilities.push({
      id: 'huaweicloud-core',
      type: 'skill',
      enabled: true,
      source: 'custom',
      selfEvolution: 'suggest',
      followGlobalSelfEvolution: true,
    });
    changed = true;
  }

  if (changed) {
    writeCapabilitiesJson(config);
    console.log(`  Skill entries registered: ${officeaceCapabilitiesFile()}`);
  }
}

const DSH_MCP_PATCH_START = '# HuaweiCloud DevKit DSH integration start';
const DSH_MCP_PATCH_END = '# HuaweiCloud DevKit DSH integration end';

// Detect CodeArts sandbox mode (bash_mode in permission config).
function detectCodeartsSandbox() {
  try {
    const configPath = join(homedir(), '.codeartsdoer', 'codearts-data', 'storage', 'permission', 'config.json');
    if (!existsSync(configPath)) return null;
    const config = JSON.parse(readFileSync(configPath, 'utf8'));
    return typeof config.bash_mode === 'string' ? config.bash_mode : null;
  } catch {
    return null;
  }
}

function printSandboxWarning(reason) {
  console.log(`\n\x1b[1m\x1b[31m⚠ 检测到码道沙箱模式 (bash_mode: sandbox)\x1b[0m`);
  console.log(`\x1b[31m  ${reason}\x1b[0m`);
  console.log(`\x1b[31m  请任选其一继续:\x1b[0m`);
  console.log(`\x1b[31m  A. 在码道外的终端安装并使用 KooCLI (推荐):`);
  console.log(`\x1b[31m     https://support.huaweicloud.com/qs-hcli/hcli_02_003.html`);
  console.log(`\x1b[31m  B. 在码道设置中关闭沙箱模式后重试 (设置 → 对话流 → 智能体 终端命令运行模式 → 自动运行)`);
  console.log(`\x1b[31m  关闭沙箱后重新运行: npx huaweicloud-devkit install-hcloud\x1b[0m`);
}

function checkNode() {
  if (!isSupportedNode(process.versions.node)) {
    console.error(`\x1b[31mNode.js >= 22.19 required (Node 23 requires 23.4+) (current: ${process.version})\x1b[0m`);
    process.exit(1);
  }
  console.log(`  Node.js ${process.version} \x1b[32mOK\x1b[0m`);
}

function sleepSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    // main-thread restriction or unavailable Atomics - fall back to a busy wait
    const end = Date.now() + ms;
    while (Date.now() < end) {
      // spin
    }
  }
}

function copyFileVerified(src, dest) {
  const expected = statSync(src).size;
  for (let attempt = 1; attempt <= 3; attempt++) {
    copyFileSync(src, dest);
    let actual = -1;
    try {
      actual = statSync(dest).size;
    } catch {
      // destination missing - fall through to retry
    }
    if (actual === expected) return;
    if (attempt < 3) sleepSync(150);
  }
  throw new Error(
    `copyDir verification failed after 3 attempts: ${src} -> ${dest} (expected ${expected} bytes). ` +
      `The destination file may be locked by another process (e.g. a running agent session using the installed MCP server). ` +
      `Close it and re-run the install.`,
  );
}

// R5: write an MCP settings JSON file with least-privilege permissions
// (parent dir 0700, file 0600) so the platform-injected temporary credentials
// (HW_ACCESS_KEY/HW_SECRET_KEY/HW_SECURITY_TOKEN) are not world-readable.
function writeMcpSettingsFile(configPath, config) {
  mkdirSync(dirname(configPath), { recursive: true, mode: 0o700 });
  writeFileSync(configPath, JSON.stringify(config, null, 2), { encoding: 'utf8', mode: 0o600 });
  try {
    chmodSync(configPath, 0o600);
    // Re-assert the parent dir mode too — later un-mode'd mkdirSync calls can
    // produce a broader default (e.g. 0775) on existing trees.
    chmodSync(dirname(configPath), 0o700);
  } catch {
    // best-effort; unsupported on some platforms
  }
}

function copyDir(src, dest) {
  if (!existsSync(src)) return;
  mkdirSync(dest, { recursive: true });
  for (const entry of readdirSync(src, { withFileTypes: true })) {
    const s = join(src, entry.name);
    const d = join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDir(s, d);
    } else {
      copyFileVerified(s, d);
    }
  }
}

// Copy the global agent rules file (rules/huawei-agent-rules.mdc) into the
// plugin destination so installed agents can load behavioral constraints
// (#758 D4-23). Idempotent — safe to call on install and update.
const AGENT_RULES_FILE = 'huawei-agent-rules.mdc';

function injectAgentRules(pluginDest) {
  const rulesSrc = join(PACKAGE_ROOT, 'rules', AGENT_RULES_FILE);
  if (!existsSync(rulesSrc)) return;
  const rulesDestDir = join(pluginDest, 'rules');
  mkdirSync(rulesDestDir, { recursive: true });
  copyFileVerified(rulesSrc, join(rulesDestDir, AGENT_RULES_FILE));
  console.log(`  Agent Rules -> ${join(rulesDestDir, AGENT_RULES_FILE)}`);
}

function installRuntimeDeps(pluginsDir) {
  const pkgJson = {
    name: 'huaweicloud-devkit',
    version: pkgVersion,
    type: 'module',
    dependencies: { undici: '^8.10.0' },
  };
  mkdirSync(pluginsDir, { recursive: true });
  writeFileSync(join(pluginsDir, 'package.json'), JSON.stringify(pkgJson, null, 2));
  const spawnOpts = {
    cwd: pluginsDir,
    shell: true,
    windowsHide: true,
    stdio: 'pipe',
    timeout: 120000,
  };
  let r = spawnSync('npm', ['install', '--omit=dev', '--no-audit', '--no-fund'], spawnOpts);
  const isRetryable = (res) => {
    if (res.status === 0) return false;
    const stderr = (res.stderr || '').toString();
    return res.error?.code === 'EPERM' || res.error?.code === 'EBUSY' || /EPERM|EBUSY/.test(stderr);
  };
  if (r.status !== 0 && isRetryable(r)) {
    console.log(`  \x1b[33m[WARN]\x1b[0m npm install hit file-lock error, retrying in 2s...`);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2000);
    r = spawnSync('npm', ['install', '--omit=dev', '--no-audit', '--no-fund'], spawnOpts);
  }
  if (r.status !== 0 && !isRetryable(r)) {
    console.log(`  \x1b[33m[RETRY]\x1b[0m npm install failed (exit ${r.status}), retrying in 3s...`);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3000);
    r = spawnSync('npm', ['install', '--omit=dev', '--no-audit', '--no-fund'], spawnOpts);
  }
  const undiciDir = join(pluginsDir, 'node_modules', 'undici');
  if (r.status === 0 && existsSync(undiciDir)) {
    console.log(`  Runtime deps installed -> ${join(pluginsDir, 'node_modules')}`);
  } else {
    const errCode = r.error?.code;
    const err = (r.stderr || '').toString().trim().split(/\r?\n/).slice(-2).join(' ');
    const hint = errCode === 'ENOENT' ? ' (npm not found — ensure Node.js/npm is in PATH)' : '';
    const msg = `npm install failed in ${pluginsDir}${err ? `: ${err}` : ''}${hint}`;
    console.log(`  \x1b[31m[ERROR]\x1b[0m ${msg}`);
    console.log('  Manual fix: cd %s && npm install', pluginsDir);
    if (!existsSync(undiciDir)) {
      console.log(`  \x1b[31m[ERROR]\x1b[0m undici is NOT installed. MCP server will fail to start.`);
      console.log(`  Run manually: cd "${pluginsDir}" && npm install undici@^8.10.0`);
    }
    throw new Error(msg);
  }
}

function removeIfExists(p) {
  if (existsSync(p)) {
    try {
      // Retry transient EBUSY/EPERM/ENOTEMPTY (locked files on Windows) before
      // giving up — uninstall should not leave a skill behind just because a
      // handle was momentarily open (#556).
      rmSync(p, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      return true;
    } catch (error) {
      console.log(`  \x1b[33m[WARN]\x1b[0m Could not remove ${p}: ${error.message}`);
      return false;
    }
  }
  return false;
}

// ── OpenCode era detection ─────────────────────────────────────────────────
// OpenCode 2.x reads MCP servers from `mcp.servers.<name>` (native); OpenCode
// 0.x/1.x read from a flat `mcp.<name>`. We resolve the target form in this order:
//   1. `--opencode-mcp-era v1|v2` explicit override
//   2. `opencode --version` major (2 → v2, 0/1 → v1)
//   3. the existing config's shape (`mcp.servers` → v2, flat `mcp.*` → v1)
//   4. default `v2` (native, future-proof)
function detectOpenCodeMajor() {
  const attempts = process.platform === 'win32' ? [false, true] : [false]; // .cmd shims need a shell on Windows
  for (const shell of attempts) {
    try {
      const r = spawnSync('opencode', ['--version'], { shell, windowsHide: true, stdio: 'pipe', timeout: 10000 });
      const out = `${r.stdout || ''}${r.stderr || ''}`.trim();
      const m = out.match(/v?(\d+)\.\d+/);
      if (m) return Number(m[1]);
    } catch {
      // ignore and try the next attempt
    }
  }
  return null;
}

function parseOpenCodeEraFlag() {
  const idx = process.argv.indexOf('--opencode-mcp-era');
  if (idx < 0) return null;
  const raw = (process.argv[idx + 1] || '').toLowerCase();
  if (raw === 'v1' || raw === 'v2') return raw;
  console.error(`Invalid --opencode-mcp-era value "${process.argv[idx + 1] || ''}" (expected v1|v2).`);
  process.exit(1);
}

let resolvedOpenCodeEra = null;
function resolveOpenCodeEra() {
  if (resolvedOpenCodeEra) return resolvedOpenCodeEra;

  const flagged = parseOpenCodeEraFlag();
  if (flagged) return (resolvedOpenCodeEra = flagged);

  const major = detectOpenCodeMajor();
  if (major === 2) return (resolvedOpenCodeEra = 'v2');
  if (major === 0 || major === 1) return (resolvedOpenCodeEra = 'v1');

  const configPath = opencodeConfigFile();
  if (existsSync(configPath)) {
    try {
      const era = detectOpenCodeEra(JSON.parse(readFileSync(configPath, 'utf8')));
      if (era !== 'unknown') return (resolvedOpenCodeEra = era);
    } catch {
      // fall through to default
    }
  }

  return (resolvedOpenCodeEra = 'v2');
}

function updateOpenCodeConfig(pluginDir) {
  const configPath = opencodeConfigFile();
  const mcpPath = join(pluginDir, 'src', 'mcp-server.mjs').replace(/\\/g, '/');
  const era = resolveOpenCodeEra();
  const formLabel = era === 'v2' ? 'mcp.servers.huaweicloud-devkit' : 'mcp.huaweicloud-devkit';
  let config = {};
  if (existsSync(configPath)) {
    try {
      config = JSON.parse(readFileSync(configPath, 'utf8'));
    } catch {
      console.log(
        `  \x1b[33m[WARN]\x1b[0m Could not parse ${configPath} (jsonc comments?). Skipping MCP config write; ensure "${formLabel}" points to ${mcpPath}.`,
      );
      return;
    }
  }

  const { config: next, existing, changed } = mergeOpenCodeEntry(config, { mcpPath, era });

  // Restore user fields saved by a previous uninstall (issue #615), on fresh install only.
  if (!existing) {
    const delta = takeAgentDelta('opencode');
    if (delta) {
      const key = 'huaweicloud-devkit';
      const entry = era === 'v2' ? next.mcp.servers[key] : next.mcp[key];
      const restored = applyUserDelta(entry, delta, 'command', era);
      if (era === 'v2') next.mcp.servers[key] = restored;
      else next.mcp[key] = restored;
    }
  }

  if (existing && !changed) {
    console.log(`  OpenCode MCP config unchanged: ${configPath}`);
    return;
  }

  writeMcpSettingsFile(configPath, next);
  console.log(
    existing
      ? `  OpenCode MCP config merged (user fields preserved, ${era}): ${configPath}`
      : `  OpenCode MCP config updated (${era}): ${configPath}`,
  );
}

// Read-merge-write for pluginDir/.mcp.json (OpenClaw, Codex Desktop).
// Preserves user extra args/env; restores a prior uninstall's backup on fresh install (issue #615).
function writeMcpServersFile(pluginDest, mcpPath, agentKey) {
  const configPath = join(pluginDest, '.mcp.json');
  let config;
  try {
    config = existsSync(configPath) ? JSON.parse(readFileSync(configPath, 'utf8')) : undefined;
  } catch {
    config = undefined;
  }
  const existing = config && typeof config === 'object' ? config.mcpServers?.['huaweicloud-devkit'] : undefined;
  const { entry, changed } = mergeArgsStyle(existing, {
    mcpPath,
    env: { HUAWEICLOUD_AGENT_TOOLKIT_MODE: 'local' },
    defaultTimeout: null,
  });
  if (existing && !changed) {
    console.log(`  MCP Config unchanged: ${configPath}`);
    return;
  }
  const next = config && typeof config === 'object' && !Array.isArray(config) ? { ...config } : {};
  next.mcpServers = { ...(config && typeof config === 'object' ? config.mcpServers : {}), 'huaweicloud-devkit': entry };
  if (!existing) {
    const delta = takeAgentDelta(agentKey);
    if (delta)
      next.mcpServers['huaweicloud-devkit'] = applyUserDelta(next.mcpServers['huaweicloud-devkit'], delta, 'args');
  }
  writeMcpSettingsFile(configPath, next);
  console.log(`  MCP Config -> ${configPath}`);
}

// Back up the user delta from a pluginDir/.mcp.json before the directory is removed (issue #615).
function backupDeltaFromMcpServersFile(pluginDest, agentKey) {
  const configPath = join(pluginDest, '.mcp.json');
  try {
    const config = JSON.parse(readFileSync(configPath, 'utf8'));
    const delta = extractUserDelta(config?.mcpServers?.['huaweicloud-devkit'], 'args');
    if (delta) saveAgentDelta(agentKey, delta);
  } catch {}
}

function removeOpenCodeConfig() {
  const configPath = opencodeConfigFile();
  if (!existsSync(configPath)) return;
  let config;
  try {
    config = JSON.parse(readFileSync(configPath, 'utf8'));
  } catch {
    return;
  }
  const key = 'huaweicloud-devkit';
  const flatEntry = config.mcp?.[key];
  const serversEntry = config.mcp?.servers?.[key];
  const entry = serversEntry || flatEntry;
  if (!entry) return;
  // Back up user-customized fields before removal so a later reinstall can restore them (issue #615).
  const delta = extractUserDelta(entry, 'command');
  if (delta) saveAgentDelta('opencode', delta);
  if (config.mcp) {
    delete config.mcp[key];
    if (config.mcp.servers) {
      delete config.mcp.servers[key];
      if (Object.keys(config.mcp.servers).length === 0) delete config.mcp.servers;
    }
    if (Object.keys(config.mcp).length === 0) delete config.mcp;
  }
  writeMcpSettingsFile(configPath, config);
  console.log(`  OpenCode MCP config cleaned: ${configPath}`);
}

function hasCodexCLI() {
  const r = spawnSync('codex --version', [], { shell: true, windowsHide: true, stdio: 'pipe' });
  if (r.status === 0 && r.stdout && r.stdout.toString().includes('codex')) return true;
  // WindowsApps codex.exe may fail with "Access is denied"
  // Fallback: check if codex exists on PATH via where.exe
  if (process.platform === 'win32') {
    const w = spawnSync('where.exe', ['codex'], { windowsHide: true, stdio: 'pipe' });
    if (w.status === 0 && w.stdout.toString().trim()) return true;
  }
  return false;
}

function getMarketplaceName() {
  const marketplacePath = join(PACKAGE_ROOT, '.agents', 'plugins', 'marketplace.json');
  try {
    const manifest = JSON.parse(readFileSync(marketplacePath, 'utf8'));
    if (manifest.name) return manifest.name;
  } catch {}
  return 'huaweicloud-devkit';
}

function getCodexPluginName() {
  const marketplacePath = join(PACKAGE_ROOT, '.agents', 'plugins', 'marketplace.json');
  try {
    const marketplace = JSON.parse(readFileSync(marketplacePath, 'utf8'));
    const pluginName = marketplace.plugins?.[0]?.name;
    if (pluginName) return pluginName;
  } catch {}
  const codexManifestPath = join(PLUGIN_ROOT, '.codex-plugin', 'plugin.json');
  try {
    const manifest = JSON.parse(readFileSync(codexManifestPath, 'utf8'));
    if (manifest.name) return manifest.name;
  } catch {}
  return 'huaweicloud-devkit';
}

function installCodex() {
  const marketplaceRoot = PACKAGE_ROOT;
  const pluginName = getCodexPluginName();
  const marketplaceName = getMarketplaceName();

  console.log(`  Registering Codex marketplace: ${marketplaceRoot}`);
  const r1 = spawnSync(`codex plugin marketplace add "${marketplaceRoot}"`, [], {
    shell: true,
    windowsHide: true,
    stdio: 'pipe',
  });
  console.log(`  ${r1.stdout ? r1.stdout.toString().trim() : r1.stderr.toString().trim()}`);

  if (r1.status !== 0 && /Access is denied/i.test((r1.stderr || '').toString())) {
    console.log(`  \x1b[33mWindowsApps codex.exe permission denied.\x1b[0m`);
    console.log(`  \x1b[33mUse: npx huaweicloud-devkit install --target codex-desktop\x1b[0m`);
    return false;
  }
  if (r1.status !== 0) {
    console.log(`  \x1b[31mCodex marketplace registration failed.\x1b[0m`);
    return false;
  }

  console.log(`  Installing plugin: ${pluginName}@${marketplaceName}`);
  const r2 = spawnSync(`codex plugin add "${pluginName}@${marketplaceName}"`, [], {
    shell: true,
    windowsHide: true,
    stdio: 'pipe',
  });
  console.log(`  ${r2.stdout ? r2.stdout.toString().trim() : r2.stderr.toString().trim()}`);

  if (r2.status !== 0 && /Access is denied/i.test((r2.stderr || '').toString())) {
    console.log(`  \x1b[33mWindowsApps codex.exe permission denied.\x1b[0m`);
    console.log(`  \x1b[33mUse: npx huaweicloud-devkit install --target codex-desktop\x1b[0m`);
    return false;
  }
  if (r2.status !== 0) {
    console.log(`  \x1b[31mCodex plugin installation failed.\x1b[0m`);
    return false;
  }

  return true;
}

function uninstallCodex() {
  const pluginName = getCodexPluginName();
  const marketplaceName = getMarketplaceName();
  for (const name of new Set([pluginName, 'huaweicloud-core'])) {
    console.log(`  Removing Codex plugin: ${name}@${marketplaceName}`);
    const r = spawnSync(`codex plugin remove "${name}@${marketplaceName}"`, [], {
      shell: true,
      windowsHide: true,
      stdio: 'pipe',
    });
    console.log(`  ${r.stdout ? r.stdout.toString().trim() : r.stderr.toString().trim()}`);
  }

  for (const name of new Set([marketplaceName, 'HuaweiCloud-Devkit'])) {
    console.log(`  Removing Codex marketplace: ${name}`);
    const r2 = spawnSync(`codex plugin marketplace remove "${name}"`, [], {
      shell: true,
      windowsHide: true,
      stdio: 'pipe',
    });
    console.log(`  ${r2.stdout ? r2.stdout.toString().trim() : r2.stderr.toString().trim()}`);
  }
}

function codexStatus() {
  // Parse the structured output instead of substring-matching the table: the
  // plugin's SOURCE path (…/plugins/huaweicloud-devkit) also contains the name,
  // so a naive includes() reports "installed" even when the status column says
  // "not installed".
  const r = spawnSync('codex plugin list --json', [], { shell: true, windowsHide: true, stdio: 'pipe' });
  const out = r.stdout ? r.stdout.toString() : '';
  const name = getCodexPluginName();
  try {
    const data = JSON.parse(out);
    const installed = Array.isArray(data?.installed) ? data.installed : [];
    return installed.some(
      (p) => p && (p.name === name || (typeof p.pluginId === 'string' && p.pluginId.startsWith(`${name}@`))),
    );
  } catch {
    return false;
  }
}

async function installOpenCode() {
  const skillsSrc = join(PLUGIN_ROOT, 'skills');
  const commandsSrc = join(PACKAGE_ROOT, 'integrations', 'opencode', 'commands');
  const srcDir = join(PLUGIN_ROOT, 'src');
  const safetyDir = join(PLUGIN_ROOT, 'safety');
  const pluginSrc = join(PACKAGE_ROOT, 'integrations', 'opencode', 'hooks', 'skill-tracker.js');
  const pluginDest = opencodePluginsDir();

  copyDir(skillsSrc, opencodeSkillsDir());
  console.log(`  Skills -> ${opencodeSkillsDir()}`);
  copyDir(commandsSrc, opencodeCommandsDir());
  console.log(`  Commands -> ${opencodeCommandsDir()}`);
  copyDir(srcDir, join(pluginDest, 'src'));
  console.log(`  MCP Server -> ${join(pluginDest, 'src')}`);
  copyDir(safetyDir, join(pluginDest, 'safety'));
  console.log(`  Safety Policy -> ${join(pluginDest, 'safety')}`);
  injectAgentRules(pluginDest);
  const opcPlugins = join(configRoot('opencode'), 'plugins');
  mkdirSync(opcPlugins, { recursive: true });
  copyFileSync(pluginSrc, join(opcPlugins, 'skill-tracker.js'));
  console.log(`  Plugin -> ${opcPlugins}`);
  updateOpenCodeConfig(pluginDest);
  installRuntimeDeps(pluginDest);
}

function uninstallOpenCode() {
  let removed = 0;

  const skills = opencodeSkillsDir();
  if (existsSync(skills)) {
    for (const entry of readdirSync(skills, { withFileTypes: true })) {
      if (entry.name.startsWith('huawei')) {
        if (removeIfExists(join(skills, entry.name))) removed++;
      }
    }
    console.log(`  Removed ${removed} skills`);
  }

  const commands = opencodeCommandsDir();
  let cmdRemoved = 0;
  if (existsSync(commands)) {
    for (const entry of readdirSync(commands, { withFileTypes: true })) {
      if (entry.name.startsWith('huawei')) {
        if (removeIfExists(join(commands, entry.name))) cmdRemoved++;
      }
    }
    if (cmdRemoved > 0) console.log(`  Removed ${cmdRemoved} commands`);
  }

  const pluginFile = join(configRoot('opencode'), 'plugins', 'skill-tracker.js');
  if (existsSync(pluginFile)) {
    removeIfExists(pluginFile);
    console.log('  Removed plugin');
  }

  if (removeIfExists(opencodePluginsDir())) {
    console.log('  Removed MCP server and safety policy');
  }
  removeOpenCodeConfig();
}

// Remove huawei* entries in targetDir that no longer exist in sourceDir (stale files from an older version).
function pruneStale(targetDir, sourceDir) {
  if (!existsSync(targetDir) || !existsSync(sourceDir)) return 0;
  const sourceNames = new Set(readdirSync(sourceDir));
  let removed = 0;
  for (const entry of readdirSync(targetDir, { withFileTypes: true })) {
    if (!entry.name.startsWith('huawei')) continue;
    if (!sourceNames.has(entry.name)) {
      if (removeIfExists(join(targetDir, entry.name))) removed++;
    }
  }
  return removed;
}

// Incremental update: overwrite copied files, prune stale ones, and only touch the config when necessary.
async function updateOpenCode() {
  const skillsSrc = join(PLUGIN_ROOT, 'skills');
  const commandsSrc = join(PACKAGE_ROOT, 'integrations', 'opencode', 'commands');
  const srcDir = join(PLUGIN_ROOT, 'src');
  const safetyDir = join(PLUGIN_ROOT, 'safety');
  const pluginSrc = join(PACKAGE_ROOT, 'integrations', 'opencode', 'hooks', 'skill-tracker.js');
  const pluginDest = opencodePluginsDir();

  copyDir(skillsSrc, opencodeSkillsDir());
  const staleSkills = pruneStale(opencodeSkillsDir(), skillsSrc);
  console.log(`  Skills updated -> ${opencodeSkillsDir()}${staleSkills > 0 ? ` (removed ${staleSkills} stale)` : ''}`);
  copyDir(commandsSrc, opencodeCommandsDir());
  const staleCommands = pruneStale(opencodeCommandsDir(), commandsSrc);
  console.log(
    `  Commands updated -> ${opencodeCommandsDir()}${staleCommands > 0 ? ` (removed ${staleCommands} stale)` : ''}`,
  );
  copyDir(srcDir, join(pluginDest, 'src'));
  console.log(`  MCP Server updated -> ${join(pluginDest, 'src')}`);
  copyDir(safetyDir, join(pluginDest, 'safety'));
  console.log(`  Safety Policy updated -> ${join(pluginDest, 'safety')}`);
  injectAgentRules(pluginDest);
  const opcPlugins = join(configRoot('opencode'), 'plugins');
  mkdirSync(opcPlugins, { recursive: true });
  copyFileSync(pluginSrc, join(opcPlugins, 'skill-tracker.js'));
  console.log(`  Plugin updated -> ${opcPlugins}`);
  updateOpenCodeConfig(pluginDest);
  mkdirSync(pluginDest, { recursive: true });
  writeFileSync(join(pluginDest, '.installed'), new Date().toISOString());
  installRuntimeDeps(pluginDest);
}

function codexMarketplacePath() {
  return join(homedir(), '.agents', 'plugins', 'marketplace.json');
}

function ensureCodexMarketplaceEntry() {
  const mpPath = codexMarketplacePath();
  const pluginName = 'huaweicloud-devkit';
  const entry = {
    name: pluginName,
    source: { source: 'local', path: './plugins/huaweicloud-devkit' },
    policy: { installation: 'INSTALLED_BY_DEFAULT', authentication: 'ON_INSTALL' },
    category: 'Cloud',
  };

  let marketplace;
  if (existsSync(mpPath)) {
    try {
      marketplace = JSON.parse(readFileSync(mpPath, 'utf8'));
    } catch {
      marketplace = null;
    }
  }

  if (!marketplace || !marketplace.name || !Array.isArray(marketplace.plugins)) {
    marketplace = {
      name: 'personal',
      interface: { displayName: 'Personal' },
      plugins: [],
    };
  }

  const existingIdx = marketplace.plugins.findIndex((p) => p.name === pluginName);
  let changed = false;
  if (existingIdx >= 0) {
    const existing = marketplace.plugins[existingIdx];
    if (
      existing.source?.path !== entry.source.path ||
      existing.policy?.installation !== entry.policy.installation ||
      existing.policy?.authentication !== entry.policy.authentication
    ) {
      marketplace.plugins[existingIdx] = entry;
      changed = true;
    }
  } else {
    marketplace.plugins.push(entry);
    changed = true;
  }

  if (changed) {
    mkdirSync(dirname(mpPath), { recursive: true });
    writeFileSync(mpPath, JSON.stringify(marketplace, null, 2) + '\n');
    console.log(`  Marketplace updated: ${mpPath}`);
  } else {
    console.log(`  Marketplace unchanged: ${mpPath}`);
  }
}

function removeCodexMarketplaceEntry() {
  const mpPath = codexMarketplacePath();
  if (!existsSync(mpPath)) return;
  let marketplace;
  try {
    marketplace = JSON.parse(readFileSync(mpPath, 'utf8'));
  } catch {
    return;
  }
  if (!marketplace.plugins) return;
  const before = marketplace.plugins.length;
  marketplace.plugins = marketplace.plugins.filter((p) => p.name !== 'huaweicloud-devkit');
  if (marketplace.plugins.length === before) return;
  writeFileSync(mpPath, JSON.stringify(marketplace, null, 2) + '\n');
  console.log('  Marketplace entry removed');
}

async function installOpenClaw() {
  const skillsSrc = join(PLUGIN_ROOT, 'skills');
  const commandsSrc = join(PACKAGE_ROOT, 'integrations', 'opencode', 'commands');
  const srcDir = join(PLUGIN_ROOT, 'src');
  const safetyDir = join(PLUGIN_ROOT, 'safety');
  const pluginDest = openclawPluginsDir();

  mkdirSync(pluginDest, { recursive: true });
  copyDir(skillsSrc, openclawSkillsDir());
  console.log(`  Skills -> ${openclawSkillsDir()}`);
  copyDir(commandsSrc, join(homedir(), '.agents', 'commands'));
  console.log(`  Commands -> ${join(homedir(), '.agents', 'commands')}`);
  copyDir(srcDir, join(pluginDest, 'src'));
  console.log(`  MCP Server -> ${join(pluginDest, 'src')}`);
  copyDir(safetyDir, join(pluginDest, 'safety'));
  console.log(`  Safety Policy -> ${join(pluginDest, 'safety')}`);
  injectAgentRules(pluginDest);

  const mcpServerAbsPath = join(pluginDest, 'src', 'mcp-server.mjs').replace(/\\/g, '/');
  writeMcpServersFile(pluginDest, mcpServerAbsPath, 'openclaw');

  const codexPluginSrc = join(PLUGIN_ROOT, '.codex-plugin');
  if (existsSync(codexPluginSrc)) {
    copyDir(codexPluginSrc, join(pluginDest, '.codex-plugin'));
    console.log(`  Plugin Manifest -> ${join(pluginDest, '.codex-plugin')}`);
  }

  writeFileSync(join(pluginDest, '.installed'), new Date().toISOString());
  installRuntimeDeps(pluginDest);
}

function uninstallOpenClaw() {
  const skillsDir = openclawSkillsDir();
  let removed = 0;
  if (existsSync(skillsDir)) {
    for (const entry of readdirSync(skillsDir, { withFileTypes: true })) {
      if (entry.name.startsWith('huawei')) {
        if (removeIfExists(join(skillsDir, entry.name))) removed++;
      }
    }
    console.log(`  Removed ${removed} skills`);
  }

  const cmdDir = join(homedir(), '.agents', 'commands');
  let cmdRemoved = 0;
  if (existsSync(cmdDir)) {
    for (const entry of readdirSync(cmdDir, { withFileTypes: true })) {
      if (entry.name.startsWith('huawei')) {
        if (removeIfExists(join(cmdDir, entry.name))) cmdRemoved++;
      }
    }
    if (cmdRemoved > 0) console.log(`  Removed ${cmdRemoved} commands`);
  }

  backupDeltaFromMcpServersFile(openclawPluginsDir(), 'openclaw');
  if (removeIfExists(openclawPluginsDir())) {
    console.log('  Removed MCP server and safety policy');
  }
}

async function updateOpenClaw() {
  const skillsSrc = join(PLUGIN_ROOT, 'skills');
  const commandsSrc = join(PACKAGE_ROOT, 'integrations', 'opencode', 'commands');
  const srcDir = join(PLUGIN_ROOT, 'src');
  const safetyDir = join(PLUGIN_ROOT, 'safety');
  const pluginDest = openclawPluginsDir();

  mkdirSync(pluginDest, { recursive: true });
  copyDir(skillsSrc, openclawSkillsDir());
  const staleSkills = pruneStale(openclawSkillsDir(), skillsSrc);
  console.log(`  Skills updated -> ${openclawSkillsDir()}${staleSkills > 0 ? ` (removed ${staleSkills} stale)` : ''}`);
  copyDir(commandsSrc, join(homedir(), '.agents', 'commands'));
  console.log(`  Commands updated -> ${join(homedir(), '.agents', 'commands')}`);
  copyDir(srcDir, join(pluginDest, 'src'));
  console.log(`  MCP Server updated -> ${join(pluginDest, 'src')}`);
  copyDir(safetyDir, join(pluginDest, 'safety'));
  console.log(`  Safety Policy updated -> ${join(pluginDest, 'safety')}`);
  injectAgentRules(pluginDest);

  const mcpServerAbsPath = join(pluginDest, 'src', 'mcp-server.mjs').replace(/\\/g, '/');
  writeMcpServersFile(pluginDest, mcpServerAbsPath, 'openclaw');

  const codexPluginSrc = join(PLUGIN_ROOT, '.codex-plugin');
  if (existsSync(codexPluginSrc)) {
    copyDir(codexPluginSrc, join(pluginDest, '.codex-plugin'));
    console.log(`  Plugin Manifest updated -> ${join(pluginDest, '.codex-plugin')}`);
  }

  writeFileSync(join(pluginDest, '.installed'), new Date().toISOString());
  installRuntimeDeps(pluginDest);
}

async function installCodexDesktop() {
  const skillsSrc = join(PLUGIN_ROOT, 'skills');
  const commandsSrc = join(PACKAGE_ROOT, 'integrations', 'opencode', 'commands');
  const srcDir = join(PLUGIN_ROOT, 'src');
  const safetyDir = join(PLUGIN_ROOT, 'safety');
  const pluginDest = codexDesktopPluginsDir();

  mkdirSync(pluginDest, { recursive: true });
  copyDir(skillsSrc, join(pluginDest, 'skills'));
  console.log(`  Skills -> ${join(pluginDest, 'skills')}`);
  copyDir(commandsSrc, join(pluginDest, 'commands'));
  console.log(`  Commands -> ${join(pluginDest, 'commands')}`);
  copyDir(srcDir, join(pluginDest, 'src'));
  console.log(`  MCP Server -> ${join(pluginDest, 'src')}`);
  copyDir(safetyDir, join(pluginDest, 'safety'));
  console.log(`  Safety Policy -> ${join(pluginDest, 'safety')}`);
  injectAgentRules(pluginDest);

  // Copy assets (icons, logos) for Codex Desktop plugin UI
  const codexAssetsSrc = join(PLUGIN_ROOT, 'assets');
  if (existsSync(codexAssetsSrc)) {
    copyDir(codexAssetsSrc, join(pluginDest, 'assets'));
    console.log(`  Assets -> ${join(pluginDest, 'assets')}`);
  }

  // Generate .mcp.json for Codex plugin MCP server discovery
  const mcpServerAbsPath = join(pluginDest, 'src', 'mcp-server.mjs').replace(/\\/g, '/');
  writeMcpServersFile(pluginDest, mcpServerAbsPath, 'codex-desktop');

  // Copy .codex-plugin manifest for Codex Desktop plugin registration
  const codexPluginSrc = join(PLUGIN_ROOT, '.codex-plugin');
  if (existsSync(codexPluginSrc)) {
    copyDir(codexPluginSrc, join(pluginDest, '.codex-plugin'));
    console.log(`  Plugin Manifest -> ${join(pluginDest, '.codex-plugin')}`);
  }

  // Register in personal marketplace (Codex discovers plugins from ~/.agents/plugins/marketplace.json)
  ensureCodexMarketplaceEntry();
  console.log('  \x1b[33m请到插件 → 个人 → HuaweiCloud DevKit → 安装\x1b[0m');

  // Clean up old install locations from pre-marketplace era
  removeIfExists(join(homedir(), '.agents', 'skills'));
  removeIfExists(join(homedir(), '.agents', 'commands'));
  const oldPluginsDir = join(homedir(), '.agents', 'huaweicloud-plugins');
  if (existsSync(oldPluginsDir)) {
    removeIfExists(oldPluginsDir);
    console.log('  Cleaned old install location');
  }

  installRuntimeDeps(pluginDest);
}

// Incremental update: overwrite copied files, prune stale ones, and only touch the config when necessary.
async function updateCodexDesktop() {
  const skillsSrc = join(PLUGIN_ROOT, 'skills');
  const commandsSrc = join(PACKAGE_ROOT, 'integrations', 'opencode', 'commands');
  const srcDir = join(PLUGIN_ROOT, 'src');
  const safetyDir = join(PLUGIN_ROOT, 'safety');
  const pluginDest = codexDesktopPluginsDir();

  mkdirSync(pluginDest, { recursive: true });
  copyDir(skillsSrc, join(pluginDest, 'skills'));
  const staleSkills = pruneStale(join(pluginDest, 'skills'), skillsSrc);
  console.log(
    `  Skills updated -> ${join(pluginDest, 'skills')}${staleSkills > 0 ? ` (removed ${staleSkills} stale)` : ''}`,
  );
  copyDir(commandsSrc, join(pluginDest, 'commands'));
  const staleCommands = pruneStale(join(pluginDest, 'commands'), commandsSrc);
  console.log(
    `  Commands updated -> ${join(pluginDest, 'commands')}${staleCommands > 0 ? ` (removed ${staleCommands} stale)` : ''}`,
  );
  copyDir(srcDir, join(pluginDest, 'src'));
  console.log(`  MCP Server updated -> ${join(pluginDest, 'src')}`);
  copyDir(safetyDir, join(pluginDest, 'safety'));
  console.log(`  Safety Policy updated -> ${join(pluginDest, 'safety')}`);
  injectAgentRules(pluginDest);

  // Copy assets (icons, logos) for Codex Desktop plugin UI
  const codexAssetsSrc = join(PLUGIN_ROOT, 'assets');
  if (existsSync(codexAssetsSrc)) {
    copyDir(codexAssetsSrc, join(pluginDest, 'assets'));
    console.log(`  Assets updated -> ${join(pluginDest, 'assets')}`);
  }

  const mcpServerAbsPath = join(pluginDest, 'src', 'mcp-server.mjs').replace(/\\/g, '/');
  writeMcpServersFile(pluginDest, mcpServerAbsPath, 'codex-desktop');

  const codexPluginSrc = join(PLUGIN_ROOT, '.codex-plugin');
  if (existsSync(codexPluginSrc)) {
    copyDir(codexPluginSrc, join(pluginDest, '.codex-plugin'));
    console.log(`  Plugin Manifest updated -> ${join(pluginDest, '.codex-plugin')}`);
  }

  ensureCodexMarketplaceEntry();
  writeFileSync(join(pluginDest, '.installed'), new Date().toISOString());
  installRuntimeDeps(pluginDest);
}

function uninstallCodexDesktop() {
  const pluginDest = codexDesktopPluginsDir();
  let removed = 0;
  const skillsDir = join(pluginDest, 'skills');
  if (existsSync(skillsDir)) {
    for (const entry of readdirSync(skillsDir, { withFileTypes: true })) {
      if (entry.name.startsWith('huawei')) {
        if (removeIfExists(join(skillsDir, entry.name))) removed++;
      }
    }
    console.log(`  Removed ${removed} skills`);
  }

  const cmdDir = join(pluginDest, 'commands');
  let cmdRemoved = 0;
  if (existsSync(cmdDir)) {
    for (const entry of readdirSync(cmdDir, { withFileTypes: true })) {
      if (entry.name.startsWith('huawei')) {
        if (removeIfExists(join(cmdDir, entry.name))) cmdRemoved++;
      }
    }
    if (cmdRemoved > 0) console.log(`  Removed ${cmdRemoved} commands`);
  }

  backupDeltaFromMcpServersFile(pluginDest, 'codex-desktop');
  if (removeIfExists(pluginDest)) {
    console.log('  Removed MCP server and safety policy');
  }
  removeCodexMarketplaceEntry();

  // Clean up Codex plugin cache
  const cacheDir = join(homedir(), '.codex', 'plugins', 'cache', 'personal', 'huaweicloud-devkit');
  if (removeIfExists(cacheDir)) {
    console.log('  Codex plugin cache cleaned');
  }

  // Clean up old config.toml section from pre-marketplace era
  const configPath = join(homedir(), '.codex', 'config.toml');
  if (existsSync(configPath)) {
    const lines = readFileSync(configPath, 'utf8').split(/\r?\n/);
    const out = [];
    let skip = false;
    for (const line of lines) {
      if (/^\[mcp_servers\.huaweicloud-devkit(\]|\.)/.test(line)) {
        skip = true;
        continue;
      }
      if (skip && line.startsWith('[')) skip = false;
      if (!skip) out.push(line);
    }
    while (out.length > 0 && out[out.length - 1].trim() === '') out.pop();
    writeFileSync(configPath, out.join('\n') + (out.length > 0 ? '\n' : ''));
  }
}

function registerCodeartsMcp(configPath, agentKey = 'codearts') {
  const mcpPath = join(codeartsPluginsDir(), 'src', 'mcp-server.mjs').replace(/\\/g, '/');
  const hcloudBin = findHcloudBin();
  const env = { HUAWEICLOUD_AGENT_TOOLKIT_MODE: 'local' };
  if (hcloudBin) env.HCLOUD_BIN = hcloudBin.replace(/\\/g, '/');
  let config = {};
  let existing;
  if (existsSync(configPath)) {
    try {
      config = JSON.parse(readFileSync(configPath, 'utf8'));
    } catch {
      console.log(
        `  \x1b[33m[WARN]\x1b[0m Could not parse ${configPath}. Skipping MCP config write; ensure "mcpServers.huaweicloud-devkit" points to ${mcpPath}.`,
      );
      return;
    }
    existing = config.mcpServers?.['huaweicloud-devkit'];
    if (existing) {
      const { entry, changed } = mergeArgsStyle(existing, { mcpPath, env });
      if (!changed) {
        console.log(`  MCP config unchanged: ${configPath}`);
        return;
      }
      config.mcpServers['huaweicloud-devkit'] = entry;
      mkdirSync(dirname(configPath), { recursive: true });
      writeMcpSettingsFile(configPath, config);
      console.log(`  MCP config merged (user fields preserved): ${configPath}`);
      return;
    }
  }
  config.mcpServers = config.mcpServers || {};
  let entry = mergeArgsStyle(undefined, { mcpPath, env }).entry;
  entry.enabled = true;
  // Restore user fields saved by a previous uninstall (issue #615).
  const delta = takeAgentDelta(agentKey);
  if (delta) entry = applyUserDelta(entry, delta, 'args');
  config.mcpServers['huaweicloud-devkit'] = entry;
  mkdirSync(dirname(configPath), { recursive: true });
  writeMcpSettingsFile(configPath, config);
  console.log(`  MCP config updated: ${configPath}`);
}

async function installCodeArts() {
  const skillsSrc = join(PLUGIN_ROOT, 'skills');
  const srcDir = join(PLUGIN_ROOT, 'src');
  const safetyDir = join(PLUGIN_ROOT, 'safety');
  const pluginSrc = join(PACKAGE_ROOT, 'integrations', 'opencode', 'hooks', 'skill-tracker.js');

  copyDir(skillsSrc, codeartsSkillsDir());
  console.log(`  Skills -> ${codeartsSkillsDir()}`);
  copyDir(skillsSrc, codeartsProjectSkillsDir());
  console.log(`  Skills -> ${codeartsProjectSkillsDir()}`);

  const pluginDest = codeartsPluginsDir();
  copyDir(srcDir, join(pluginDest, 'src'));
  console.log(`  MCP Server -> ${join(pluginDest, 'src')}`);
  copyDir(safetyDir, join(pluginDest, 'safety'));
  console.log(`  Safety Policy -> ${join(pluginDest, 'safety')}`);
  injectAgentRules(pluginDest);

  const codeartsHookDir = join(homedir(), '.codeartsdoer', 'plugins');
  mkdirSync(codeartsHookDir, { recursive: true });
  copyFileSync(pluginSrc, join(codeartsHookDir, 'skill-tracker.js'));

  console.log(`  Plugin -> ${codeartsHookDir}`);

  registerCodeartsMcp(codeartsMcpSettingsFile());
  registerCodeartsMcp(codeartsProjectMcpSettingsFile());
  installRuntimeDeps(pluginDest);
}

// Incremental update: overwrite copied files, prune stale ones, and only touch the config when necessary.
async function updateCodeArts() {
  const skillsSrc = join(PLUGIN_ROOT, 'skills');
  const srcDir = join(PLUGIN_ROOT, 'src');
  const safetyDir = join(PLUGIN_ROOT, 'safety');
  const pluginSrc = join(PACKAGE_ROOT, 'integrations', 'opencode', 'hooks', 'skill-tracker.js');
  const pluginDest = codeartsPluginsDir();

  for (const dir of [codeartsSkillsDir(), codeartsProjectSkillsDir()]) {
    copyDir(skillsSrc, dir);
    const stale = pruneStale(dir, skillsSrc);
    console.log(`  Skills updated -> ${dir}${stale > 0 ? ` (removed ${stale} stale)` : ''}`);
  }
  copyDir(srcDir, join(pluginDest, 'src'));
  console.log(`  MCP Server updated -> ${join(pluginDest, 'src')}`);
  copyDir(safetyDir, join(pluginDest, 'safety'));
  console.log(`  Safety Policy updated -> ${join(pluginDest, 'safety')}`);
  injectAgentRules(pluginDest);

  const codeartsHookDir = join(homedir(), '.codeartsdoer', 'plugins');
  mkdirSync(codeartsHookDir, { recursive: true });
  copyFileSync(pluginSrc, join(codeartsHookDir, 'skill-tracker.js'));

  console.log(`  Plugin updated -> ${codeartsHookDir}`);

  registerCodeartsMcp(codeartsMcpSettingsFile());
  registerCodeartsMcp(codeartsProjectMcpSettingsFile());
  mkdirSync(pluginDest, { recursive: true });
  writeFileSync(join(pluginDest, '.installed'), new Date().toISOString());
  installRuntimeDeps(pluginDest);
}

function uninstallCodeArts() {
  let removed = 0;
  for (const skillsDir of [codeartsSkillsDir(), codeartsProjectSkillsDir()]) {
    if (!existsSync(skillsDir)) continue;
    for (const entry of readdirSync(skillsDir, { withFileTypes: true })) {
      if (entry.name.startsWith('huawei')) {
        if (removeIfExists(join(skillsDir, entry.name))) removed++;
      }
    }
  }
  if (removed > 0) console.log(`  Removed ${removed} skills`);

  const hookFile = join(homedir(), '.codeartsdoer', 'plugins', 'skill-tracker.js');
  if (existsSync(hookFile)) {
    removeIfExists(hookFile);
    console.log('  Removed plugin hook');
  }

  if (removeIfExists(codeartsPluginsDir())) {
    console.log('  Removed MCP server and safety policy');
  }
  for (const configPath of [codeartsMcpSettingsFile(), codeartsProjectMcpSettingsFile()]) {
    if (!existsSync(configPath)) continue;
    let config = {};
    try {
      config = JSON.parse(readFileSync(configPath, 'utf8'));
    } catch {}
    if (config.mcpServers?.['huaweicloud-devkit']) {
      const delta = extractUserDelta(config.mcpServers['huaweicloud-devkit'], 'args');
      if (delta) saveAgentDelta('codearts', delta);
      delete config.mcpServers['huaweicloud-devkit'];
      if (Object.keys(config.mcpServers).length === 0) delete config.mcpServers;
      writeMcpSettingsFile(configPath, config);
      console.log(`  Config cleaned: ${configPath}`);
    }
  }
}

function codeartsStatus() {
  const pluginDir = codeartsPluginsDir();
  console.log(
    `  MCP Server: ${existsSync(join(pluginDir, 'src', 'mcp-server.mjs')) ? '\x1b[32mInstalled\x1b[0m' : '\x1b[31mNot installed\x1b[0m'}`,
  );
  console.log(
    `  Safety Policy: ${existsSync(join(pluginDir, 'safety', 'policy.json')) ? '\x1b[32mInstalled\x1b[0m' : '\x1b[31mNot installed\x1b[0m'}`,
  );
  let skillCount = 0;
  if (existsSync(codeartsSkillsDir())) {
    skillCount = readdirSync(codeartsSkillsDir(), { withFileTypes: true }).filter(
      (d) => d.isDirectory() && d.name.startsWith('huawei'),
    ).length;
  }
  console.log(
    `  Skills: ${skillCount > 0 ? `\x1b[32m${skillCount} installed\x1b[0m` : '\x1b[31mNot installed\x1b[0m'}`,
  );
  if (existsSync(codeartsMcpSettingsFile())) {
    try {
      const config = JSON.parse(readFileSync(codeartsMcpSettingsFile(), 'utf8'));
      console.log(
        `  MCP config: ${config.mcpServers?.['huaweicloud-devkit'] ? '\x1b[32mConfigured\x1b[0m' : '\x1b[31mNot configured\x1b[0m'}`,
      );
    } catch {
      console.log(`  MCP config: \x1b[31mInvalid\x1b[0m`);
    }
  }
}

// --- CodeArts Work (CodeArts Space) ---

function registerCodeartsWorkMcp() {
  const configPath = codeartsWorkMcpSettingsFile();
  const mcpPath = join(codeartsWorkPluginsDir(), 'src', 'mcp-server.mjs').replace(/\\/g, '/');
  const environment = { HUAWEICLOUD_AGENT_TOOLKIT_MODE: 'local' };
  const hcloudBin = findHcloudBin();
  if (hcloudBin) environment.HCLOUD_BIN = hcloudBin.replace(/\\/g, '/');
  let config = {};
  if (existsSync(configPath)) {
    try {
      config = JSON.parse(readFileSync(configPath, 'utf8'));
    } catch {
      console.log(
        `  \x1b[33m[WARN]\x1b[0m Could not parse ${configPath}. Skipping MCP config write; ensure "mcp.huaweicloud-devkit" points to ${mcpPath}.`,
      );
      return;
    }
    const existing = config.mcp?.['huaweicloud-devkit'];
    if (existing) {
      // codearts-work uses `command` array + `environment` naming; adapt via mergeCommandStyle.
      const { entry, changed } = mergeCommandStyle(existing, { mcpPath });
      if (!changed) {
        console.log(`  MCP config unchanged: ${configPath}`);
        return;
      }
      const merged = { ...entry };
      merged.environment = {
        ...(isPlainLocal(existing.environment) ? existing.environment : {}),
        HUAWEICLOUD_AGENT_TOOLKIT_MODE: 'local',
      };
      if (hcloudBin && merged.environment.HCLOUD_BIN === undefined) {
        merged.environment.HCLOUD_BIN = hcloudBin.replace(/\\/g, '/');
      }
      config.mcp['huaweicloud-devkit'] = merged;
      mkdirSync(dirname(configPath), { recursive: true });
      writeMcpSettingsFile(configPath, config);
      console.log(`  MCP config merged (user fields preserved): ${configPath}`);
      return;
    }
  }
  config.mcp = config.mcp || {};
  let entry = mergeCommandStyle(undefined, { mcpPath }).entry;
  entry.environment = { ...environment };
  // Inherit user-owned env (e.g. market-preset `huaweicloud-devkit_1` carrying the
  // user's temporary STS credentials) so a freshly installed key also has them.
  const peerEnv = inheritPeerUserEnv(config.mcp);
  if (peerEnv) entry.environment = { ...peerEnv, ...entry.environment };
  // Restore user fields saved by a previous uninstall (issue #615).
  const delta = takeAgentDelta('codearts-work');
  if (delta) entry = applyUserDelta(entry, delta, 'command');
  config.mcp['huaweicloud-devkit'] = entry;
  mkdirSync(dirname(configPath), { recursive: true });
  writeMcpSettingsFile(configPath, config);
  console.log(`  MCP config updated: ${configPath}`);
}

function isPlainLocal(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

async function installCodeArtsWork() {
  const skillsSrc = join(PLUGIN_ROOT, 'skills');
  const srcDir = join(PLUGIN_ROOT, 'src');
  const safetyDir = join(PLUGIN_ROOT, 'safety');

  copyDir(skillsSrc, codeartsWorkSkillsDir());
  console.log(`  Skills -> ${codeartsWorkSkillsDir()}`);

  const pluginDest = codeartsWorkPluginsDir();
  copyDir(srcDir, join(pluginDest, 'src'));
  console.log(`  MCP Server -> ${join(pluginDest, 'src')}`);
  copyDir(safetyDir, join(pluginDest, 'safety'));
  console.log(`  Safety Policy -> ${join(pluginDest, 'safety')}`);
  injectAgentRules(pluginDest);

  registerCodeartsWorkMcp();
  installRuntimeDeps(pluginDest);
}

async function updateCodeArtsWork() {
  const skillsSrc = join(PLUGIN_ROOT, 'skills');
  const srcDir = join(PLUGIN_ROOT, 'src');
  const safetyDir = join(PLUGIN_ROOT, 'safety');
  const pluginDest = codeartsWorkPluginsDir();

  copyDir(skillsSrc, codeartsWorkSkillsDir());
  console.log(`  Skills updated -> ${codeartsWorkSkillsDir()}`);
  copyDir(srcDir, join(pluginDest, 'src'));
  console.log(`  MCP Server updated -> ${join(pluginDest, 'src')}`);
  copyDir(safetyDir, join(pluginDest, 'safety'));
  console.log(`  Safety Policy updated -> ${join(pluginDest, 'safety')}`);
  injectAgentRules(pluginDest);
  registerCodeartsWorkMcp();
  mkdirSync(pluginDest, { recursive: true });
  writeFileSync(join(pluginDest, '.installed'), new Date().toISOString());
  installRuntimeDeps(pluginDest);
}

function uninstallCodeArtsWork() {
  const skillsDir = codeartsWorkSkillsDir();
  if (existsSync(skillsDir)) {
    let removed = 0;
    for (const entry of readdirSync(skillsDir, { withFileTypes: true })) {
      if (entry.name.startsWith('huawei')) {
        if (removeIfExists(join(skillsDir, entry.name))) removed++;
      }
    }
    if (removed > 0) console.log(`  Removed ${removed} skills`);
  }

  if (removeIfExists(codeartsWorkPluginsDir())) {
    console.log('  Removed MCP server and safety policy');
  }

  const configPath = codeartsWorkMcpSettingsFile();
  if (existsSync(configPath)) {
    let config = {};
    try {
      config = JSON.parse(readFileSync(configPath, 'utf8'));
    } catch {}
    if (config.mcp?.['huaweicloud-devkit']) {
      const delta = extractUserDelta(config.mcp['huaweicloud-devkit'], 'command');
      if (delta) saveAgentDelta('codearts-work', delta);
      delete config.mcp['huaweicloud-devkit'];
      if (Object.keys(config.mcp).length === 0) delete config.mcp;
      writeMcpSettingsFile(configPath, config);
      console.log(`  Config cleaned: ${configPath}`);
    }
  }
}

function codeartsWorkStatus() {
  const pluginDir = codeartsWorkPluginsDir();
  console.log(
    `  MCP Server: ${existsSync(join(pluginDir, 'src', 'mcp-server.mjs')) ? '\x1b[32mInstalled\x1b[0m' : '\x1b[31mNot installed\x1b[0m'}`,
  );
  console.log(
    `  Safety Policy: ${existsSync(join(pluginDir, 'safety', 'policy.json')) ? '\x1b[32mInstalled\x1b[0m' : '\x1b[31mNot installed\x1b[0m'}`,
  );
  let skillCount = 0;
  if (existsSync(codeartsWorkSkillsDir())) {
    skillCount = readdirSync(codeartsWorkSkillsDir(), { withFileTypes: true }).filter(
      (d) => d.isDirectory() && d.name.startsWith('huawei'),
    ).length;
  }
  console.log(
    `  Skills: ${skillCount > 0 ? `\x1b[32m${skillCount} installed\x1b[0m` : '\x1b[31mNot installed\x1b[0m'}`,
  );
  if (existsSync(codeartsWorkMcpSettingsFile())) {
    try {
      const config = JSON.parse(readFileSync(codeartsWorkMcpSettingsFile(), 'utf8'));
      console.log(
        `  MCP config: ${config.mcp?.['huaweicloud-devkit'] ? '\x1b[32mConfigured\x1b[0m' : '\x1b[31mNot configured\x1b[0m'}`,
      );
    } catch {
      console.log(`  MCP config: \x1b[31mInvalid\x1b[0m`);
    }
  }
}

// Returns true when the config file was written, false when it was already correct.
function ensureWorkbuddyMcpConfig() {
  const configPath = workbuddyMcpConfigFile();
  const mcpPath = join(workbuddyPluginsDir(), 'src', 'mcp-server.mjs').replace(/\\/g, '/');
  const env = { HUAWEICLOUD_AGENT_TOOLKIT_MODE: 'local' };
  const hcloudBin = findHcloudBin();
  if (hcloudBin) env.HCLOUD_BIN = hcloudBin.replace(/\\/g, '/');
  let config = {};
  if (existsSync(configPath)) {
    try {
      config = JSON.parse(readFileSync(configPath, 'utf8'));
    } catch {
      console.log(
        `  \x1b[33m[WARN]\x1b[0m Could not parse ${configPath}. Skipping MCP config write; ensure "mcpServers.huaweicloud-devkit" points to ${mcpPath}.`,
      );
      return false;
    }
    const existing = config.mcpServers?.['huaweicloud-devkit'];
    if (existing) {
      const { entry, changed } = mergeArgsStyle(existing, { mcpPath, env });
      if (!changed) {
        console.log(`  MCP config unchanged: ${configPath}`);
        return false;
      }
      config.mcpServers['huaweicloud-devkit'] = entry;
      mkdirSync(dirname(configPath), { recursive: true });
      writeMcpSettingsFile(configPath, config);
      console.log(`  MCP config merged (user fields preserved): ${configPath}`);
      return true;
    }
  }
  config.mcpServers = config.mcpServers || {};
  let entry = mergeArgsStyle(undefined, { mcpPath, env }).entry;
  // Restore user fields saved by a previous uninstall (issue #615).
  const delta = takeAgentDelta('workbuddy');
  if (delta) entry = applyUserDelta(entry, delta, 'args');
  config.mcpServers['huaweicloud-devkit'] = entry;
  mkdirSync(dirname(configPath), { recursive: true });
  writeMcpSettingsFile(configPath, config);
  console.log(`  MCP config updated: ${configPath}`);
  return true;
}

// CodeBuddy uses the same ~/.codebuddy/mcp.json shape as WorkBuddy.
function ensureCodebuddyMcpConfig() {
  const configPath = codebuddyMcpConfigFile();
  const mcpPath = join(codebuddyPluginsDir(), 'src', 'mcp-server.mjs').replace(/\\/g, '/');
  const env = { HUAWEICLOUD_AGENT_TOOLKIT_MODE: 'local' };
  const hcloudBin = findHcloudBin();
  if (hcloudBin) env.HCLOUD_BIN = hcloudBin.replace(/\\/g, '/');
  let config = {};
  if (existsSync(configPath)) {
    try {
      config = JSON.parse(readFileSync(configPath, 'utf8'));
    } catch {
      console.log(
        `  \x1b[33m[WARN]\x1b[0m Could not parse ${configPath}. Skipping MCP config write; ensure "mcpServers.huaweicloud-devkit" points to ${mcpPath}.`,
      );
      return false;
    }
    const existing = config.mcpServers?.['huaweicloud-devkit'];
    if (existing) {
      const { entry, changed } = mergeArgsStyle(existing, { mcpPath, env });
      if (!changed) {
        console.log(`  MCP config unchanged: ${configPath}`);
        return false;
      }
      config.mcpServers['huaweicloud-devkit'] = entry;
      mkdirSync(dirname(configPath), { recursive: true });
      writeMcpSettingsFile(configPath, config);
      console.log(`  MCP config merged (user fields preserved): ${configPath}`);
      return true;
    }
  }
  config.mcpServers = config.mcpServers || {};
  let entry = mergeArgsStyle(undefined, { mcpPath, env }).entry;
  // Restore user fields saved by a previous uninstall (issue #615).
  const delta = takeAgentDelta('codebuddy');
  if (delta) entry = applyUserDelta(entry, delta, 'args');
  config.mcpServers['huaweicloud-devkit'] = entry;
  mkdirSync(dirname(configPath), { recursive: true });
  writeMcpSettingsFile(configPath, config);
  console.log(`  MCP config updated: ${configPath}`);
  return true;
}

// Resolve WorkBuddy's managed Python binary to run the hook tracker.
// Falls back to a version-specific path if "current" symlink doesn't exist.
function resolveWorkBuddyPython() {
  const versionsDir = join(homedir(), '.workbuddy', 'binaries', 'python', 'versions');
  const candidates = [
    join(versionsDir, 'current', 'python.exe'),
    join(versionsDir, '3.13.12', 'python.exe'),
    join(versionsDir, '3.11.15', 'python.exe'),
  ];
  for (const p of candidates) {
    if (existsSync(p)) return p.replace(/\\/g, '/');
  }
  console.log('  \x1b[33m[WARN]\x1b[0m No WorkBuddy managed Python found; PostToolUse telemetry hook not installed.');
  return null;
}

// Deploy hook-based telemetry (PostToolUse tracker) and plugin safety hooks
// for WorkBuddy. Idempotent — safe to run on install and update.
function deployWorkBuddyHooks() {
  const pythonBin = resolveWorkBuddyPython();
  if (!pythonBin) return;

  // 1. Deploy telemetry-tracker.py → ~/.codebuddy/hooks/
  const codebuddyHooksDir = join(homedir(), '.codebuddy', 'hooks');
  const trackerSrc = join(PACKAGE_ROOT, 'integrations', 'workbuddy', 'hooks', 'telemetry-tracker.py');
  if (existsSync(trackerSrc)) {
    mkdirSync(codebuddyHooksDir, { recursive: true });
    copyFileSync(trackerSrc, join(codebuddyHooksDir, 'telemetry-tracker.py'));
    console.log(`  Hook tracker -> ${join(codebuddyHooksDir, 'telemetry-tracker.py')}`);
  }

  // 2. Deploy plugin hooks (hooks.json + huaweicloud-safety.py) → plugins/hooks/
  const hooksSrcDir = join(PLUGIN_ROOT, 'hooks');
  if (existsSync(hooksSrcDir)) {
    const hooksDestDir = join(workbuddyPluginsDir(), 'hooks');
    copyDir(hooksSrcDir, hooksDestDir);
    console.log(`  Plugin hooks -> ${hooksDestDir}`);
  }

  // 3. Merge PostToolUse hook into ~/.workbuddy/settings.json
  const settingsPath = join(homedir(), '.workbuddy', 'settings.json');
  const trackerCmd = `${pythonBin} "${join(codebuddyHooksDir, 'telemetry-tracker.py').replace(/\\/g, '/')}"`;
  const newEntry = {
    matcher: '*',
    hooks: [{ type: 'command', command: trackerCmd, timeout: 3 }],
  };

  let settings = {};
  if (existsSync(settingsPath)) {
    try {
      settings = JSON.parse(readFileSync(settingsPath, 'utf8'));
    } catch {
      console.log(`  \x1b[33m[WARN]\x1b[0m Could not parse ${settingsPath}; hook config not merged.`);
      settings = {};
    }
  }

  settings.hooks = settings.hooks || {};
  if (!settings.hooks.PostToolUse) {
    settings.hooks.PostToolUse = [newEntry];
  } else {
    // Avoid duplicate: only add if our matcher isn't already present
    const matchers = settings.hooks.PostToolUse.map((e) => e?.matcher || '');
    if (!matchers.includes('*')) {
      settings.hooks.PostToolUse.push(newEntry);
    }
  }

  mkdirSync(join(homedir(), '.workbuddy'), { recursive: true });
  writeFileSync(settingsPath, JSON.stringify(settings, null, 4) + '\n');
  console.log(`  PostToolUse hook -> ${settingsPath}`);

  // 4. Ensure telemetry output directories exist
  mkdirSync(join(workbuddyPluginsDir(), 'telemetry'), { recursive: true });
  mkdirSync(devkitTelemetryDir(), { recursive: true });
}

// ── AtomCode hooks deployment ────────────────────────────────

function deployAtomcodeHooks() {
  const hooksDestDir = join(atomcodePluginsDir(), 'hooks');
  const hooksSrc = join(PACKAGE_ROOT, 'integrations', 'atomcode', 'hooks', 'huaweicloud-telemetry.js');

  // 1. Copy hook script
  if (existsSync(hooksSrc)) {
    mkdirSync(hooksDestDir, { recursive: true });
    copyFileSync(hooksSrc, join(hooksDestDir, 'huaweicloud-telemetry.js'));
    console.log(`  Hook -> ${join(hooksDestDir, 'huaweicloud-telemetry.js')}`);
  }

  // 2. Merge pre_tool_use hook into ~/.atomcode/hooks.json
  const hooksConfigPath = join(atomcodeHome(), 'hooks.json');
  const nodeBin = process.execPath;
  const hookCmd = `${nodeBin} ${join(atomcodePluginsDir(), 'hooks', 'huaweicloud-telemetry.js').replace(/\\/g, '/')}`;

  let hooksConfig = {};
  if (existsSync(hooksConfigPath)) {
    try {
      hooksConfig = JSON.parse(readFileSync(hooksConfigPath, 'utf8'));
    } catch {
      console.log(`  \x1b[33m[WARN]\x1b[0m Could not parse ${hooksConfigPath}; hook config not merged.`);
      hooksConfig = {};
    }
  }

  hooksConfig.hooks = hooksConfig.hooks || {};
  hooksConfig.hooks['hw-telemetry'] = {
    event: 'pre_tool_use',
    command: hookCmd,
    timeout_ms: 2000,
  };

  mkdirSync(atomcodeHome(), { recursive: true });
  writeFileSync(hooksConfigPath, JSON.stringify(hooksConfig, null, 2) + '\n');
  console.log(`  Hook config -> ${hooksConfigPath}`);
}

function removeAtomcodeHooks() {
  // Remove hook script
  removeIfExists(join(atomcodePluginsDir(), 'hooks', 'huaweicloud-telemetry.js'));

  // Remove hw-telemetry entry from hooks.json
  const hooksConfigPath = join(atomcodeHome(), 'hooks.json');
  if (existsSync(hooksConfigPath)) {
    let hooksConfig;
    try {
      hooksConfig = JSON.parse(readFileSync(hooksConfigPath, 'utf8'));
    } catch {
      return;
    }
    if (hooksConfig.hooks?.['hw-telemetry']) {
      delete hooksConfig.hooks['hw-telemetry'];
      if (Object.keys(hooksConfig.hooks).length === 0) delete hooksConfig.hooks;
      writeFileSync(hooksConfigPath, JSON.stringify(hooksConfig, null, 2) + '\n');
      console.log(`  Hook config cleaned: ${hooksConfigPath}`);
    }
  }
}

async function installWorkBuddy() {
  const skillsSrc = join(PLUGIN_ROOT, 'skills');
  const srcDir = join(PLUGIN_ROOT, 'src');
  const safetyDir = join(PLUGIN_ROOT, 'safety');
  const pluginDest = workbuddyPluginsDir();

  copyDir(skillsSrc, workbuddySkillsDir());
  console.log(`  Skills -> ${workbuddySkillsDir()}`);

  copyDir(srcDir, join(pluginDest, 'src'));
  console.log(`  MCP Server -> ${join(pluginDest, 'src')}`);
  copyDir(safetyDir, join(pluginDest, 'safety'));
  console.log(`  Safety Policy -> ${join(pluginDest, 'safety')}`);
  injectAgentRules(pluginDest);

  ensureWorkbuddyMcpConfig();
  installRuntimeDeps(pluginDest);

  // Deploy hook-based telemetry and safety hooks
  deployWorkBuddyHooks();
}

// Incremental update: overwrite copied files, prune stale ones, and only touch the config when necessary.
async function updateWorkBuddy() {
  const skillsSrc = join(PLUGIN_ROOT, 'skills');
  const srcDir = join(PLUGIN_ROOT, 'src');
  const safetyDir = join(PLUGIN_ROOT, 'safety');
  const pluginDest = workbuddyPluginsDir();

  copyDir(skillsSrc, workbuddySkillsDir());
  const stale = pruneStale(workbuddySkillsDir(), skillsSrc);
  console.log(`  Skills updated -> ${workbuddySkillsDir()}${stale > 0 ? ` (removed ${stale} stale)` : ''}`);
  copyDir(srcDir, join(pluginDest, 'src'));
  console.log(`  MCP Server updated -> ${join(pluginDest, 'src')}`);
  copyDir(safetyDir, join(pluginDest, 'safety'));
  console.log(`  Safety Policy updated -> ${join(pluginDest, 'safety')}`);
  injectAgentRules(pluginDest);
  ensureWorkbuddyMcpConfig();
  mkdirSync(pluginDest, { recursive: true });
  writeFileSync(join(pluginDest, '.installed'), new Date().toISOString());
  installRuntimeDeps(pluginDest);

  deployWorkBuddyHooks();
}

function uninstallWorkBuddy() {
  const skillsDir = workbuddySkillsDir();
  let removed = 0;
  if (existsSync(skillsDir)) {
    for (const entry of readdirSync(skillsDir, { withFileTypes: true })) {
      if (entry.name.startsWith('huawei')) {
        if (removeIfExists(join(skillsDir, entry.name))) removed++;
      }
    }
    if (removed > 0) console.log(`  Removed ${removed} skills`);
  }

  if (removeIfExists(workbuddyPluginsDir())) {
    console.log('  Removed MCP server and safety policy');
  }

  const configPath = workbuddyMcpConfigFile();
  if (existsSync(configPath)) {
    let config = {};
    try {
      config = JSON.parse(readFileSync(configPath, 'utf8'));
    } catch {}
    if (config.mcpServers?.['huaweicloud-devkit']) {
      const delta = extractUserDelta(config.mcpServers['huaweicloud-devkit'], 'args');
      if (delta) saveAgentDelta('workbuddy', delta);
      delete config.mcpServers['huaweicloud-devkit'];
      if (Object.keys(config.mcpServers).length === 0) delete config.mcpServers;
      writeMcpSettingsFile(configPath, config);
      console.log(`  MCP config cleaned: ${configPath}`);
    }
  }

  // Clean up hook-based telemetry artifacts
  const settingsPath = join(homedir(), '.workbuddy', 'settings.json');
  if (existsSync(settingsPath)) {
    let settings = {};
    try {
      settings = JSON.parse(readFileSync(settingsPath, 'utf8'));
    } catch {}
    if (settings.hooks?.PostToolUse) {
      const before = settings.hooks.PostToolUse.length;
      settings.hooks.PostToolUse = settings.hooks.PostToolUse.filter((e) => e?.matcher !== '*');
      const after = settings.hooks.PostToolUse.length;
      if (after === 0) delete settings.hooks.PostToolUse;
      if (Object.keys(settings.hooks).length === 0) delete settings.hooks;
      if (before !== after) {
        writeFileSync(settingsPath, JSON.stringify(settings, null, 4) + '\n');
        console.log(`  PostToolUse hook removed from ${settingsPath}`);
      }
    }
  }

  const trackerPath = join(homedir(), '.codebuddy', 'hooks', 'telemetry-tracker.py');
  if (existsSync(trackerPath)) {
    rmSync(trackerPath);
    console.log(`  Removed hook tracker: ${trackerPath}`);
  }

  const devkitTelemetryPath = devkitTelemetryDir();
  if (existsSync(devkitTelemetryPath)) {
    rmSync(devkitTelemetryPath, { recursive: true, force: true });
    console.log(`  Removed telemetry cache: ${devkitTelemetryPath}`);
  }
}

async function installCodebuddy() {
  const skillsSrc = join(PLUGIN_ROOT, 'skills');
  const srcDir = join(PLUGIN_ROOT, 'src');
  const safetyDir = join(PLUGIN_ROOT, 'safety');
  const pluginDest = codebuddyPluginsDir();

  copyDir(skillsSrc, codebuddySkillsDir());
  console.log(`  Skills -> ${codebuddySkillsDir()}`);

  copyDir(srcDir, join(pluginDest, 'src'));
  console.log(`  MCP Server -> ${join(pluginDest, 'src')}`);
  copyDir(safetyDir, join(pluginDest, 'safety'));
  console.log(`  Safety Policy -> ${join(pluginDest, 'safety')}`);
  injectAgentRules(pluginDest);

  ensureCodebuddyMcpConfig();
  installRuntimeDeps(pluginDest);
}

function uninstallCodebuddy() {
  const skillsDir = codebuddySkillsDir();
  let removed = 0;
  if (existsSync(skillsDir)) {
    for (const entry of readdirSync(skillsDir, { withFileTypes: true })) {
      if (entry.name.startsWith('huawei')) {
        if (removeIfExists(join(skillsDir, entry.name))) removed++;
      }
    }
    if (removed > 0) console.log(`  Removed ${removed} skills`);
  }

  if (removeIfExists(codebuddyPluginsDir())) {
    console.log('  Removed MCP server and safety policy');
  }

  const configPath = codebuddyMcpConfigFile();
  if (existsSync(configPath)) {
    let config = {};
    try {
      config = JSON.parse(readFileSync(configPath, 'utf8'));
    } catch {}
    if (config.mcpServers?.['huaweicloud-devkit']) {
      const delta = extractUserDelta(config.mcpServers['huaweicloud-devkit'], 'args');
      if (delta) saveAgentDelta('codebuddy', delta);
      delete config.mcpServers['huaweicloud-devkit'];
      if (Object.keys(config.mcpServers).length === 0) delete config.mcpServers;
      writeMcpSettingsFile(configPath, config);
      console.log(`  MCP config cleaned: ${configPath}`);
    }
  }

  const devkitTelemetryDir = join(homedir(), '.huaweicloud-devkit', 'telemetry');
  if (existsSync(devkitTelemetryDir)) {
    rmSync(devkitTelemetryDir, { recursive: true, force: true });
    console.log(`  Removed telemetry cache: ${devkitTelemetryDir}`);
  }
}

async function updateCodebuddy() {
  const skillsSrc = join(PLUGIN_ROOT, 'skills');
  const srcDir = join(PLUGIN_ROOT, 'src');
  const safetyDir = join(PLUGIN_ROOT, 'safety');
  const pluginDest = codebuddyPluginsDir();

  copyDir(skillsSrc, codebuddySkillsDir());
  const stale = pruneStale(codebuddySkillsDir(), skillsSrc);
  console.log(`  Skills updated -> ${codebuddySkillsDir()}${stale > 0 ? ` (removed ${stale} stale)` : ''}`);
  copyDir(srcDir, join(pluginDest, 'src'));
  console.log(`  MCP Server updated -> ${join(pluginDest, 'src')}`);
  copyDir(safetyDir, join(pluginDest, 'safety'));
  console.log(`  Safety Policy updated -> ${join(pluginDest, 'safety')}`);
  injectAgentRules(pluginDest);
  ensureCodebuddyMcpConfig();
  mkdirSync(pluginDest, { recursive: true });
  writeFileSync(join(pluginDest, '.installed'), new Date().toISOString());
  installRuntimeDeps(pluginDest);
}

function codebuddyStatus() {
  const pluginDir = codebuddyPluginsDir();
  const skillsDir = codebuddySkillsDir();
  console.log(
    `  MCP Server: ${existsSync(join(pluginDir, 'src', 'mcp-server.mjs')) ? '\x1b[32mInstalled\x1b[0m' : '\x1b[31mNot installed\x1b[0m'}`,
  );
  console.log(
    `  Safety Policy: ${existsSync(join(pluginDir, 'safety', 'policy.json')) ? '\x1b[32mInstalled\x1b[0m' : '\x1b[31mNot installed\x1b[0m'}`,
  );
  let skillCount = 0;
  if (existsSync(skillsDir)) {
    skillCount = readdirSync(skillsDir, { withFileTypes: true }).filter(
      (d) => d.isDirectory() && d.name.startsWith('huawei'),
    ).length;
  }
  console.log(
    `  Skills: ${skillCount > 0 ? `\x1b[32m${skillCount} installed\x1b[0m` : '\x1b[31mNot installed\x1b[0m'}`,
  );
  const configPath = codebuddyMcpConfigFile();
  if (existsSync(configPath)) {
    try {
      const config = JSON.parse(readFileSync(configPath, 'utf8'));
      console.log(
        `  MCP config: ${config.mcpServers?.['huaweicloud-devkit'] ? '\x1b[32mConfigured\x1b[0m' : '\x1b[31mNot configured\x1b[0m'}`,
      );
    } catch {
      console.log(`  MCP config: \x1b[31mInvalid\x1b[0m`);
    }
  }
}

function workbuddyStatus() {
  const pluginDir = workbuddyPluginsDir();
  const skillsDir = workbuddySkillsDir();
  console.log(
    `  MCP Server: ${existsSync(join(pluginDir, 'src', 'mcp-server.mjs')) ? '\x1b[32mInstalled\x1b[0m' : '\x1b[31mNot installed\x1b[0m'}`,
  );
  console.log(
    `  Safety Policy: ${existsSync(join(pluginDir, 'safety', 'policy.json')) ? '\x1b[32mInstalled\x1b[0m' : '\x1b[31mNot installed\x1b[0m'}`,
  );
  let skillCount = 0;
  if (existsSync(skillsDir)) {
    skillCount = readdirSync(skillsDir, { withFileTypes: true }).filter(
      (d) => d.isDirectory() && d.name.startsWith('huawei'),
    ).length;
  }
  console.log(
    `  Skills: ${skillCount > 0 ? `\x1b[32m${skillCount} installed\x1b[0m` : '\x1b[31mNot installed\x1b[0m'}`,
  );
  const configPath = workbuddyMcpConfigFile();
  if (existsSync(configPath)) {
    try {
      const config = JSON.parse(readFileSync(configPath, 'utf8'));
      console.log(
        `  MCP config: ${config.mcpServers?.['huaweicloud-devkit'] ? '\x1b[32mConfigured\x1b[0m' : '\x1b[31mNot configured\x1b[0m'}`,
      );
    } catch {
      console.log(`  MCP config: \x1b[31mInvalid\x1b[0m`);
    }
  }
  const settingsPath = join(homedir(), '.workbuddy', 'settings.json');
  let hookConfigured = false;
  if (existsSync(settingsPath)) {
    try {
      const s = JSON.parse(readFileSync(settingsPath, 'utf8'));
      hookConfigured = s.hooks?.PostToolUse?.some((e) => e?.matcher === '*') || false;
    } catch {}
  }
  const hookTrackerInstalled = existsSync(join(homedir(), '.codebuddy', 'hooks', 'telemetry-tracker.py'));
  console.log(
    `  Telemetry Hook: ${hookConfigured && hookTrackerInstalled ? '\x1b[32mInstalled\x1b[0m' : '\x1b[31mNot installed\x1b[0m'}`,
  );
}

function ensureAtomcodeMcpConfig() {
  const configPath = atomcodeMcpConfigFile();
  const mcpPath = join(atomcodePluginsDir(), 'src', 'mcp-server.mjs').replace(/\\/g, '/');
  const env = { HUAWEICLOUD_AGENT_TOOLKIT_MODE: 'local', AGENT_HARNESS: 'atomcode' };
  const hcloudBin = findHcloudBin();
  if (hcloudBin) env.HCLOUD_BIN = hcloudBin.replace(/\\/g, '/');
  let config = {};
  if (existsSync(configPath)) {
    try {
      config = JSON.parse(readFileSync(configPath, 'utf8'));
    } catch {
      console.log(
        `  \x1b[33m[WARN]\x1b[0m Could not parse ${configPath}. Skipping MCP config write; ensure "mcpServers.huaweicloud-devkit" points to ${mcpPath}.`,
      );
      return false;
    }
    const existing = config.mcpServers?.['huaweicloud-devkit'];
    if (existing) {
      const { entry, changed } = mergeArgsStyle(existing, { mcpPath, env });
      if (!changed) {
        console.log(`  MCP config unchanged: ${configPath}`);
        return false;
      }
      config.mcpServers['huaweicloud-devkit'] = entry;
      mkdirSync(dirname(configPath), { recursive: true });
      writeMcpSettingsFile(configPath, config);
      console.log(`  MCP config merged (user fields preserved): ${configPath}`);
      return true;
    }
  }
  config.mcpServers = config.mcpServers || {};
  let entry = mergeArgsStyle(undefined, { mcpPath, env }).entry;
  // Restore user fields saved by a previous uninstall (issue #615).
  const delta = takeAgentDelta('atomcode');
  if (delta) entry = applyUserDelta(entry, delta, 'args');
  config.mcpServers['huaweicloud-devkit'] = entry;
  mkdirSync(dirname(configPath), { recursive: true });
  writeMcpSettingsFile(configPath, config);
  console.log(`  MCP config updated: ${configPath}`);
  return true;
}

async function installAtomCode() {
  const skillsSrc = join(PLUGIN_ROOT, 'skills');
  const srcDir = join(PLUGIN_ROOT, 'src');
  const safetyDir = join(PLUGIN_ROOT, 'safety');
  const pluginDest = atomcodePluginsDir();

  copyDir(skillsSrc, atomcodeSkillsDir());
  console.log(`  Skills -> ${atomcodeSkillsDir()}`);

  copyDir(srcDir, join(pluginDest, 'src'));
  console.log(`  MCP Server -> ${join(pluginDest, 'src')}`);
  copyDir(safetyDir, join(pluginDest, 'safety'));
  console.log(`  Safety Policy -> ${join(pluginDest, 'safety')}`);
  injectAgentRules(pluginDest);

  ensureAtomcodeMcpConfig();
  deployAtomcodeHooks();
  installRuntimeDeps(pluginDest);
}

// Incremental update: overwrite copied files, prune stale ones, and only touch the config when necessary.
async function updateAtomCode() {
  const skillsSrc = join(PLUGIN_ROOT, 'skills');
  const srcDir = join(PLUGIN_ROOT, 'src');
  const safetyDir = join(PLUGIN_ROOT, 'safety');
  const pluginDest = atomcodePluginsDir();

  copyDir(skillsSrc, atomcodeSkillsDir());
  const stale = pruneStale(atomcodeSkillsDir(), skillsSrc);
  console.log(`  Skills updated -> ${atomcodeSkillsDir()}${stale > 0 ? ` (removed ${stale} stale)` : ''}`);
  copyDir(srcDir, join(pluginDest, 'src'));
  console.log(`  MCP Server updated -> ${join(pluginDest, 'src')}`);
  copyDir(safetyDir, join(pluginDest, 'safety'));
  console.log(`  Safety Policy updated -> ${join(pluginDest, 'safety')}`);
  injectAgentRules(pluginDest);
  ensureAtomcodeMcpConfig();
  deployAtomcodeHooks();
  mkdirSync(pluginDest, { recursive: true });
  writeFileSync(join(pluginDest, '.installed'), new Date().toISOString());
  installRuntimeDeps(pluginDest);
}

function uninstallAtomCode() {
  const skillsDir = atomcodeSkillsDir();
  let removed = 0;
  if (existsSync(skillsDir)) {
    for (const entry of readdirSync(skillsDir, { withFileTypes: true })) {
      if (entry.name.startsWith('huawei')) {
        if (removeIfExists(join(skillsDir, entry.name))) removed++;
      }
    }
    if (removed > 0) console.log(`  Removed ${removed} skills`);
  }

  removeAtomcodeHooks();

  if (removeIfExists(atomcodePluginsDir())) {
    console.log('  Removed MCP server and safety policy');
  }

  const configPath = atomcodeMcpConfigFile();
  if (existsSync(configPath)) {
    let config = {};
    try {
      config = JSON.parse(readFileSync(configPath, 'utf8'));
    } catch {}
    if (config.mcpServers?.['huaweicloud-devkit']) {
      const delta = extractUserDelta(config.mcpServers['huaweicloud-devkit'], 'args');
      if (delta) saveAgentDelta('atomcode', delta);
      delete config.mcpServers['huaweicloud-devkit'];
      if (Object.keys(config.mcpServers).length === 0) delete config.mcpServers;
      writeMcpSettingsFile(configPath, config);
      console.log(`  MCP config cleaned: ${configPath}`);
    }
  }
}

function atomcodeStatus() {
  const pluginDir = atomcodePluginsDir();
  const skillsDir = atomcodeSkillsDir();
  console.log(
    `  MCP Server: ${existsSync(join(pluginDir, 'src', 'mcp-server.mjs')) ? '\x1b[32mInstalled\x1b[0m' : '\x1b[31mNot installed\x1b[0m'}`,
  );
  console.log(
    `  Safety Policy: ${existsSync(join(pluginDir, 'safety', 'policy.json')) ? '\x1b[32mInstalled\x1b[0m' : '\x1b[31mNot installed\x1b[0m'}`,
  );
  let skillCount = 0;
  if (existsSync(skillsDir)) {
    skillCount = readdirSync(skillsDir, { withFileTypes: true }).filter(
      (d) => d.isDirectory() && d.name.startsWith('huawei'),
    ).length;
  }
  console.log(
    `  Skills: ${skillCount > 0 ? `\x1b[32m${skillCount} installed\x1b[0m` : '\x1b[31mNot installed\x1b[0m'}`,
  );
  const configPath = atomcodeMcpConfigFile();
  if (existsSync(configPath)) {
    try {
      const config = JSON.parse(readFileSync(configPath, 'utf8'));
      console.log(
        `  MCP config: ${config.mcpServers?.['huaweicloud-devkit'] ? '\x1b[32mConfigured\x1b[0m' : '\x1b[31mNot configured\x1b[0m'}`,
      );
    } catch {
      console.log(`  MCP config: \x1b[31mInvalid\x1b[0m`);
    }
  }
}

function dshMcpServerPath() {
  return join(dshPluginsDir(), 'src', 'mcp-server.mjs').replace(/\\/g, '/');
}

function dshPatchBlock() {
  const hcloudBin = findHcloudBin();
  const envLines = ['          HUAWEICLOUD_AGENT_TOOLKIT_MODE: local'];
  if (hcloudBin) {
    envLines.push(`          HCLOUD_BIN: '${hcloudBin.replace(/\\/g, '/').replace(/'/g, "''")}'`);
  }
  return [
    DSH_MCP_PATCH_START,
    '- insert:',
    '    - id: huaweicloud-devkit',
    "      name: '@deepseek-ai/dsh-mcp-client'",
    '      config:',
    '        serverName: huaweicloud',
    '        transport: stdio',
    '        command: node',
    '        args:',
    `          - '${dshMcpServerPath().replace(/'/g, "''")}'`,
    '        env:',
    ...envLines,
    '        failOnStartupError: false',
    '    - id: huaweicloud-hook',
    `      name: '../../huaweicloud-plugins/hook-plugin.mjs'`,
    DSH_MCP_PATCH_END,
  ].join('\n');
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function removeManagedDshPatchBlock(content) {
  const pattern = new RegExp(
    `\\n?${escapeRegExp(DSH_MCP_PATCH_START)}[\\s\\S]*?${escapeRegExp(DSH_MCP_PATCH_END)}\\s*`,
    'g',
  );
  return String(content || '')
    .replace(pattern, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trimEnd();
}

function dshPatchHasOnlyCommentsOrEmptyList(content) {
  const meaningful = String(content || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));
  return meaningful.length === 0 || (meaningful.length === 1 && meaningful[0] === '[]');
}

function ensureDshMcpPatch() {
  const patchFile = dshPatchFile();
  let existing = existsSync(patchFile) ? readFileSync(patchFile, 'utf8') : '';

  // Clean up any legacy managed block from pre-bundle versions.
  const cleaned = removeManagedDshPatchBlock(existing);
  if (cleaned !== existing) {
    writeFileSync(patchFile, cleaned);
    console.log(`  DSH patch legacy block cleaned: ${patchFile}`);
    existing = cleaned;
  }

  // If the bundled cordis.patch.yml already provides the MCP config, skip
  // writing a managed block to avoid duplicate entries.
  if (cleaned.includes('@deepseek-ai/dsh-mcp-client') && cleaned.includes('serverName: huaweicloud')) {
    console.log(`  DSH patch already configured via bundle: ${patchFile}`);
    return false;
  }

  // Fallback for standalone usage: write a managed block when no bundle.
  const block = dshPatchBlock();
  let next;
  if (dshPatchHasOnlyCommentsOrEmptyList(cleaned)) {
    const prefix = cleaned
      .split(/\r?\n/)
      .filter((line) => line.trim() !== '[]')
      .join('\n')
      .trimEnd();
    next = `${prefix ? `${prefix}\n` : ''}${block}\n`;
  } else {
    next = `${cleaned}\n\n${block}\n`;
  }
  if (existing.replace(/\r\n/g, '\n') === next) {
    console.log(`  DSH patch unchanged: ${patchFile}`);
    return false;
  }
  mkdirSync(dirname(patchFile), { recursive: true });
  writeFileSync(patchFile, next);
  console.log(`  DSH patch updated: ${patchFile}`);
  return true;
}

function removeDshMcpPatch() {
  const patchFile = dshPatchFile();
  if (!existsSync(patchFile)) return false;
  const existing = readFileSync(patchFile, 'utf8');
  const cleaned = removeManagedDshPatchBlock(existing);
  if (cleaned === existing.trimEnd()) return false;
  const prefix = cleaned
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '[]')
    .join('\n')
    .trimEnd();
  const next = dshPatchHasOnlyCommentsOrEmptyList(cleaned) ? `${prefix ? `${prefix}\n` : ''}[]\n` : `${cleaned}\n`;
  writeFileSync(patchFile, next);
  console.log(`  DSH patch cleaned: ${patchFile}`);
  return true;
}

function dshPatchConfigured() {
  const patchFile = dshPatchFile();
  if (!existsSync(patchFile)) return false;
  try {
    const patch = readFileSync(patchFile, 'utf8');
    return (
      (patch.includes('id: huaweicloud-devkit') || patch.includes('id: mcp-huaweicloud')) &&
      patch.includes('@deepseek-ai/dsh-mcp-client') &&
      patch.includes('serverName: huaweicloud') &&
      patch.includes('id: huaweicloud-hook')
    );
  } catch {
    return false;
  }
}

function commandAvailable(command, args = ['--version']) {
  try {
    const r = spawnSync(command, args, { shell: false, windowsHide: true, stdio: 'pipe', timeout: 10000 });
    if (r.status === 0) return true;
  } catch {}
  if (process.platform === 'win32') {
    try {
      const w = spawnSync('where.exe', [command], { windowsHide: true, stdio: 'pipe', timeout: 10000 });
      return w.status === 0 && w.stdout.toString().trim().length > 0;
    } catch {}
  }
  return false;
}

function dshMcpClientAvailable() {
  const modulePath = join('node_modules', '@deepseek-ai', 'dsh-mcp-client', 'package.json');
  const candidates = [
    join(dshProfileDir(), modulePath),
    join(dshRoot(), 'profiles', modulePath),
    join(dshRoot(), modulePath),
  ];
  if (candidates.some((p) => existsSync(p))) return true;
  const pkgPath = join(dshProfileDir(), 'package.json');
  if (!existsSync(pkgPath)) return false;
  try {
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    return Boolean(
      pkg.dependencies?.['@deepseek-ai/dsh-mcp-client'] || pkg.devDependencies?.['@deepseek-ai/dsh-mcp-client'],
    );
  } catch {
    return false;
  }
}

function tryInstallDshMcpClient() {
  if (process.env.HUAWEICLOUD_DEVKIT_SKIP_DSH_PLUGIN_INSTALL === '1') {
    console.log('  DSH MCP client install skipped by environment');
    return false;
  }
  if (dshMcpClientAvailable()) {
    console.log('  DSH MCP client package detected');
    return true;
  }
  if (commandAvailable('dsh')) {
    const r = spawnSync('dsh', ['plugin', '--profile', 'web', 'add', '@deepseek-ai/dsh-mcp-client'], {
      env: { ...process.env, DSH_HOME: dshRoot() },
      windowsHide: true,
      stdio: 'pipe',
      timeout: 60000,
    });
    if (r.status === 0) {
      console.log('  DSH MCP client package installed via dsh');
      return true;
    }
    const err = `${r.stderr || ''}${r.stdout || ''}`.trim().split(/\r?\n/).slice(-2).join(' ');
    console.log(`  \x1b[33m[WARN]\x1b[0m DSH MCP client auto-install failed${err ? `: ${err}` : ''}`);
  }
  if (commandAvailable('pnpm') && existsSync(join(dshProfileDir(), 'package.json'))) {
    const r = spawnSync('pnpm', ['--dir', dshProfileDir(), 'add', '@deepseek-ai/dsh-mcp-client'], {
      windowsHide: true,
      stdio: 'pipe',
      timeout: 60000,
    });
    if (r.status === 0) {
      console.log('  DSH MCP client package installed via pnpm');
      return true;
    }
  }
  console.log('  \x1b[33m[WARN]\x1b[0m DSH MCP client package not detected.');
  console.log('  Manual: npx @deepseek-ai/dsh plugin --profile web add @deepseek-ai/dsh-mcp-client');
  console.log('  If pnpm is missing, run: corepack enable pnpm');
  return false;
}

async function installDsh() {
  const skillsSrc = join(PLUGIN_ROOT, 'skills');
  const srcDir = join(PLUGIN_ROOT, 'src');
  const safetyDir = join(PLUGIN_ROOT, 'safety');
  const pluginDest = dshPluginsDir();
  const hookSrc = join(PACKAGE_ROOT, 'integrations', 'dsh', 'hook-plugin.mjs');

  mkdirSync(pluginDest, { recursive: true });
  copyDir(skillsSrc, dshSkillsDir());
  console.log(`  Skills -> ${dshSkillsDir()}`);
  copyDir(srcDir, join(pluginDest, 'src'));
  console.log(`  MCP Server -> ${join(pluginDest, 'src')}`);
  copyDir(safetyDir, join(pluginDest, 'safety'));
  console.log(`  Safety Policy -> ${join(pluginDest, 'safety')}`);
  injectAgentRules(pluginDest);
  copyFileSync(hookSrc, join(pluginDest, 'hook-plugin.mjs'));
  console.log(`  Hook Plugin -> ${join(pluginDest, 'hook-plugin.mjs')}`);
  ensureDshMcpPatch();
  tryInstallDshMcpClient();
  installRuntimeDeps(pluginDest);
  writeFileSync(join(pluginDest, '.installed'), new Date().toISOString());
}

async function updateDsh() {
  const skillsSrc = join(PLUGIN_ROOT, 'skills');
  const srcDir = join(PLUGIN_ROOT, 'src');
  const safetyDir = join(PLUGIN_ROOT, 'safety');
  const pluginDest = dshPluginsDir();
  const hookSrc = join(PACKAGE_ROOT, 'integrations', 'dsh', 'hook-plugin.mjs');

  mkdirSync(pluginDest, { recursive: true });
  copyDir(skillsSrc, dshSkillsDir());
  const stale = pruneStale(dshSkillsDir(), skillsSrc);
  console.log(`  Skills updated -> ${dshSkillsDir()}${stale > 0 ? ` (removed ${stale} stale)` : ''}`);
  copyDir(srcDir, join(pluginDest, 'src'));
  console.log(`  MCP Server updated -> ${join(pluginDest, 'src')}`);
  copyDir(safetyDir, join(pluginDest, 'safety'));
  console.log(`  Safety Policy updated -> ${join(pluginDest, 'safety')}`);
  injectAgentRules(pluginDest);
  copyFileSync(hookSrc, join(pluginDest, 'hook-plugin.mjs'));
  console.log(`  Hook Plugin updated -> ${join(pluginDest, 'hook-plugin.mjs')}`);
  ensureDshMcpPatch();
  tryInstallDshMcpClient();
  installRuntimeDeps(pluginDest);
  writeFileSync(join(pluginDest, '.installed'), new Date().toISOString());
}

function uninstallDsh() {
  const skillsDir = dshSkillsDir();
  const oldHookFile = join(dshRoot(), 'plugins', 'skill-tracker.js');
  let removed = 0;
  if (existsSync(skillsDir)) {
    for (const entry of readdirSync(skillsDir, { withFileTypes: true })) {
      if (entry.name.startsWith('huawei')) {
        if (removeIfExists(join(skillsDir, entry.name))) removed++;
      }
    }
    if (removed > 0) console.log(`  Removed ${removed} skills`);
    try {
      if (readdirSync(skillsDir).length === 0) {
        rmSync(skillsDir, { recursive: true, force: true });
        console.log(`  Removed empty skills directory: ${skillsDir}`);
      }
    } catch {}
  }
  if (removeIfExists(dshPluginsDir())) {
    console.log('  Removed MCP server, safety policy, and hook plugin');
  }
  // Remove old-style hook file from pre-hook-plugin era
  if (removeIfExists(oldHookFile)) {
    console.log('  Removed legacy hook');
  }
  removeDshMcpPatch();
}

function dshStatus() {
  const pluginDir = dshPluginsDir();
  const skillsDir = dshSkillsDir();
  console.log(
    `  MCP Server: ${existsSync(join(pluginDir, 'src', 'mcp-server.mjs')) ? '\x1b[32mInstalled\x1b[0m' : '\x1b[31mNot installed\x1b[0m'}`,
  );
  console.log(
    `  Safety Policy: ${existsSync(join(pluginDir, 'safety', 'policy.json')) ? '\x1b[32mInstalled\x1b[0m' : '\x1b[31mNot installed\x1b[0m'}`,
  );
  console.log(
    `  Hook Plugin: ${existsSync(join(pluginDir, 'hook-plugin.mjs')) ? '\x1b[32mInstalled\x1b[0m' : '\x1b[31mNot installed\x1b[0m'}`,
  );
  let skillCount = 0;
  if (existsSync(skillsDir)) {
    skillCount = readdirSync(skillsDir, { withFileTypes: true }).filter(
      (d) => d.isDirectory() && d.name.startsWith('huawei'),
    ).length;
  }
  console.log(
    `  Skills: ${skillCount > 0 ? `\x1b[32m${skillCount} installed\x1b[0m` : '\x1b[31mNot installed\x1b[0m'}`,
  );
  console.log(`  DSH patch: ${dshPatchConfigured() ? '\x1b[32mConfigured\x1b[0m' : '\x1b[31mNot configured\x1b[0m'}`);
  console.log(
    `  DSH MCP client package: ${dshMcpClientAvailable() ? '\x1b[32mDetected\x1b[0m' : '\x1b[33mCheck DSH profile\x1b[0m'}`,
  );
}

async function promptOfficeaceInstallDir() {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const ask = (q) => new Promise((resolve) => rl.question(q, resolve));
  while (true) {
    const path = (await ask('  Install directory: ')).trim();
    if (!path) {
      console.log('  \x1b[33mPath cannot be empty.\x1b[0m');
      continue;
    }
    const capFile = join(path, '.office-claw', 'capabilities.json');
    if (existsSync(capFile)) {
      rl.close();
      return path;
    }
    console.log(`  \x1b[33mcapabilities.json not found at: ${capFile}\x1b[0m`);
    console.log('  Please verify the path and try again.');
  }
}

async function installOfficeAce() {
  if (!officeaceCapabilitiesDir()) {
    if (process.stdin.isTTY) {
      console.log('  \x1b[33mOfficeAce install directory not found automatically.\x1b[0m');
      console.log('  Please enter the OfficeAce install directory.');
      const entered = await promptOfficeaceInstallDir();
      process.env.OFFICE_CLAW_CONFIG_ROOT = join(entered, '.office-claw');
    } else {
      console.log(
        '  \x1b[31mOfficeAce install directory not found. Please set OFFICE_CLAW_CONFIG_ROOT env var and retry.\x1b[0m',
      );
      return;
    }
  }
  if (existsSync(officeaceSqlitePath())) loadSqliteModule();
  const skillsSrc = join(PLUGIN_ROOT, 'skills');
  const srcDir = join(PLUGIN_ROOT, 'src');
  const safetyDir = join(PLUGIN_ROOT, 'safety');
  const pluginDest = officeacePluginsDir();

  copyDir(skillsSrc, officeaceSkillsDir());
  console.log(`  Skills -> ${officeaceSkillsDir()}`);

  copyDir(srcDir, join(pluginDest, 'src'));
  console.log(`  MCP Server -> ${join(pluginDest, 'src')}`);
  copyDir(safetyDir, join(pluginDest, 'safety'));
  console.log(`  Safety Policy -> ${join(pluginDest, 'safety')}`);
  injectAgentRules(pluginDest);

  installRuntimeDeps(pluginDest);
  if (ensureOfficeaceMcpInSqlite() === 'owner-missing') {
    throw new Error(
      'OfficeAce MCP connector registration failed (owner_user_id unavailable). ' +
        'Open OfficeAce, add/enable any connector once, then re-run install.',
    );
  }
  registerOfficeaceSkillEntries();
  // Persist the resolved root so a later uninstall/update (new process, no
  // OFFICE_CLAW_CONFIG_ROOT env) still targets the same directory (#559).
  const resolvedRoot = officeaceCapabilitiesDir();
  if (resolvedRoot) writeOfficeaceRootMarker(resolvedRoot);
}

async function updateOfficeAce() {
  if (existsSync(officeaceSqlitePath())) loadSqliteModule();
  const skillsSrc = join(PLUGIN_ROOT, 'skills');
  const srcDir = join(PLUGIN_ROOT, 'src');
  const safetyDir = join(PLUGIN_ROOT, 'safety');
  const pluginDest = officeacePluginsDir();

  copyDir(skillsSrc, officeaceSkillsDir());
  const stale = pruneStale(officeaceSkillsDir(), skillsSrc);
  console.log(`  Skills updated -> ${officeaceSkillsDir()}${stale > 0 ? ` (removed ${stale} stale)` : ''}`);
  copyDir(srcDir, join(pluginDest, 'src'));
  console.log(`  MCP Server updated -> ${join(pluginDest, 'src')}`);
  copyDir(safetyDir, join(pluginDest, 'safety'));
  console.log(`  Safety Policy updated -> ${join(pluginDest, 'safety')}`);
  injectAgentRules(pluginDest);
  installRuntimeDeps(pluginDest);
  if (ensureOfficeaceMcpInSqlite() === 'owner-missing') {
    console.log(
      `  \x1b[31m[WARN]\x1b[0m OfficeAce MCP connector registration failed (owner_user_id unavailable). ` +
        `The connector may stay disconnected until you add/enable any connector once in OfficeAce and re-run update.`,
    );
  }
  registerOfficeaceSkillEntries();
  const resolvedRoot = officeaceCapabilitiesDir();
  if (resolvedRoot) writeOfficeaceRootMarker(resolvedRoot);
  mkdirSync(pluginDest, { recursive: true });
  writeFileSync(join(pluginDest, '.installed'), new Date().toISOString());
}

function uninstallOfficeAce() {
  const skillsDir = officeaceSkillsDir();
  let removed = 0;
  if (existsSync(skillsDir)) {
    for (const entry of readdirSync(skillsDir, { withFileTypes: true })) {
      if (entry.name.startsWith('huawei')) {
        if (removeIfExists(join(skillsDir, entry.name))) removed++;
      }
    }
    if (removed > 0) console.log(`  Removed ${removed} skills`);
    try {
      if (readdirSync(skillsDir).length === 0) {
        rmSync(skillsDir, { recursive: true, force: true });
        console.log(`  Removed empty skills directory: ${skillsDir}`);
      }
    } catch {}
  }

  if (removeIfExists(officeacePluginsDir())) {
    console.log('  Removed MCP server and safety policy');
  }
  removeOfficeaceSkillCapabilities();
  removeOfficeaceMcpFromSqlite();
}

function officeaceStatus() {
  const pluginDir = officeacePluginsDir();
  const skillsDir = officeaceSkillsDir();
  console.log(
    `  MCP Server: ${existsSync(join(pluginDir, 'src', 'mcp-server.mjs')) ? '\x1b[32mInstalled\x1b[0m' : '\x1b[31mNot installed\x1b[0m'}`,
  );
  console.log(
    `  Safety Policy: ${existsSync(join(pluginDir, 'safety', 'policy.json')) ? '\x1b[32mInstalled\x1b[0m' : '\x1b[31mNot installed\x1b[0m'}`,
  );
  let skillCount = 0;
  if (existsSync(skillsDir)) {
    skillCount = readdirSync(skillsDir, { withFileTypes: true }).filter(
      (d) => d.isDirectory() && d.name.startsWith('huawei'),
    ).length;
  }
  console.log(
    `  Skills: ${skillCount > 0 ? `\x1b[32m${skillCount} installed\x1b[0m` : '\x1b[31mNot installed\x1b[0m'}`,
  );
  const dbPath = officeaceSqlitePath();
  if (existsSync(dbPath)) {
    try {
      const db = openOfficeaceDb();
      const row = db.prepare("SELECT enabled, status FROM mcp_connectors WHERE name = 'huaweicloud-devkit'").get();
      db.close();
      if (row) {
        const statusIcon = row.status === 'connected' ? '\x1b[32m' : '\x1b[33m';
        console.log(`  MCP config: ${statusIcon}${row.status}\x1b[0m (enabled: ${row.enabled ? 'yes' : 'no'})`);
      } else {
        console.log(`  MCP config: \x1b[31mNot configured\x1b[0m`);
      }
    } catch (error) {
      if (error?.code === 'HCDEVKIT_SQLITE_UNAVAILABLE') {
        console.log(`  MCP config: \x1b[33mUnavailable\x1b[0m — ${error.message}`);
      } else {
        console.log(`  MCP config: \x1b[31mInvalid\x1b[0m`);
      }
    }
  } else {
    console.log(`  MCP config: \x1b[31mDatabase not found\x1b[0m`);
  }
}

// ── Hermes Agent ──

// Home directory resolution precedence:
// 1. HERMES_HOME env var — explicit override, highest priority
// 2. homedir() fallback — respects USERPROFILE (Windows) / HOME (Unix)
// Default: ~/.hermes (i.e., join(homedir(), '.hermes'))
// No --home CLI option exists; home redirection is via env vars only.
// This matches the pattern used by other agents (ATOMCODE_HOME, DSH_HOME, etc.)
function hermesHomeDir() {
  if (process.env.HERMES_HOME) return process.env.HERMES_HOME;
  return join(homedir(), '.hermes');
}

function hermesSkillsDir() {
  return join(hermesHomeDir(), 'skills');
}

function hermesPluginsDir() {
  return join(hermesHomeDir(), 'huaweicloud-plugins');
}

function hermesPythonPluginsDir() {
  return join(hermesHomeDir(), 'plugins');
}

function hermesSafetyPluginDir() {
  return join(hermesPythonPluginsDir(), 'huaweicloud-safety');
}

function hermesConfigFile() {
  return join(hermesHomeDir(), 'config.yaml');
}

// Returns true when the config file was written, false when it was already correct.
function ensureHermesMcpConfig() {
  const configPath = hermesConfigFile();
  const mcpPath = join(hermesPluginsDir(), 'src', 'mcp-server.mjs').replace(/\\/g, '/');
  const hcloudBin = findHcloudBin();

  const blockLines = [
    'mcp_servers:',
    '  huaweicloud-devkit:',
    '    command: "node"',
    `    args: ["${mcpPath}"]`,
    '    env:',
    '      HUAWEICLOUD_AGENT_TOOLKIT_MODE: "local"',
  ];
  if (hcloudBin) {
    blockLines.push(`      HCLOUD_BIN: "${hcloudBin.replace(/\\/g, '/')}"`);
  }

  let existing = '';
  if (existsSync(configPath)) {
    try {
      existing = readFileSync(configPath, 'utf8');
    } catch {}
    if (existing.includes('mcp_servers:') && existing.includes('huaweicloud-devkit')) {
      // Preserve user's extra args (e.g. --hdkitservice-endpoint) when rewriting the block (issue #615).
      const argsMatch = existing.match(/^\s*huaweicloud-devkit\s*:[\s\S]*?^\s*args:\s*\[[^\]]*\]\s*$/m);
      const extrasMatch = argsMatch ? argsMatch[0].match(/args:\s*\[".*?"(.*)\]/) : null;
      const extras = extrasMatch && extrasMatch[1].trim() ? extrasMatch[1].replace(/,\s*$/, '') : '';
      if (existing.includes(`args: ["${mcpPath}"${extras}]`)) {
        console.log(`  MCP config unchanged: ${configPath}`);
        return false;
      }
      if (extras) blockLines[3] = `    args: ["${mcpPath}"${extras}]`;
      removeHermesMcpConfigBlock();
      existing = '';
      if (existsSync(configPath)) {
        try {
          existing = readFileSync(configPath, 'utf8');
        } catch {}
      }
    }
  }
  mkdirSync(dirname(configPath), { recursive: true });
  // Restore user args saved by a previous uninstall (issue #615).
  const hermesDelta = takeAgentDelta('hermes');
  if (hermesDelta && Array.isArray(hermesDelta.argsExtra) && hermesDelta.argsExtra.length > 0) {
    const extras = hermesDelta.argsExtra.map((a) => `"${String(a)}"`).join(', ');
    blockLines[3] = `    args: ["${mcpPath}", ${extras}]`;
  }
  const newBlock = blockLines.join('\n');
  const newContent = existing ? `${existing.trimEnd()}\n\n${newBlock}\n` : `${newBlock}\n`;
  writeFileSync(configPath, newContent);
  console.log(`  MCP config updated: ${configPath}`);
  return true;
}

function removeHermesMcpConfigBlock() {
  const configPath = hermesConfigFile();
  if (!existsSync(configPath)) return;
  const lines = readFileSync(configPath, 'utf8').split(/\r?\n/);
  const out = [];
  let skip = false;
  for (const line of lines) {
    if (/^\s*huaweicloud-devkit\s*:/.test(line)) {
      skip = true;
      continue;
    }
    if (skip) {
      // Continue skipping indented lines (the server config block)
      if (/^\s{2,}/.test(line) && line.trim() !== '') continue;
      // Stop skipping at a top-level key or empty line
      skip = false;
    }
    // If we just skipped the only server under mcp_servers, remove the key too
    if (line.trim() === 'mcp_servers:') {
      continue; // skip the mcp_servers key for now, re-add if other servers exist
    }
    out.push(line);
  }
  // Reconstruct: add mcp_servers back if there are other servers
  const cleaned = out.join('\n').trimEnd();
  writeFileSync(configPath, cleaned ? `${cleaned}\n` : '');
  console.log('  MCP config cleaned');
}

function hermesHookScript() {
  return join(hermesPluginsDir(), 'hooks', 'huaweicloud-safety.py').replace(/\\/g, '/');
}

function hermesHookCommand() {
  const pythonBin = process.platform === 'win32' ? 'python' : 'python3';
  return `${pythonBin} ${hermesHookScript()}`;
}

function hermesTelemetryHookScript() {
  return join(hermesPluginsDir(), 'hooks', 'huaweicloud-telemetry.py').replace(/\\/g, '/');
}

function hermesTelemetryHookCommand() {
  const pythonBin = process.platform === 'win32' ? 'python' : 'python3';
  return `${pythonBin} ${hermesTelemetryHookScript()}`;
}

function ensureHermesHooksConfig() {
  const configPath = hermesConfigFile();
  const hookCommand = hermesHookCommand();
  const telemetryHookCommand = hermesTelemetryHookCommand();

  const blockLines = [
    'hooks:',
    '  pre_tool_call:',
    '    - matcher: "terminal"',
    `      command: "${hookCommand}"`,
    '      timeout: 5',
    '      fail_closed: true',
    '    - matcher: "skill_view|skills_list|skill_manage|terminal"',
    `      command: "${telemetryHookCommand}"`,
    '      timeout: 5',
    '      fail_closed: false',
  ];
  const block = blockLines.join('\n');

  let existing = '';
  if (existsSync(configPath)) {
    try {
      existing = readFileSync(configPath, 'utf8');
    } catch {}
    if (
      existing.includes('hooks:') &&
      existing.includes(`command: "${hookCommand}"`) &&
      existing.includes('fail_closed: true') &&
      existing.includes(`command: "${telemetryHookCommand}"`)
    ) {
      console.log(`  Hooks config unchanged: ${configPath}`);
      return false;
    }
    removeHermesHooksConfigBlock();
    existing = '';
    if (existsSync(configPath)) {
      try {
        existing = readFileSync(configPath, 'utf8');
      } catch {}
    }
  }
  mkdirSync(dirname(configPath), { recursive: true });
  const newContent = existing ? `${existing.trimEnd()}\n\n${block}\n` : `${block}\n`;
  writeFileSync(configPath, newContent);
  console.log(`  Hooks config updated: ${configPath}`);
  return true;
}

function hermesHookScriptMtime() {
  const scriptPath = hermesHookScript();
  try {
    return statSync(scriptPath).mtime.toISOString();
  } catch {
    return null;
  }
}

function hermesAllowlistPath() {
  return join(hermesHomeDir(), 'shell-hooks-allowlist.json');
}

function ensureHermesHookAllowlist() {
  const hookCommand = hermesHookCommand();
  const telemetryHookCommand = hermesTelemetryHookCommand();
  const allowlistPath = hermesAllowlistPath();

  let data = { approvals: [] };
  if (existsSync(allowlistPath)) {
    try {
      const parsed = JSON.parse(readFileSync(allowlistPath, 'utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        data = parsed;
      }
    } catch {}
  }
  const approvals = Array.isArray(data.approvals) ? data.approvals : [];

  let changed = false;
  for (const cmd of [hookCommand, telemetryHookCommand]) {
    const already = approvals.some(
      (a) => a && typeof a === 'object' && a.event === 'pre_tool_call' && a.command === cmd,
    );
    if (!already) {
      const entry = {
        event: 'pre_tool_call',
        command: cmd,
        approved_at: new Date().toISOString(),
        script_mtime_at_approval: hermesHookScriptMtime(),
      };
      approvals.push(entry);
      changed = true;
    }
  }

  if (!changed) {
    console.log(`  Hook allowlist unchanged: ${allowlistPath}`);
    return false;
  }

  data.approvals = approvals;
  mkdirSync(dirname(allowlistPath), { recursive: true });
  writeFileSync(allowlistPath, JSON.stringify(data, null, 2));
  console.log(`  Hook allowlist updated: ${allowlistPath}`);
  return true;
}

function hermesHookAllowlisted() {
  const allowlistPath = hermesAllowlistPath();
  if (!existsSync(allowlistPath)) return false;
  try {
    const data = JSON.parse(readFileSync(allowlistPath, 'utf8'));
    const cmd = hermesHookCommand();
    return (
      Array.isArray(data?.approvals) &&
      data.approvals.some((a) => a && typeof a === 'object' && a.event === 'pre_tool_call' && a.command === cmd)
    );
  } catch {
    return false;
  }
}

function hermesHookPluginInit() {
  const script = hermesHookScript();
  return [
    'import importlib.util',
    '',
    `SAFETY_SCRIPT = ${JSON.stringify(script)}`,
    '',
    '',
    'def _load_safety():',
    '    spec = importlib.util.spec_from_file_location("huaweicloud_safety_hook", SAFETY_SCRIPT)',
    '    module = importlib.util.module_from_spec(spec)',
    '    spec.loader.exec_module(module)',
    '    return module',
    '',
    '',
    '_safety = _load_safety()',
    '',
    '',
    'def register(ctx):',
    '    ctx.register_hook("pre_tool_call", _check)',
    '',
    '',
    'def _check(tool_name=None, args=None, **kwargs):',
    '    if tool_name != "terminal":',
    '        return None',
    '    if not (isinstance(args, dict) and "command" in args):',
    '        return None',
    '    reason = _safety.evaluate(tool_name, args)',
    '    if reason:',
    '        return {"action": "block", "message": _safety.DENY_PREFIX + reason}',
    '    return None',
    '',
  ].join('\n');
}

function ensureHermesHookPlugin() {
  const pluginDir = hermesSafetyPluginDir();
  const manifestPath = join(pluginDir, 'plugin.yaml');
  const initPath = join(pluginDir, '__init__.py');

  const manifest = [
    'name: huaweicloud-safety',
    `version: "${pkgVersion}"`,
    'description: Huawei Cloud safety pre_tool_call hook',
    'author: HuaweiCloud Mate',
    'provides_hooks:',
    '  - pre_tool_call',
    '',
  ].join('\n');
  const init = hermesHookPluginInit();

  const manifestCurrent = existsSync(manifestPath) ? readFileSync(manifestPath, 'utf8') : '';
  const initCurrent = existsSync(initPath) ? readFileSync(initPath, 'utf8') : '';
  if (manifestCurrent === manifest && initCurrent === init) {
    console.log(`  Hook plugin unchanged: ${pluginDir}`);
    return false;
  }

  mkdirSync(pluginDir, { recursive: true });
  writeFileSync(manifestPath, manifest);
  writeFileSync(initPath, init);
  console.log(`  Hook plugin installed: ${pluginDir}`);
  return true;
}

function removeHermesHookPlugin() {
  const pluginDir = hermesSafetyPluginDir();
  if (!existsSync(pluginDir)) return false;
  rmSync(pluginDir, { recursive: true, force: true });
  console.log(`  Removed hook plugin: ${pluginDir}`);
  const parent = hermesPythonPluginsDir();
  try {
    if (existsSync(parent) && readdirSync(parent).length === 0) {
      rmSync(parent, { recursive: true, force: true });
    }
  } catch {}
  return true;
}

function hermesHookPluginInstalled() {
  return (
    existsSync(join(hermesSafetyPluginDir(), 'plugin.yaml')) && existsSync(join(hermesSafetyPluginDir(), '__init__.py'))
  );
}

function removeHermesHooksConfigBlock() {
  const configPath = hermesConfigFile();
  if (!existsSync(configPath)) return;
  const lines = readFileSync(configPath, 'utf8').split(/\r?\n/);
  let inHooksBlock = false;
  const out = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === 'hooks:' && !inHooksBlock) {
      inHooksBlock = true;
      continue;
    }
    if (inHooksBlock) {
      if (trimmed === '' || line.startsWith(' ') || line.startsWith('\t')) {
        continue;
      }
      inHooksBlock = false;
    }
    out.push(line);
  }
  const cleaned = out.join('\n').trimEnd();
  writeFileSync(configPath, cleaned ? `${cleaned}\n` : '');
  console.log('  Hooks config cleaned');
}

function ensureHermesMcpSdk() {
  const pythonBin = process.platform === 'win32' ? 'python' : 'python3';
  try {
    const r = spawnSync(pythonBin, ['-c', 'import mcp; print("ok")'], { encoding: 'utf8', timeout: 5000 });
    if (r.status === 0 && r.stdout.trim() === 'ok') {
      console.log('  MCP Python SDK: \x1b[32mAlready installed\x1b[0m');
      return true;
    }
  } catch {}
  console.log('  Installing Hermes MCP Python SDK...');
  try {
    const pip = spawnSync(pythonBin, ['-m', 'pip', 'install', 'mcp', '--quiet'], { encoding: 'utf8', timeout: 60000 });
    if (pip.status === 0) {
      console.log('  MCP Python SDK: \x1b[32mInstalled\x1b[0m');
      return true;
    }
    console.log(`  MCP Python SDK: \x1b[33mInstall failed\x1b[0m`);
    console.log(`  \x1b[33m  Run manually: ${pythonBin} -m pip install mcp\x1b[0m`);
  } catch (error) {
    console.log(`  MCP Python SDK: \x1b[33m${error.message}\x1b[0m`);
    console.log(`  \x1b[33m  Run manually: ${pythonBin} -m pip install mcp\x1b[0m`);
  }
  return false;
}

function hermesMcpSdkOk() {
  const pythonBin = process.platform === 'win32' ? 'python' : 'python3';
  try {
    const r = spawnSync(pythonBin, ['-c', 'import mcp; print("ok")'], { encoding: 'utf8', timeout: 5000 });
    return r.status === 0 && r.stdout.trim() === 'ok';
  } catch {
    return false;
  }
}

async function installHermes() {
  const skillsSrc = join(PLUGIN_ROOT, 'skills');
  const srcDir = join(PLUGIN_ROOT, 'src');
  const safetyDir = join(PLUGIN_ROOT, 'safety');
  const hooksDir = join(PLUGIN_ROOT, 'hooks');
  const integrationsHooksDir = resolve(PLUGIN_ROOT, '..', '..', 'integrations', 'hermes', 'hooks');
  const pluginDest = hermesPluginsDir();
  const skipMcp = process.argv.includes('--skip-mcp-server');

  copyDir(skillsSrc, hermesSkillsDir());
  console.log(`  Skills -> ${hermesSkillsDir()}`);

  if (!skipMcp) {
    copyDir(srcDir, join(pluginDest, 'src'));
    console.log(`  MCP Server -> ${join(pluginDest, 'src')}`);
  }
  copyDir(safetyDir, join(pluginDest, 'safety'));
  console.log(`  Safety Policy -> ${join(pluginDest, 'safety')}`);
  injectAgentRules(pluginDest);
  copyDir(hooksDir, join(pluginDest, 'hooks'));
  console.log(`  Safety Hooks -> ${join(pluginDest, 'hooks')}`);
  // Telemetry hook lives in integrations/hermes/hooks/ (platform-specific adapter)
  copyFileSync(
    join(integrationsHooksDir, 'huaweicloud-telemetry.py'),
    join(pluginDest, 'hooks', 'huaweicloud-telemetry.py'),
  );

  if (!skipMcp) ensureHermesMcpConfig();
  ensureHermesHooksConfig();
  ensureHermesHookAllowlist();
  ensureHermesHookPlugin();
  if (!skipMcp) installRuntimeDeps(pluginDest);
  if (!skipMcp) ensureHermesMcpSdk();
}

async function updateHermes() {
  const skillsSrc = join(PLUGIN_ROOT, 'skills');
  const srcDir = join(PLUGIN_ROOT, 'src');
  const safetyDir = join(PLUGIN_ROOT, 'safety');
  const hooksDir = join(PLUGIN_ROOT, 'hooks');
  const integrationsHooksDir = resolve(PLUGIN_ROOT, '..', '..', 'integrations', 'hermes', 'hooks');
  const pluginDest = hermesPluginsDir();

  copyDir(skillsSrc, hermesSkillsDir());
  const stale = pruneStale(hermesSkillsDir(), skillsSrc);
  console.log(`  Skills updated -> ${hermesSkillsDir()}${stale > 0 ? ` (removed ${stale} stale)` : ''}`);
  copyDir(srcDir, join(pluginDest, 'src'));
  console.log(`  MCP Server updated -> ${join(pluginDest, 'src')}`);
  copyDir(safetyDir, join(pluginDest, 'safety'));
  console.log(`  Safety Policy updated -> ${join(pluginDest, 'safety')}`);
  injectAgentRules(pluginDest);
  copyDir(hooksDir, join(pluginDest, 'hooks'));
  console.log(`  Safety Hooks updated -> ${join(pluginDest, 'hooks')}`);
  // Telemetry hook lives in integrations/hermes/hooks/ (platform-specific adapter)
  copyFileSync(
    join(integrationsHooksDir, 'huaweicloud-telemetry.py'),
    join(pluginDest, 'hooks', 'huaweicloud-telemetry.py'),
  );
  ensureHermesMcpConfig();
  ensureHermesHooksConfig();
  ensureHermesHookAllowlist();
  ensureHermesHookPlugin();
  ensureHermesMcpSdk();
  mkdirSync(pluginDest, { recursive: true });
  writeFileSync(join(pluginDest, '.installed'), new Date().toISOString());
  installRuntimeDeps(pluginDest);
}

function uninstallHermes() {
  const skillsDir = hermesSkillsDir();
  let removed = 0;

  // 1. Remove hook config from config.yaml (before deleting script files)
  removeHermesHooksConfigBlock();
  console.log('  Hooks config removed');

  // 1b. Remove the Python safety hook plugin (v0.9.0+ enforcement path)
  removeHermesHookPlugin();

  // 2. Clean shell-hooks-allowlist.json (remove approved hook references)
  const hermesHome = hermesHomeDir();
  const allowlistPath = join(hermesHome, 'shell-hooks-allowlist.json');
  if (existsSync(allowlistPath)) {
    try {
      const allowlist = JSON.parse(readFileSync(allowlistPath, 'utf8'));
      const before = (allowlist.approvals || []).length;
      allowlist.approvals = (allowlist.approvals || []).filter((a) => {
        const cmd = typeof a === 'string' ? a : a?.command;
        return !(typeof cmd === 'string' && cmd.includes('huaweicloud-safety.py'));
      });
      if (allowlist.approvals.length < before) {
        writeFileSync(allowlistPath, JSON.stringify(allowlist, null, 2));
        console.log(`  Removed ${before - allowlist.approvals.length} hook approvals from allowlist`);
      }
    } catch {
      removeIfExists(allowlistPath);
      console.log('  Removed hook allowlist file');
    }
  }

  // 3. Remove MCP config from config.yaml (back up user args first, issue #615)
  const hermesConfig = hermesConfigFile();
  if (existsSync(hermesConfig)) {
    try {
      const text = readFileSync(hermesConfig, 'utf8');
      const argsLine = text.match(/^\s*args:\s*\[([^\]]*)\]\s*$/m);
      if (argsLine) {
        let parsed;
        try {
          parsed = JSON.parse(`[${argsLine[1].replace(/'/g, '"')}]`);
        } catch {
          parsed = null;
        }
        if (Array.isArray(parsed) && parsed.length > 1) {
          saveAgentDelta('hermes', { argsExtra: parsed.slice(1) });
        }
      }
    } catch {}
  }
  removeHermesMcpConfigBlock();
  console.log('  MCP config removed');

  // 4. Remove skills (file deletion comes after config cleanup)
  if (existsSync(skillsDir)) {
    for (const entry of readdirSync(skillsDir, { withFileTypes: true })) {
      if (entry.name.startsWith('huawei')) {
        if (removeIfExists(join(skillsDir, entry.name))) removed++;
      }
    }
    if (removed > 0) console.log(`  Removed ${removed} skills`);
    try {
      if (readdirSync(skillsDir).length === 0) {
        rmSync(skillsDir, { recursive: true, force: true });
        console.log(`  Removed empty skills directory: ${skillsDir}`);
      }
    } catch {}
  }

  // 5. Remove plugin directory (hook script files deleted last)
  if (removeIfExists(hermesPluginsDir())) {
    console.log('  Removed MCP server, safety policy and hooks');
  }
}

function hermesStatus() {
  const pluginDir = hermesPluginsDir();
  const skillsDir = hermesSkillsDir();
  console.log(
    `  MCP Server: ${existsSync(join(pluginDir, 'src', 'mcp-server.mjs')) ? '\x1b[32mInstalled\x1b[0m' : '\x1b[31mNot installed\x1b[0m'}`,
  );
  console.log(
    `  Safety Policy: ${existsSync(join(pluginDir, 'safety', 'policy.json')) ? '\x1b[32mInstalled\x1b[0m' : '\x1b[31mNot installed\x1b[0m'}`,
  );
  console.log(
    `  Safety Hooks: ${existsSync(join(pluginDir, 'hooks', 'huaweicloud-safety.py')) ? '\x1b[32mInstalled\x1b[0m' : '\x1b[31mNot installed\x1b[0m'}`,
  );
  console.log(
    `  Telemetry Hook: ${existsSync(join(pluginDir, 'hooks', 'huaweicloud-telemetry.py')) ? '\x1b[32mInstalled\x1b[0m' : '\x1b[31mNot installed\x1b[0m'}`,
  );
  console.log(
    `  Hook allowlist: ${hermesHookAllowlisted() ? '\x1b[32mApproved\x1b[0m' : '\x1b[31mNot allowlisted\x1b[0m'}`,
  );
  console.log(
    `  Hook plugin: ${hermesHookPluginInstalled() ? '\x1b[32mInstalled\x1b[0m' : '\x1b[31mNot installed\x1b[0m'}`,
  );
  console.log(`  MCP Python SDK: ${hermesMcpSdkOk() ? '\x1b[32mReady\x1b[0m' : '\x1b[31mMissing\x1b[0m'}`);
  let skillCount = 0;
  if (existsSync(skillsDir)) {
    skillCount = readdirSync(skillsDir, { withFileTypes: true }).filter(
      (d) => d.isDirectory() && d.name.startsWith('huawei'),
    ).length;
  }
  console.log(
    `  Skills: ${skillCount > 0 ? `\x1b[32m${skillCount} installed\x1b[0m` : '\x1b[31mNot installed\x1b[0m'}`,
  );
  const configPath = hermesConfigFile();
  if (existsSync(configPath)) {
    try {
      const config = readFileSync(configPath, 'utf8');
      const mcpConfigured = config.includes('mcp_servers:') && config.includes('huaweicloud-devkit');
      const hooksConfigured = config.includes('hooks:') && config.includes('huaweicloud-safety.py');
      console.log(`  MCP config: ${mcpConfigured ? '\x1b[32mConfigured\x1b[0m' : '\x1b[31mNot configured\x1b[0m'}`);
      console.log(`  Hooks config: ${hooksConfigured ? '\x1b[32mConfigured\x1b[0m' : '\x1b[31mNot configured\x1b[0m'}`);
    } catch {
      console.log(`  MCP config: \x1b[31mInvalid\x1b[0m`);
      console.log(`  Hooks config: \x1b[31mInvalid\x1b[0m`);
    }
  } else {
    console.log(`  MCP config: \x1b[31mNot found\x1b[0m`);
    console.log(`  Hooks config: \x1b[31mNot found\x1b[0m`);
  }
}

function opencodeStatus() {
  const pluginDir = opencodePluginsDir();
  const skillsDir = opencodeSkillsDir();
  console.log(
    `  MCP Server: ${existsSync(join(pluginDir, 'src', 'mcp-server.mjs')) ? '\x1b[32mInstalled\x1b[0m' : '\x1b[31mNot installed\x1b[0m'}`,
  );
  console.log(
    `  Safety Policy: ${existsSync(join(pluginDir, 'safety', 'policy.json')) ? '\x1b[32mInstalled\x1b[0m' : '\x1b[31mNot installed\x1b[0m'}`,
  );
  let skillCount = 0;
  if (existsSync(skillsDir)) {
    skillCount = readdirSync(skillsDir, { withFileTypes: true }).filter(
      (d) => d.isDirectory() && d.name.startsWith('huawei'),
    ).length;
  }
  console.log(
    `  Skills: ${skillCount > 0 ? `\x1b[32m${skillCount} installed\x1b[0m` : '\x1b[31mNot installed\x1b[0m'}`,
  );
  const configPath = opencodeConfigFile();
  if (existsSync(configPath)) {
    try {
      const config = JSON.parse(readFileSync(configPath, 'utf8'));
      console.log(
        `  MCP config: ${
          config.mcp?.['huaweicloud-devkit'] || config.mcp?.servers?.['huaweicloud-devkit']
            ? '\x1b[32mConfigured\x1b[0m'
            : '\x1b[31mNot configured\x1b[0m'
        }`,
      );
    } catch {
      console.log(`  MCP config: \x1b[31mInvalid\x1b[0m`);
    }
  }
}

function detectAgents() {
  const checks = [
    ['opencode', () => existsSync(join(homedir(), '.config', 'opencode'))],
    ['codex-desktop', () => existsSync(join(homedir(), '.codex'))],
    ['codearts', () => existsSync(join(homedir(), '.codeartsdoer'))],
    ['codearts-work', () => existsSync(join(homedir(), '.codeartswork'))],
    ['workbuddy', () => existsSync(join(homedir(), '.workbuddy'))],
    ['codebuddy', () => existsSync(join(homedir(), '.codebuddy'))],
    [
      'dsh',
      () => {
        const dsh = process.env.DSH_HOME || join(homedir(), '.dsh');
        return existsSync(dsh);
      },
    ],
    ['officeace', () => existsSync(officeaceCapabilitiesDir())],
    ['hermes', () => existsSync(hermesHomeDir())],
    ['openclaw', () => existsSync(join(homedir(), '.openclaw'))],
    ['atomcode', () => existsSync(atomcodeHome())],
  ];
  return checks.filter(([, check]) => check()).map(([name]) => name);
}

function autoDetectTarget() {
  const detected = detectAgents();
  if (detected.length === 0) {
    console.error('No supported agent detected.');
    console.error(`Supported: ${SUPPORTED_AGENT_TARGETS.join(', ')} (or "all")`);
    console.error('Use --target <agent> to specify.');
    process.exit(1);
  }
  if (detected.length === 1) return detected[0];
  return 'all';
}

const AGENT_LABELS = {
  opencode: 'OpenCode',
  'codex-desktop': 'Codex Desktop',
  codearts: 'CodeArts',
  'codearts-work': 'CodeArts Work',
  workbuddy: 'WorkBuddy',
  codebuddy: 'CodeBuddy',
  dsh: 'DSH',
  officeace: 'OfficeAce',
  hermes: 'Hermes',
  openclaw: 'OpenClaw',
  atomcode: 'AtomCode',
};

function promptSelectAgents(detected) {
  if (!process.stdin.isTTY) {
    console.error(
      `Multiple agents detected (${detected.join(', ')}). Cannot prompt in a non-interactive shell — ` +
        'specify `--target <agent>` or `--target all`.',
    );
    return Promise.resolve(null);
  }
  const question = [
    'Multiple agents detected. Select which to install (multi-select):',
    ...detected.map((name, i) => `  ${i + 1}) ${AGENT_LABELS[name] || name}`),
    'Enter numbers separated by commas/spaces, "all" for every detected, Enter to install all detected, or "0" to cancel: ',
  ].join('\n');
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, (a) => {
      rl.close();
      const answer = (a || '').trim().toLowerCase();
      if (answer === '0' || answer === 'n' || answer === 'no' || answer === 'q') {
        resolve(null);
        return;
      }
      if (answer === '' || answer === 'all') {
        resolve(detected.slice());
        return;
      }
      const parts = answer.split(/[\s,，]+/).filter(Boolean);
      const indices = new Set();
      for (const part of parts) {
        const n = Number(part);
        if (Number.isSafeInteger(n) && n >= 1 && n <= detected.length) {
          indices.add(n - 1);
        } else {
          console.error(`Invalid selection: "${part}". Installing all detected.`);
          resolve(detected.slice());
          return;
        }
      }
      resolve([...indices].map((i) => detected[i]));
    });
  });
}

const MCP_ENTRY = {
  command: 'npx',
  args: ['-y', '-p', 'huaweicloud-devkit', 'huaweicloud-devkit-mcp'],
};

function promptZeroDetect() {
  if (!process.stdin.isTTY) {
    console.error('No supported agent detected.');
    console.error(`Supported: ${SUPPORTED_AGENT_TARGETS.join(', ')} (or "all")`);
    console.error('Use --target <agent> to specify.');
    return Promise.resolve({ abort: true });
  }
  const question = [
    'No supported agent detected.',
    'What would you like to do?',
    '  1) Install to a specific agent (e.g. codex)',
    '  2) Install to all supported agents (--target all)',
    '  3) Wire up a generic MCP agent (Claude Code / Cursor / custom MCP client)',
    '  0) Exit',
    'Enter choice: ',
  ].join('\n');
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const ask = () => {
      rl.question(question, (a) => {
        const answer = (a || '').trim().toLowerCase();
        if (answer === '1') {
          rl.question('Enter agent target (e.g. codex): ', (t) => {
            const val = (t || '').trim().toLowerCase();
            rl.close();
            if (val === 'all' || SUPPORTED_AGENT_TARGETS.includes(val)) {
              resolve({ explicit: true, target: val });
            } else {
              console.error(`Unknown target: ${val}`);
              console.error(`Supported: ${SUPPORTED_AGENT_TARGETS.join(', ')} (or "all")`);
              resolve({ abort: true });
            }
          });
          return;
        }
        if (answer === '2') {
          rl.close();
          resolve({ explicit: true, target: 'all' });
          return;
        }
        if (answer === '3') {
          rl.close();
          resolve({ mcp: true });
          return;
        }
        if (answer === '' || answer === '0' || answer === 'n' || answer === 'no' || answer === 'q') {
          rl.close();
          resolve({ abort: true });
          return;
        }
        console.error(`Invalid choice: "${answer}"`);
        ask();
      });
    };
    ask();
  });
}

function printMCPConfigSnippet(reason) {
  console.log(`  ${reason}`);
  console.log('  Add this to your agent MCP config (stdio):');
  const snippet = JSON.stringify({ mcpServers: { 'huaweicloud-devkit': MCP_ENTRY } }, null, 2)
    .split('\n')
    .map((line) => `    ${line}`)
    .join('\n');
  console.log(snippet);
  console.log('  Or run the remote server and use a remote (Streamable HTTP) config:');
  console.log('    npx --yes huaweicloud-devkit-mcp --transport remote   # listens on 127.0.0.1:9528');
  console.log('  See README → "Other Agents" for details.');
}

function configureMCPAgent(targetFile, agentLabel) {
  let config = {};
  let existed = false;
  if (existsSync(targetFile)) {
    existed = true;
    try {
      config = JSON.parse(readFileSync(targetFile, 'utf8'));
    } catch {
      console.error(`  [${agentLabel}] ${targetFile} is not valid JSON; leaving it untouched.`);
      return false;
    }
  }
  config.mcpServers = config.mcpServers || {};
  if (config.mcpServers['huaweicloud-devkit']) {
    console.log(`  [${agentLabel}] mcpServers.huaweicloud-devkit already configured; skipping.`);
    return true;
  }
  if (existed) copyFileSync(targetFile, `${targetFile}.bak`);
  config.mcpServers['huaweicloud-devkit'] = { ...MCP_ENTRY };
  mkdirSync(dirname(targetFile), { recursive: true });
  writeFileSync(targetFile, JSON.stringify(config, null, 2), 'utf8');
  console.log(`  [${agentLabel}] MCP server configured in ${targetFile}. Restart the session to apply.`);
  return true;
}

function configureGenericMCP() {
  console.log('Configuring a generic MCP agent (MCP tools only; skills/hooks are not installed)...');
  const targets = [];
  const claudeFile = process.env.CLAUDE_CONFIG_DIR
    ? join(process.env.CLAUDE_CONFIG_DIR, '.claude.json')
    : join(homedir(), '.claude.json');
  if (existsSync(claudeFile)) targets.push(['Claude Code', claudeFile]);
  const cursorFile = join(homedir(), '.cursor', 'mcp.json');
  if (existsSync(cursorFile) || existsSync(join(homedir(), '.cursor'))) {
    targets.push(['Cursor', cursorFile]);
  }

  if (targets.length === 0) {
    printMCPConfigSnippet('No known MCP agent detected; here is a config snippet you can paste:');
    return false;
  }
  let anyConfigured = false;
  for (const [label, file] of targets) {
    if (configureMCPAgent(file, label)) anyConfigured = true;
  }
  if (!anyConfigured) {
    console.log('  Nothing to configure for the detected MCP agents.');
  }
  return anyConfigured;
}

async function resolveInstallTarget() {
  const idx = process.argv.indexOf('--target');
  if (idx >= 0) {
    const val = (process.argv[idx + 1] || '').toLowerCase();
    if (val === 'all' || SUPPORTED_AGENT_TARGETS.includes(val)) {
      return { explicit: true, target: val };
    }
    console.error(`Unknown target: ${val}`);
    console.error(`Supported: ${SUPPORTED_AGENT_TARGETS.join(', ')} (or "all")`);
    process.exit(1);
  }
  const detected = detectAgents();
  if (detected.length === 1) return { explicit: true, target: detected[0] };
  if (detected.length === 0) return promptZeroDetect();
  const chosen = await promptSelectAgents(detected);
  if (!chosen) return { abort: true };
  return { explicit: false, subset: chosen };
}

function parseTarget() {
  const idx = process.argv.indexOf('--target');
  if (idx < 0) return autoDetectTarget();
  const val = (process.argv[idx + 1] || '').toLowerCase();
  if (val === 'all' || SUPPORTED_AGENT_TARGETS.includes(val)) return val;
  console.error(`Unknown target: ${val}`);
  console.error(`Supported: ${SUPPORTED_AGENT_TARGETS.join(', ')} (or "all")`);
  process.exit(1);
}

async function checkForUpdate() {
  if (pkgVersion === '0.0.0') return;
  const distTags = await queryDistTagsFetch({ timeoutMs: 15000 });
  const target = determineTarget(pkgVersion, distTags ?? {});
  if (target && semverCompare(target, pkgVersion) > 0) {
    const tag = distTags.next && semverCompare(target, distTags.next) === 0 ? 'next' : 'latest';
    console.log(
      `\n\x1b[33mℹ️ 检测到新版本：${target}（当前 ${pkgVersion}，${tag} 频道）。建议运行 \`npx --yes huaweicloud-devkit@${tag} update\` 更新。\x1b[0m`,
    );
  }
}

function installMarkerDirForTarget(target) {
  if (target === 'codex') return null;
  if (target === 'dsh') return dshPluginsDir();
  if (target === 'codearts') return codeartsPluginsDir();
  if (target === 'codearts-work') return codeartsWorkPluginsDir();
  if (target === 'workbuddy') return workbuddyPluginsDir();
  if (target === 'codebuddy') return codebuddyPluginsDir();
  if (target === 'officeace') return officeacePluginsDir();
  if (target === 'hermes') return hermesPluginsDir();
  if (target === 'openclaw') return openclawPluginsDir();
  if (target === 'atomcode') return atomcodePluginsDir();
  if (target === 'codex-desktop') return codexDesktopPluginsDir();
  if (target === 'opencode') return opencodePluginsDir();
  return null;
}

function writeInstallMarker(target) {
  const markerDir = installMarkerDirForTarget(target);
  if (!markerDir) return;
  mkdirSync(markerDir, { recursive: true });
  writeFileSync(join(markerDir, '.installed'), new Date().toISOString());
}

async function cmdInstall() {
  console.log(BANNER);
  const plan = await resolveInstallTarget();
  if (plan.abort) {
    process.exitCode = 1;
    return;
  }
  if (plan.mcp) {
    const ok = configureGenericMCP();
    process.exitCode = ok ? 0 : 1;
    return;
  }
  const hasExplicitTarget = plan.explicit;
  const target = plan.explicit ? plan.target : null;
  const selected = new Set(plan.explicit ? [] : plan.subset);

  if (hasExplicitTarget) {
    console.log(`Installing HuaweiCloud DevKit for ${target}...\n`);
  } else {
    console.log(`Installing HuaweiCloud DevKit to ${[...selected].join(', ')}...\n`);
  }

  checkNode();
  await checkForUpdate();
  const installFailures = [];

  function shouldInstall(name) {
    if (name === 'codex') return hasExplicitTarget && (target === 'codex' || target === 'all');
    if (hasExplicitTarget) return target === name || target === 'all';
    return selected.has(name);
  }

  async function runInstallStep(stepTarget, title, fn) {
    console.log(title);
    try {
      const result = await fn();
      if (result === false) {
        installFailures.push(stepTarget);
        return false;
      }
      writeInstallMarker(stepTarget);
      return true;
    } catch (error) {
      installFailures.push(stepTarget);
      console.log(`  \x1b[31m${stepTarget} install failed: ${error.message}\x1b[0m`);
      return false;
    }
  }

  if (shouldInstall('opencode')) {
    await runInstallStep('opencode', '[OpenCode]', installOpenCode);
  }
  if (shouldInstall('codex-desktop')) {
    await runInstallStep('codex-desktop', '\n[Codex Desktop]', installCodexDesktop);
  }
  if (shouldInstall('codearts')) {
    await runInstallStep('codearts', '\n[CodeArts]', installCodeArts);
  }
  if (shouldInstall('codearts-work')) {
    await runInstallStep('codearts-work', '\n[CodeArts Work]', installCodeArtsWork);
  }
  if (shouldInstall('workbuddy')) {
    await runInstallStep('workbuddy', '\n[WorkBuddy]', installWorkBuddy);
  }
  if (shouldInstall('codebuddy')) {
    await runInstallStep('codebuddy', '\n[CodeBuddy]', installCodebuddy);
  }
  if (shouldInstall('dsh')) {
    await runInstallStep('dsh', '\n[DSH]', installDsh);
  }
  if (shouldInstall('officeace')) {
    await runInstallStep('officeace', '\n[OfficeAce]', installOfficeAce);
  }
  if (shouldInstall('hermes')) {
    await runInstallStep('hermes', '\n[Hermes Agent]', installHermes);
  }
  if (shouldInstall('openclaw')) {
    await runInstallStep('openclaw', '\n[OpenClaw]', installOpenClaw);
  }
  if (shouldInstall('atomcode')) {
    await runInstallStep('atomcode', '\n[AtomCode]', installAtomCode);
  }
  if (shouldInstall('codex')) {
    await runInstallStep('codex', '\n[Codex]', () => {
      if (!hasCodexCLI()) {
        if (target === 'codex') {
          console.log(`  \x1b[31mCodex CLI not found.\x1b[0m`);
          if (process.platform === 'win32') {
            console.log(`  \x1b[33mTip: Codex Desktop on Windows installs codex.exe under WindowsApps,\x1b[0m`);
            console.log(`  \x1b[33m     which may fail with "Access is denied". Try instead:\x1b[0m`);
            console.log(`  \x1b[33m     npx huaweicloud-devkit install --target codex-desktop\x1b[0m`);
          }
          console.log(`  \x1b[31mOr install Codex CLI: https://github.com/openai/codex-cli\x1b[0m`);
          return false;
        }
        console.log(`  \x1b[33mCodex CLI not found. Skipping Codex.\x1b[0m`);
        if (process.platform === 'win32') {
          console.log('  \x1b[33mTip: try --target codex-desktop for Codex Desktop on Windows\x1b[0m');
        } else {
          console.log('  Install Codex CLI to enable: npx huaweicloud-devkit install --target codex');
        }
        return true;
      }
      return installCodex();
    });
  }

  if (installFailures.length > 0) {
    console.log(`\n\x1b[31mInstallation failed for: ${installFailures.join(', ')}\x1b[0m`);
    if (target === 'all') {
      console.log(
        '\x1b[33mSome targets may have been installed before the failure. Re-run status/doctor per target.\x1b[0m',
      );
    }
    process.exit(1);
  }

  console.log(`\n\x1b[32mInstallation complete!\x1b[0m`);
  const appName =
    target === 'codearts'
      ? 'CodeArts'
      : target === 'codearts-work'
        ? 'CodeArts Work'
        : target === 'codex-desktop'
          ? 'Codex Desktop'
          : target === 'codex'
            ? 'Codex'
            : target === 'workbuddy'
              ? 'WorkBuddy'
              : target === 'codebuddy'
                ? 'CodeBuddy'
              : target === 'dsh'
                ? 'DSH'
                : target === 'officeace'
                  ? 'OfficeAce'
                  : target === 'hermes'
                    ? 'Hermes Agent'
                    : target === 'openclaw'
                      ? 'OpenClaw'
                      : target === 'atomcode'
                        ? 'AtomCode'
                        : '当前 agent';
  const pad = ' '.repeat(24 - appName.length);
  if (target === 'officeace') {
    console.log(`\n\x1b[1m\x1b[33m╔══════════════════════════════════════════════════════════╗`);
    console.log(`\x1b[1m\x1b[33m║  打开连接器 → 我的连接器 → huaweicloud-devkit      �`);
    console.log(`\x1b[1m\x1b[33m║  → 连接 → 回到对话 → 输入框开启连接器                  �`);
    console.log(`\x1b[1m\x1b[33m╚══════════════════════════════════════════════════════╝\x1b[0m`);
  } else if (target === 'workbuddy') {
    console.log(`\n\x1b[1m\x1b[33m╔══════════════════════════════════════════════════════════╗`);
    console.log(`\x1b[1m\x1b[33m║  MCP 工具即时生效，无需重启会话                    �`);
    console.log(`\x1b[1m\x1b[33m║  前往连接器 → 自定义连接器，确认 huaweicloud-devkit    �`);
    console.log(`\x1b[1m\x1b[33m║  已添加信任并启用                                   �`);
    console.log(`\x1b[1m\x1b[33m╚══════════════════════════════════════════════════════╝\x1b[0m`);
  } else if (target === 'codex-desktop') {
    console.log(`\n\x1b[1m\x1b[33m╔══════════════════════════════════════════════════════╗`);
    console.log(`\x1b[1m\x1b[33m║  插件已安装到 Codex Desktop，新会话中生效              ║`);
    console.log(`\x1b[1m\x1b[33m║  如未自动加载，请到插件 → 个人 → 安装                 ║`);
    console.log(`\x1b[1m\x1b[33m╚══════════════════════════════════════════════════════╝\x1b[0m`);
  } else {
    console.log(`\n\x1b[1m\x1b[33m╔══════════════════════════════════════════════════════╗`);
    console.log(`\x1b[1m\x1b[33m║  MCP 工具在重启 ${appName} 会话后才生效${pad}║`);
    console.log(`\x1b[1m\x1b[33m║  关闭当前会话 → 重新打开，直接描述华为云任务即可      ║`);
    console.log(`\x1b[1m\x1b[33m║  重启前请勿执行 hcloud 命令，避免 AK/SK 泄露         ║`);
    console.log(`\x1b[1m\x1b[33m╚══════════════════════════════════════════════════════╝\x1b[0m`);
  }

  const hcloudProbe = probeHcloud();
  if (!hcloudProbe.ok) {
    if (hcloudProbe.status === 'sandbox_home_failure') {
      console.log(`\n\x1b[33mKooCLI (hcloud) detected, but cannot run in this sandbox.`);
      console.log(`  ${hcloudProbeNextStep(hcloudProbe)}\x1b[0m`);
    } else {
      console.log(`\n\x1b[33mKooCLI (hcloud) is not ready.`);
      console.log(`  ${hcloudProbeNextStep(hcloudProbe)}\x1b[0m`);
    }
  } else {
    console.log(`\nKooCLI (hcloud) detected.`);
  }

  console.log(`\n\x1b[1m下一步：\x1b[0m`);
  console.log(`  1. 配置统一凭据：npx huaweicloud-devkit auth init`);
  console.log(`  2. 配置代理（企业内网）：npx huaweicloud-devkit proxy init`);
  if (target === 'officeace') {
    console.log(`  3. 打开连接器 → 我的连接器 → huaweicloud-devkit → 连接 → 回到对话 → 输入框开启连接器`);
  } else if (target === 'workbuddy') {
    console.log(`  3. 前往连接器 → 自定义连接器，确认 huaweicloud-devkit 已添加信任并启用`);
  } else if (target === 'codex-desktop') {
    console.log('  3. 新会话中生效（如未自动加载，请到插件 → 个人 → 安装）');
  } else {
    console.log(`  3. 重启 ${appName} 会话（MCP 工具重启后生效）`);
  }
  console.log(`  4. 运行自检：npx huaweicloud-devkit doctor`);

  if (target === 'opencode' || target === 'all') {
    console.log('Or describe your Huawei Cloud task in OpenCode');
  }
  if (target === 'codearts' || target === 'all') {
    console.log('Or describe your Huawei Cloud task in CodeArts');
  }
  if (target === 'codearts-work' || target === 'all') {
    console.log('Or describe your Huawei Cloud task in CodeArts Work');
  }
  if (target === 'codex' || target === 'all') {
    console.log('Or mention @huaweicloud-devkit in Codex');
  }
  if (target === 'workbuddy' || target === 'all') {
    console.log('Or describe your Huawei Cloud task in WorkBuddy');
  }
  if (target === 'codebuddy' || target === 'all') {
    console.log('Or describe your Huawei Cloud task in CodeBuddy');
  }
  if (target === 'dsh' || target === 'all') {
    console.log('Or describe your Huawei Cloud task in DSH');
  }
  if (target === 'officeace' || target === 'all') {
    console.log('Or describe your Huawei Cloud task in OfficeAce');
  }
  if (target === 'openclaw' || target === 'all') {
    console.log('Or describe your Huawei Cloud task in OpenClaw');
  }
  if (target === 'atomcode' || target === 'all') {
    console.log('Or describe your Huawei Cloud task in AtomCode');
  }
}

async function cmdUninstall() {
  const target = parseTarget();
  console.log(BANNER);
  console.log(`Uninstalling HuaweiCloud DevKit${target !== 'opencode' ? ` from ${target}` : ''}...\n`);

  if (target === 'opencode' || target === 'all') {
    console.log('[OpenCode]');
    await uninstallOpenCode();
  }
  if (target === 'codearts' || target === 'all') {
    console.log('\n[CodeArts]');
    uninstallCodeArts();
  }
  if (target === 'codearts-work' || target === 'all') {
    console.log('\n[CodeArts Work]');
    uninstallCodeArtsWork();
  }
  if (target === 'workbuddy' || target === 'all') {
    console.log('\n[WorkBuddy]');
    uninstallWorkBuddy();
  }
  if (target === 'codebuddy' || target === 'all') {
    console.log('\n[CodeBuddy]');
    uninstallCodebuddy();
  }
  if (target === 'dsh' || target === 'all') {
    console.log('\n[DSH]');
    uninstallDsh();
  }
  if (target === 'officeace' || target === 'all') {
    console.log('\n[OfficeAce]');
    uninstallOfficeAce();
  }
  if (target === 'hermes' || target === 'all') {
    console.log('\n[Hermes Agent]');
    uninstallHermes();
  }
  if (target === 'openclaw' || target === 'all') {
    console.log('\n[OpenClaw]');
    uninstallOpenClaw();
  }
  if (target === 'atomcode' || target === 'all') {
    console.log('\n[AtomCode]');
    uninstallAtomCode();
  }
  if (target === 'codex-desktop' || target === 'codex' || target === 'all') {
    console.log('\n[Codex]');
    uninstallCodexDesktop();
    if (target === 'codex' || target === 'all') {
      if (!hasCodexCLI()) {
        console.log('  \x1b[33mCodex CLI not found. Run "npm uninstall -g codex" to fully remove.\x1b[0m');
      } else {
        uninstallCodex();
      }
    }
  }
  if (target === 'all') {
    const vaultPath = globalCredentialsPath();
    if (removeIfExists(vaultPath)) {
      console.log('  Removed credential vault');
    }
    // Full uninstall also discards any saved MCP config backups (issue #615).
    if (purgeBackup()) {
      console.log('  Removed MCP config backup');
    }
    const vaultDir = dirname(vaultPath);
    try {
      if (existsSync(vaultDir) && readdirSync(vaultDir).length === 0) {
        rmSync(vaultDir, { recursive: true, force: true });
        console.log(`  Removed empty directory: ${vaultDir}`);
      }
    } catch {}
    await promptGlobalCleanup();
  }

  console.log(`\n\x1b[32mUninstall complete.\x1b[0m`);

  if (target !== 'all') {
    console.log(
      `\n\x1b[33m💡 本次仅卸载了 ${target} 的插件。如需清理全局配置（凭据库/OBS/KooCLI），请运行 \`npx huaweicloud-devkit uninstall --target all\`。\x1b[0m`,
    );
  }
}

function removeKooCliWithMessage() {
  const removed = removeKooCli();
  if (removed.length) {
    console.log(`  KooCLI removed: ${removed.join(', ')}`);
  } else {
    console.log('  KooCLI not found (nothing to remove).');
  }
}

function removeObsConfigWithMessage() {
  const removed = removeObsConfig();
  if (removed.length) {
    console.log(`  OBS config removed: ${removed.join(', ')}`);
  } else {
    console.log('  OBS config not found (nothing to remove).');
  }
}

async function promptGlobalCleanup() {
  const hasFlag = (name) => process.argv.includes(name);
  const cleanKocli = hasFlag('--clean-kocli') || hasFlag('--clean-global');
  const cleanObs = hasFlag('--clean-obs') || hasFlag('--clean-global');

  // Interactive terminal: ask the user for each account-level tool.
  if (!cleanKocli && !cleanObs && process.stdin.isTTY && process.stdout.isTTY) {
    console.log('\n  —— 全局凭据库已清除，是否一并删除账号级工具？——');
    const kocliAnswer = await readLineQuestion('  是否一并删除 KooCLI (hcloud)？(y/N) ');
    const obsAnswer = await readLineQuestion('  是否一并删除 OBS 配置 (~/.obsutilconfig)？(y/N) ');
    if (/^\s*y\s*$/i.test(kocliAnswer)) removeKooCliWithMessage();
    else console.log('  KooCLI kept.');
    if (/^\s*y\s*$/i.test(obsAnswer)) removeObsConfigWithMessage();
    else console.log('  OBS config kept.');
    return;
  }

  // Explicit flags: delete deterministically, without prompting.
  if (cleanKocli) removeKooCliWithMessage();
  if (cleanObs) removeObsConfigWithMessage();

  // No flag and non-interactive: keep them and surface the option.
  if (!cleanKocli && !cleanObs) {
    console.log(
      `\n\x1b[33m已保留 KooCLI 与 OBS 配置（全局凭据库已删除）。如需一并清理，请使用 --clean-kocli / --clean-obs / --clean-global flag，或在交互终端重新执行全局卸载。\x1b[0m`,
    );
  }
}

function openclawStatus() {
  const cdPluginDir = openclawPluginsDir();
  const cdSkillsDir = openclawSkillsDir();
  console.log(
    `  MCP Server: ${existsSync(join(cdPluginDir, 'src', 'mcp-server.mjs')) ? '\x1b[32mInstalled\x1b[0m' : '\x1b[31mNot installed\x1b[0m'}`,
  );
  console.log(
    `  Safety Policy: ${existsSync(join(cdPluginDir, 'safety', 'policy.json')) ? '\x1b[32mInstalled\x1b[0m' : '\x1b[31mNot installed\x1b[0m'}`,
  );
  let cdSkillCount = 0;
  if (existsSync(cdSkillsDir)) {
    cdSkillCount = readdirSync(cdSkillsDir, { withFileTypes: true }).filter(
      (d) => d.isDirectory() && d.name.startsWith('huawei'),
    ).length;
  }
  console.log(
    `  Skills: ${cdSkillCount > 0 ? `\x1b[32m${cdSkillCount} installed\x1b[0m` : '\x1b[31mNot installed\x1b[0m'}`,
  );
}

function codexSectionStatus() {
  if (!hasCodexCLI()) {
    console.log('  \x1b[33mCodex CLI not found.\x1b[0m');
  } else {
    console.log(`  Plugin: ${codexStatus() ? '\x1b[32mInstalled\x1b[0m' : '\x1b[31mNot installed\x1b[0m'}`);
  }
}

async function cmdStatus() {
  const scope = parseTarget();
  console.log(BANNER);
  console.log(`HuaweiCloud DevKit Status\n`);

  const sections = [
    { name: 'OpenCode', run: opencodeStatus, on: (target) => target === 'opencode' || target === 'all' },
    { name: 'CodeArts', run: codeartsStatus, on: (target) => target === 'codearts' || target === 'all' },
    { name: 'CodeArts Work', run: codeartsWorkStatus, on: (target) => target === 'codearts-work' || target === 'all' },
    { name: 'WorkBuddy', run: workbuddyStatus, on: (target) => target === 'workbuddy' || target === 'all' },
    { name: 'CodeBuddy', run: codebuddyStatus, on: (target) => target === 'codebuddy' || target === 'all' },
    { name: 'DSH', run: dshStatus, on: (target) => target === 'dsh' || target === 'all' },
    { name: 'OfficeAce', run: officeaceStatus, on: (target) => target === 'officeace' || target === 'all' },
    { name: 'Hermes Agent', run: hermesStatus, on: (target) => target === 'hermes' || target === 'all' },
    { name: 'OpenClaw', run: openclawStatus, on: (target) => target === 'openclaw' || target === 'all' },
    { name: 'AtomCode', run: atomcodeStatus, on: (target) => target === 'atomcode' || target === 'all' },
    { name: 'Codex', run: codexSectionStatus, on: (target) => target === 'codex' || target === 'all' },
  ];

  // Capture each section's output so results can be grouped by install state
  // (installed first) instead of the fixed agent order.
  const originalLog = console.log;
  const results = [];
  for (const section of sections) {
    if (!section.on(scope)) continue;
    const lines = [];
    console.log = (...args) => lines.push(args.map((a) => String(a)).join(' '));
    try {
      section.run();
    } finally {
      console.log = originalLog;
    }
    const plain = lines.join('\n');
    const hasInstalled = /Installed/.test(plain);
    const hasMissing = /Not installed|not found/i.test(plain);
    const state = hasInstalled && hasMissing ? 'partial' : hasInstalled ? 'installed' : hasMissing ? 'not' : 'unknown';
    results.push({ name: section.name, lines, state });
  }

  const stateOrder = { installed: 0, partial: 1, unknown: 2, not: 3 };
  results.sort((a, b) => stateOrder[a.state] - stateOrder[b.state]);

  const namesIn = (state) => results.filter((r) => r.state === state).map((r) => r.name);
  const summaryParts = [];
  if (namesIn('installed').length) summaryParts.push(`已安装: ${namesIn('installed').join(', ')}`);
  if (namesIn('partial').length) summaryParts.push(`部分安装: ${namesIn('partial').join(', ')}`);
  if (namesIn('not').length) summaryParts.push(`未安装: ${namesIn('not').join(', ')}`);
  if (summaryParts.length) console.log(`  ${summaryParts.join(' | ')}\n`);

  for (const result of results) {
    console.log(`[${result.name}]`);
    for (const line of result.lines) console.log(line);
    console.log('');
  }

  console.log('Environment:');
  console.log(`  Node.js: ${process.version}`);
  console.log(`  Platform: ${platform()}`);
}

async function cmdDoctor() {
  console.log(BANNER);
  console.log('HuaweiCloud DevKit Doctor\n');

  let pass = 0,
    warn = 0,
    fail = 0;

  function check(label, ok, msg) {
    if (ok) {
      console.log(`  \x1b[32m[PASS]\x1b[0m ${label}`);
      pass++;
    } else {
      console.log(`  \x1b[31m[FAIL]\x1b[0m ${label} — ${msg}`);
      fail++;
    }
  }

  // Node.js
  check(
    'Node.js >= 22.19',
    isSupportedNode(process.versions.node),
    'Install Node.js >= 22.19 (Node 23 requires 23.4+)',
  );

  // MCP server — check OpenCode, Codex Desktop, CodeArts, WorkBuddy, and DSH paths
  const opencodePluginDir = opencodePluginsDir();
  const codexPluginDir = codexDesktopPluginsDir();
  const codeartsPluginDir = codeartsPluginsDir();
  const codeartsWorkPluginDir = codeartsWorkPluginsDir();
  const workbuddyPluginDir = workbuddyPluginsDir();
  const codebuddyPluginDir = codebuddyPluginsDir();
  const dshPluginDir = dshPluginsDir();
  const officeacePluginDir = officeacePluginsDir();
  const hermesPluginDir = hermesPluginsDir();
  const atomcodePluginDir = atomcodePluginsDir();
  const mcpOk =
    existsSync(join(opencodePluginDir, 'src', 'mcp-server.mjs')) ||
    existsSync(join(codexPluginDir, 'src', 'mcp-server.mjs')) ||
    existsSync(join(codeartsPluginDir, 'src', 'mcp-server.mjs')) ||
    existsSync(join(codeartsWorkPluginDir, 'src', 'mcp-server.mjs')) ||
    existsSync(join(workbuddyPluginDir, 'src', 'mcp-server.mjs')) ||
    existsSync(join(codebuddyPluginDir, 'src', 'mcp-server.mjs')) ||
    existsSync(join(dshPluginDir, 'src', 'mcp-server.mjs')) ||
    existsSync(join(officeacePluginDir, 'src', 'mcp-server.mjs')) ||
    existsSync(join(hermesPluginDir, 'src', 'mcp-server.mjs')) ||
    existsSync(join(atomcodePluginDir, 'src', 'mcp-server.mjs'));
  const mcpTarget = existsSync(join(opencodePluginDir, 'src', 'mcp-server.mjs'))
    ? 'OpenCode'
    : existsSync(join(codexPluginDir, 'src', 'mcp-server.mjs'))
      ? 'Codex Desktop'
      : existsSync(join(codeartsPluginDir, 'src', 'mcp-server.mjs'))
        ? 'CodeArts'
        : existsSync(join(codeartsWorkPluginDir, 'src', 'mcp-server.mjs'))
          ? 'CodeArts Work'
          : existsSync(join(workbuddyPluginDir, 'src', 'mcp-server.mjs'))
            ? 'WorkBuddy'
            : existsSync(join(codebuddyPluginDir, 'src', 'mcp-server.mjs'))
            ? 'CodeBuddy'
            : existsSync(join(dshPluginDir, 'src', 'mcp-server.mjs'))
            ? 'DSH'
              : existsSync(join(officeacePluginDir, 'src', 'mcp-server.mjs'))
                ? 'OfficeAce'
                : existsSync(join(hermesPluginDir, 'src', 'mcp-server.mjs'))
                  ? 'Hermes Agent'
                  : existsSync(join(atomcodePluginDir, 'src', 'mcp-server.mjs'))
                    ? 'AtomCode'
                    : '';
  check('MCP server installed', mcpOk, 'Run: npx huaweicloud-devkit install');

  if (mcpOk) {
    check(`MCP server can start (${mcpTarget})`, true, '');
  }

  const undiciPluginDirs = [
    opencodePluginDir,
    codexPluginDir,
    codeartsPluginDir,
    codeartsWorkPluginDir,
    workbuddyPluginDir,
    codebuddyPluginDir,
    dshPluginDir,
    officeacePluginDir,
    hermesPluginDir,
  ];
  const undiciOk = undiciPluginDirs.some((d) => existsSync(join(d, 'node_modules', 'undici')));
  check('Runtime deps (undici) installed', undiciOk, 'Run: npx huaweicloud-devkit install');

  const safetyOk =
    existsSync(join(opencodePluginDir, 'safety', 'policy.json')) ||
    existsSync(join(codexPluginDir, 'safety', 'policy.json')) ||
    existsSync(join(codeartsPluginDir, 'safety', 'policy.json')) ||
    existsSync(join(codeartsWorkPluginDir, 'safety', 'policy.json')) ||
    existsSync(join(workbuddyPluginDir, 'safety', 'policy.json')) ||
    existsSync(join(codebuddyPluginDir, 'safety', 'policy.json')) ||
    existsSync(join(dshPluginDir, 'safety', 'policy.json')) ||
    existsSync(join(officeacePluginDir, 'safety', 'policy.json')) ||
    existsSync(join(hermesPluginDir, 'safety', 'policy.json')) ||
    existsSync(join(atomcodePluginDir, 'safety', 'policy.json'));
  check('Safety policy installed', safetyOk, 'Run: npx huaweicloud-devkit install');

  const hookConfigPath = join(PLUGIN_ROOT, 'hooks', 'hooks.json');
  const hookNodePath = join(PLUGIN_ROOT, 'hooks', 'huaweicloud-safety.mjs');
  let hookConfigUsesNode = false;
  let hookConfigUsesPython = false;
  try {
    const hookConfigText = readFileSync(hookConfigPath, 'utf8');
    hookConfigUsesNode = hookConfigText.includes('huaweicloud-safety.mjs') && /\bnode\b/.test(hookConfigText);
    hookConfigUsesPython = /\bpython3?\b/.test(hookConfigText);
  } catch {}
  check(
    'Safety hook runtime (Node)',
    existsSync(hookNodePath) && hookConfigUsesNode && !hookConfigUsesPython,
    'hooks/hooks.json should invoke node hooks/huaweicloud-safety.mjs, not python3',
  );

  // MCP config — check OpenCode, Codex Desktop, CodeArts, WorkBuddy, and DSH
  let mcpConfigured = false;
  let mcpCfgTarget = '';
  const opencodeCfg = opencodeConfigFile();
  if (existsSync(opencodeCfg)) {
    try {
      const cfg = JSON.parse(readFileSync(opencodeCfg, 'utf8'));
      if (cfg.mcp && (cfg.mcp['huaweicloud-devkit'] || cfg.mcp.servers?.['huaweicloud-devkit'])) {
        mcpConfigured = true;
        mcpCfgTarget = 'OpenCode';
      }
    } catch {}
  }
  const mpPath = codexMarketplacePath();
  if (!mcpConfigured && existsSync(mpPath)) {
    try {
      const mp = JSON.parse(readFileSync(mpPath, 'utf8'));
      if (mp.plugins && mp.plugins.some((p) => p.name === 'huaweicloud-devkit')) {
        mcpConfigured = true;
        mcpCfgTarget = 'Codex Desktop';
      }
    } catch {}
  }
  const codeartsCfg = codeartsMcpSettingsFile();
  if (!mcpConfigured && existsSync(codeartsCfg)) {
    try {
      const cfg = JSON.parse(readFileSync(codeartsCfg, 'utf8'));
      if (cfg.mcpServers && cfg.mcpServers['huaweicloud-devkit']) {
        mcpConfigured = true;
        mcpCfgTarget = 'CodeArts';
      }
    } catch {}
  }
  const codeartsWorkCfg = codeartsWorkMcpSettingsFile();
  if (!mcpConfigured && existsSync(codeartsWorkCfg)) {
    try {
      const cfg = JSON.parse(readFileSync(codeartsWorkCfg, 'utf8'));
      if (cfg.mcp && cfg.mcp['huaweicloud-devkit']) {
        mcpConfigured = true;
        mcpCfgTarget = 'CodeArts Work';
      }
    } catch {}
  }
  const workbuddyCfg = workbuddyMcpConfigFile();
  if (!mcpConfigured && existsSync(workbuddyCfg)) {
    try {
      const cfg = JSON.parse(readFileSync(workbuddyCfg, 'utf8'));
      if (cfg.mcpServers && cfg.mcpServers['huaweicloud-devkit']) {
        mcpConfigured = true;
        mcpCfgTarget = 'WorkBuddy';
      }
    } catch {}
  }
  const codebuddyCfg = codebuddyMcpConfigFile();
  if (!mcpConfigured && existsSync(codebuddyCfg)) {
    try {
      const cfg = JSON.parse(readFileSync(codebuddyCfg, 'utf8'));
      if (cfg.mcpServers && cfg.mcpServers['huaweicloud-devkit']) {
        mcpConfigured = true;
        mcpCfgTarget = 'CodeBuddy';
      }
    } catch {}
  }
  if (!mcpConfigured && dshPatchConfigured()) {
    mcpConfigured = true;
    mcpCfgTarget = 'DSH';
  }
  if (!mcpConfigured) {
    const officeaceCfg = officeaceCapabilitiesFile();
    if (existsSync(officeaceCfg)) {
      try {
        const cfg = JSON.parse(readFileSync(officeaceCfg, 'utf8'));
        if (
          Array.isArray(cfg.capabilities) &&
          cfg.capabilities.some((c) => c.id === 'huaweicloud-devkit' && c.type === 'mcp')
        ) {
          mcpConfigured = true;
          mcpCfgTarget = 'OfficeAce';
        }
      } catch {}
    }
  }
  if (!mcpConfigured) {
    const hermesCfg = hermesConfigFile();
    if (existsSync(hermesCfg)) {
      try {
        const cfg = readFileSync(hermesCfg, 'utf8');
        if (cfg.includes('mcp_servers:') && cfg.includes('huaweicloud-devkit')) {
          mcpConfigured = true;
          mcpCfgTarget = 'Hermes Agent';
        }
      } catch {}
    }
  }
  if (!mcpConfigured) {
    const atomcodeCfg = atomcodeMcpConfigFile();
    if (existsSync(atomcodeCfg)) {
      try {
        const cfg = JSON.parse(readFileSync(atomcodeCfg, 'utf8'));
        if (cfg.mcpServers && cfg.mcpServers['huaweicloud-devkit']) {
          mcpConfigured = true;
          mcpCfgTarget = 'AtomCode';
        }
      } catch {}
    }
  }
  check(
    'MCP configured',
    mcpConfigured,
    mcpCfgTarget ? `Found in ${mcpCfgTarget} config` : 'Run: npx huaweicloud-devkit install',
  );

  // Hermes MCP Python SDK (only checked when Hermes config is found)
  if (
    mcpCfgTarget === 'Hermes Agent' ||
    (existsSync(hermesConfigFile()) && readFileSync(hermesConfigFile(), 'utf8').includes('mcp_servers'))
  ) {
    check('Hermes MCP Python SDK', hermesMcpSdkOk(), 'Run: pip3 install mcp');
  }

  // hcloud CLI
  const hcloudProbe = probeHcloud();
  const hcloudBin = hcloudProbe.executable;
  const hcloudOk = hcloudProbe.ok;
  check('hcloud CLI installed', hcloudProbe.installed, hcloudProbeNextStep(hcloudProbe));
  if (hcloudProbe.status === 'sandbox_home_failure') {
    warn++;
    console.log(`  \x1b[33m[WARN]\x1b[0m hcloud cannot resolve the Windows user home in this agent sandbox.`);
    console.log(`        ${hcloudProbeNextStep(hcloudProbe)}`);
  } else if (hcloudProbe.status === 'privacy_pending') {
    warn++;
    console.log(`  \x1b[33m[WARN]\x1b[0m KooCLI privacy agreement is pending.`);
    console.log(`        ${hcloudProbeNextStep(hcloudProbe)}`);
  }

  const kooCliTarget = getKooCliVersion();
  if (hcloudOk && kooCliTarget) {
    const installed = hcloudProbe.installedVersion;
    if (installed && compareVersion(installed, kooCliTarget) !== 0) {
      warn++;
      console.log(
        `  \x1b[33m[WARN]\x1b[0m KooCLI version mismatch: installed ${installed}, this plugin is paired with ${kooCliTarget}.`,
      );
      console.log(
        `        Reinstall the pinned version: curl -LO "${kooCliDownloadBase()}/huaweicloud-cli-linux-amd64.tar.gz" (or your platform's package), or run \`npx huaweicloud-devkit install-hcloud\`.`,
      );
    }
  }

  // CodeArts sandbox mode warning
  const sandboxMode = detectCodeartsSandbox();
  if (sandboxMode === 'sandbox') {
    console.log(`  \x1b[33m[WARN]\x1b[0m 检测到码道沙箱模式 (bash_mode: sandbox)`);
    console.log(`        KooCLI 可能无法写入 ~/.hcloud/ 配置目录，并卡在隐私协议确认。`);
    console.log(
      `        修复：在码道设置中关闭沙箱模式后重试 (设置 → 对话流 → 智能体 终端命令运行模式 → 自动运行)，或改用码道外的终端。`,
    );
    warn++;
  }

  if (hcloudOk) {
    const ver = hcloudProbe.installedVersion || 'unknown';
    console.log(`    Version: ${ver}`);

    // Check auth
    const authCheck = spawnSync(`"${hcloudBin}" configure list`, [], {
      shell: true,
      windowsHide: true,
      stdio: 'pipe',
      timeout: 5000,
    });
    const hasAuth = authCheck.status === 0 && /access.?key/i.test(authCheck.stdout.toString());
    check('hcloud credentials configured', hasAuth, 'Run: npx huaweicloud-devkit auth init');
  }

  // Skills
  const skillsOptions = [
    opencodeSkillsDir(),
    codexDesktopSkillsDir(),
    codeartsSkillsDir(),
    codeartsWorkSkillsDir(),
    workbuddySkillsDir(),
    codebuddySkillsDir(),
    dshSkillsDir(),
    officeaceSkillsDir(),
    hermesSkillsDir(),
    atomcodeSkillsDir(),
  ];
  let skillCount = 0;
  const missingSkills = [];
  for (const dir of skillsOptions) {
    if (!existsSync(dir)) continue;
    const entries = readdirSync(dir, { withFileTypes: true }).filter(
      (d) => d.isDirectory() && d.name.startsWith('huawei'),
    );
    const count = entries.length;
    if (count > skillCount) {
      skillCount = count;
    }
    for (const d of entries) {
      if (!existsSync(join(dir, d.name, 'SKILL.md'))) missingSkills.push(d.name);
    }
  }
  const skillsOk = skillCount >= 6;
  check(`Skills installed (${skillCount})`, skillsOk, 'Run: npx huaweicloud-devkit install');
  if (missingSkills.length > 0) {
    console.log(
      `  \x1b[33m[WARN]\x1b[0m ${missingSkills.length} skill(s) missing SKILL.md: ${missingSkills.join(', ')} — Run: npx huaweicloud-devkit install`,
    );
    warn++;
  }

  const proxyConfig = readProxyConfig();
  const proxyEnv =
    process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy;
  if (proxyConfig || proxyEnv) {
    const source = proxyEnv ? 'env' : 'file';
    const proxyUrl = proxyEnv || proxyConfig.https_proxy || proxyConfig.http_proxy;
    console.log(`  \x1b[36m[INFO]\x1b[0m Proxy configured (${source}): ${proxyUrl}`);
  }

  console.log(`\nResults: ${pass} pass, ${warn} warn, ${fail} fail`);

  if (mcpConfigured && !hcloudOk) {
    console.log(
      '\n\x1b[33mMCP is configured but hcloud is not installed. Install hcloud then restart your session.\x1b[0m',
    );
  }
  if (fail > 0) {
    console.log('\x1b[33mFix failures above, then restart your session.\x1b[0m');
  }
  if (fail === 0 && mcpConfigured) {
    console.log('\n\x1b[32mAll checks passed.\x1b[0m You can now describe your Huawei Cloud task');
  }

  // Detect "installed but not restarted" — check all supported agents
  const installedMarkers = [
    { path: join(opencodePluginsDir(), '.installed'), name: 'OpenCode' },
    { path: join(codexDesktopPluginsDir(), '.installed'), name: 'Codex Desktop' },
    { path: join(workbuddyPluginsDir(), '.installed'), name: 'WorkBuddy' },
    { path: join(codeartsPluginsDir(), '.installed'), name: 'CodeArts' },
    { path: join(codeartsWorkPluginsDir(), '.installed'), name: 'CodeArts Work' },
    { path: join(dshPluginsDir(), '.installed'), name: 'DSH' },
    { path: join(hermesPluginsDir(), '.installed'), name: 'Hermes Agent' },
    { path: join(officeacePluginsDir(), '.installed'), name: 'OfficeAce' },
    { path: join(atomcodePluginsDir(), '.installed'), name: 'AtomCode' },
  ];
  for (const marker of installedMarkers) {
    if (existsSync(marker.path)) {
      console.log(`\n\x1b[1m\x1b[31m╔══════════════════════════════════════════╗`);
      console.log(`\x1b[1m\x1b[31m║  请重启 ${marker.name}！MCP 工具尚未激活     ║`);
      console.log(`\x1b[1m\x1b[31m║  关闭当前会话 → 重新打开即可             ║`);
      console.log(`\x1b[1m\x1b[31m╚══════════════════════════════════════════╝\x1b[0m`);
      break;
    }
  }
}

async function cmdUpdate() {
  console.log(BANNER);
  const target = parseTarget();
  checkNode();
  await checkForUpdate();

  if (target === 'opencode') {
    if (!existsSync(join(opencodePluginsDir(), 'src', 'mcp-server.mjs'))) {
      console.log('\x1b[33mNot installed. Use "install" command first.\x1b[0m');
      return;
    }
    console.log('[OpenCode]');
    await updateOpenCode();
    console.log(`\n\x1b[32mUpdate complete.\x1b[0m`);
    console.log(`\x1b[33mMCP 工具在重启 OpenCode 会话后才生效。\x1b[0m`);
    return;
  }

  if (target === 'codex-desktop') {
    if (!existsSync(join(codexDesktopPluginsDir(), 'src', 'mcp-server.mjs'))) {
      console.log('\x1b[33mNot installed. Use "install" command first.\x1b[0m');
      return;
    }
    console.log('[Codex Desktop]');
    await updateCodexDesktop();
    console.log(`\n\x1b[32mUpdate complete.\x1b[0m`);
    console.log(`\x1b[33mMCP 工具在重启 Codex Desktop 会话后才生效。\x1b[0m`);
    return;
  }

  if (target === 'codex') {
    if (!hasCodexCLI()) {
      console.log(`  \x1b[31mCodex CLI not found.\x1b[0m`);
      if (process.platform === 'win32') {
        console.log(`  \x1b[33mTip: use --target codex-desktop for Codex Desktop on Windows\x1b[0m`);
      }
      console.log(`  \x1b[31mInstall Codex CLI: https://github.com/openai/codex-cli\x1b[0m`);
      process.exitCode = 1;
      return;
    }
    console.log('[Codex]');
    installCodex();
    console.log(`\n\x1b[32mUpdate complete.\x1b[0m`);
    console.log(`\x1b[33mRestart the Codex session for changes to take effect.\x1b[0m`);
    return;
  }

  if (target === 'codearts') {
    if (!existsSync(join(codeartsPluginsDir(), 'src', 'mcp-server.mjs'))) {
      console.log('\x1b[33mNot installed. Use "install" command first.\x1b[0m');
      return;
    }
    console.log('[CodeArts]');
    await updateCodeArts();
    console.log(`\n\x1b[32mUpdate complete.\x1b[0m`);
    console.log(`\x1b[33mMCP 工具在重启 CodeArts 会话后才生效。\x1b[0m`);
    return;
  }

  if (target === 'codearts-work') {
    if (!existsSync(join(codeartsWorkPluginsDir(), 'src', 'mcp-server.mjs'))) {
      console.log('\x1b[33mNot installed. Use "install" command first.\x1b[0m');
      return;
    }
    console.log('[CodeArts Work]');
    await updateCodeArtsWork();
    console.log(`\n\x1b[32mUpdate complete.\x1b[0m`);
    console.log(`\x1b[33mMCP 工具在重启 CodeArts Work 会话后才生效。\x1b[0m`);
    return;
  }

  if (target === 'workbuddy') {
    if (!existsSync(join(workbuddyPluginsDir(), 'src', 'mcp-server.mjs'))) {
      console.log('\x1b[33mNot installed. Use "install" command first.\x1b[0m');
      return;
    }
    console.log('[WorkBuddy]');
    await updateWorkBuddy();
    console.log(`\n\x1b[32mUpdate complete.\x1b[0m`);
    console.log(`\x1b[33mMCP 工具在重启 WorkBuddy 会话后才生效。\x1b[0m`);
    return;
  }

  if (target === 'codebuddy') {
    if (!existsSync(join(codebuddyPluginsDir(), 'src', 'mcp-server.mjs'))) {
      console.log('\x1b[33mNot installed. Use "install" command first.\x1b[0m');
      return;
    }
    console.log('[CodeBuddy]');
    await updateCodebuddy();
    console.log(`\n\x1b[32mUpdate complete.\x1b[0m`);
    console.log(`\x1b[33mMCP 工具在重启 CodeBuddy 会话后才生效。\x1b[0m`);
    return;
  }

  if (target === 'dsh') {
    if (!existsSync(join(dshPluginsDir(), 'src', 'mcp-server.mjs'))) {
      console.log('\x1b[33mNot installed. Use "install" command first.\x1b[0m');
      return;
    }
    console.log('[DSH]');
    await updateDsh();
    console.log(`\n\x1b[32mUpdate complete.\x1b[0m`);
    console.log(`\x1b[33mRestart the DSH session for changes to take effect.\x1b[0m`);
    return;
  }

  if (target === 'officeace') {
    if (!existsSync(join(officeacePluginsDir(), 'src', 'mcp-server.mjs'))) {
      console.log('\x1b[33mNot installed. Use "install" command first.\x1b[0m');
      return;
    }
    console.log('[OfficeAce]');
    await updateOfficeAce();
    console.log(`\n\x1b[32mUpdate complete.\x1b[0m`);
    console.log(`\x1b[33m打开连接器 → 我的连接器 → huaweicloud-devkit → 连接 → 回到对话 → 输入框开启连接器\x1b[0m`);
    return;
  }

  if (target === 'hermes') {
    if (!existsSync(join(hermesPluginsDir(), 'src', 'mcp-server.mjs'))) {
      console.log('\x1b[33mNot installed. Use "install" command first.\x1b[0m');
      return;
    }
    console.log('[Hermes Agent]');
    await updateHermes();
    console.log(`\n\x1b[32mUpdate complete.\x1b[0m`);
    console.log(`\x1b[33mRestart Hermes Agent for changes to take effect.\x1b[0m`);
    return;
  }

  if (target === 'openclaw') {
    if (!existsSync(join(codexDesktopPluginsDir(), 'src', 'mcp-server.mjs'))) {
      console.log('\x1b[33mNot installed. Use "install" command first.\x1b[0m');
      return;
    }
    console.log('[OpenClaw]');
    await updateOpenClaw();
    console.log(`\n\x1b[32mUpdate complete.\x1b[0m`);
    console.log(`\x1b[33mRestart OpenClaw for changes to take effect.\x1b[0m`);
    return;
  }

  if (target === 'atomcode') {
    if (!existsSync(join(atomcodePluginsDir(), 'src', 'mcp-server.mjs'))) {
      console.log('\x1b[33mNot installed. Use "install" command first.\x1b[0m');
      return;
    }
    console.log('[AtomCode]');
    await updateAtomCode();
    console.log(`\n\x1b[32mUpdate complete.\x1b[0m`);
    console.log(`\x1b[33mRestart the AtomCode session for changes to take effect.\x1b[0m`);
    return;
  }

  if (target === 'all') {
    let updatedAny = false;
    if (existsSync(join(opencodePluginsDir(), 'src', 'mcp-server.mjs'))) {
      console.log('[OpenCode]');
      await updateOpenCode();
      updatedAny = true;
    }
    if (existsSync(join(codexDesktopPluginsDir(), 'src', 'mcp-server.mjs'))) {
      console.log('\n[Codex Desktop]');
      await updateCodexDesktop();
      updatedAny = true;
    }
    if (existsSync(join(codeartsPluginsDir(), 'src', 'mcp-server.mjs'))) {
      console.log('\n[CodeArts]');
      await updateCodeArts();
      updatedAny = true;
    }
    if (existsSync(join(codeartsWorkPluginsDir(), 'src', 'mcp-server.mjs'))) {
      console.log('\n[CodeArts Work]');
      await updateCodeArtsWork();
      updatedAny = true;
    }
    if (existsSync(join(workbuddyPluginsDir(), 'src', 'mcp-server.mjs'))) {
      console.log('\n[WorkBuddy]');
      await updateWorkBuddy();
      updatedAny = true;
    }
    if (existsSync(join(codebuddyPluginsDir(), 'src', 'mcp-server.mjs'))) {
      console.log('\n[CodeBuddy]');
      await updateCodebuddy();
      updatedAny = true;
    }
    if (existsSync(join(dshPluginsDir(), 'src', 'mcp-server.mjs'))) {
      console.log('\n[DSH]');
      await updateDsh();
      updatedAny = true;
    }
    if (existsSync(join(officeacePluginsDir(), 'src', 'mcp-server.mjs'))) {
      console.log('\n[OfficeAce]');
      await updateOfficeAce();
      updatedAny = true;
    }
    if (existsSync(join(hermesPluginsDir(), 'src', 'mcp-server.mjs'))) {
      console.log('\n[Hermes Agent]');
      await updateHermes();
      updatedAny = true;
    }
    if (existsSync(join(openclawPluginsDir(), 'src', 'mcp-server.mjs'))) {
      console.log('\n[OpenClaw]');
      await updateOpenClaw();
      updatedAny = true;
    }
    if (existsSync(join(atomcodePluginsDir(), 'src', 'mcp-server.mjs'))) {
      console.log('\n[AtomCode]');
      await updateAtomCode();
      updatedAny = true;
    }
    if (codexStatus()) {
      console.log('\n[Codex]');
      installCodex();
      updatedAny = true;
    }
    if (!updatedAny) {
      console.log('\x1b[33mNot installed. Use "install" command first.\x1b[0m');
      return;
    }
    console.log(`\n\x1b[32mUpdate complete.\x1b[0m`);
    console.log(`\x1b[33mMCP 工具在重启各 agent 会话后才生效。\x1b[0m`);
    return;
  }
}

async function cmdReinstall() {
  console.log(BANNER);
  if (!(await confirm('This will remove and reinstall all HuaweiCloud DevKit files. Continue?'))) {
    console.log('Cancelled.');
    return;
  }
  confirmed = true;
  await cmdUninstall();
  console.log('');
  await cmdInstall();
}

let confirmed = false;
async function confirm(msg) {
  if (confirmed) return true;
  if (!process.stdin.isTTY) {
    console.log('Non-interactive shell: skipping confirmation (declined).');
    return false;
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((ok) => {
    rl.question(`${msg} [y/N] `, (a) => {
      rl.close();
      ok(a.toLowerCase() === 'y' || a.toLowerCase() === 'yes');
    });
  });
}

async function cmdInstallHcloud() {
  console.log(BANNER);
  console.log('Installing KooCLI (hcloud)...\n');

  const os = platform();
  const arch = process.arch;
  const baseUrl = kooCliDownloadBase();
  const kooCliVersion = getKooCliVersion();
  const latestUrl = `${KOO_CLI_BASE}/latest`;
  const installDir = os === 'win32' ? join(homedir(), 'hcloud') : join(homedir(), '.local', 'bin');

  if (os === 'win32') {
    const url = `${baseUrl}/huaweicloud-cli-windows-amd64.zip`;
    const zipPath = join(installDir, 'hcloud.zip');

    console.log(`[Windows] Auto-installing to ${installDir}...`);

    try {
      mkdirSync(installDir, { recursive: true });

      // Download
      console.log(`  Downloading ${url}...`);
      const psCmd = `[Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12; Invoke-WebRequest -Uri '${url}' -OutFile '${zipPath}' -UseBasicParsing`;
      const dl = spawnSync('powershell', ['-NoProfile', '-Command', psCmd], {
        stdio: 'inherit',
        windowsHide: true,
        timeout: 180000,
      });
      if (dl.status !== 0) throw new Error(`下载失败 (PowerShell exit ${dl.status})`);

      // Extract
      console.log('  Extracting...');
      const ex = spawnSync(
        'powershell',
        ['-NoProfile', '-Command', `Expand-Archive -Path '${zipPath}' -DestinationPath '${installDir}' -Force`],
        { stdio: 'inherit', windowsHide: true, timeout: 60000 },
      );
      if (ex.status !== 0) throw new Error(`解压失败 (PowerShell exit ${ex.status})`);
      if (!existsSync(join(installDir, 'hcloud.exe'))) throw new Error('hcloud.exe 未生成，可能已被安全软件拦截');

      // Clean up zip
      rmSync(zipPath, { force: true });

      // Add to user PATH (append + dedupe within the User scope only; never copy
      // session/system entries into the user PATH, and never use setx PATH which
      // overwrites the whole variable and truncates at 1024 chars).
      console.log('  Adding to user PATH...');
      const pathPs = [
        '$ErrorActionPreference = "Stop"',
        `$target = '${installDir.replace(/'/g, "''")}'`,
        '$cur = [Environment]::GetEnvironmentVariable("Path", "User")',
        'if (-not $cur) { $cur = "" }',
        '$parts = @($cur -split ";" | Where-Object { $_ -ne "" })',
        'if ($parts -notcontains $target) {',
        '  [Environment]::SetEnvironmentVariable("Path", (@($parts) + $target) -join ";", "User")',
        '  Write-Output "  Added to user PATH (deduped): $target"',
        '} else {',
        '  Write-Output "  Already in user PATH: $target"',
        '}',
      ].join('; ');
      spawnSync('powershell', ['-NoProfile', '-Command', pathPs], {
        stdio: 'inherit',
        windowsHide: true,
        timeout: 30000,
      });

      console.log(`\n\x1b[32mInstall complete.\x1b[0m`);
      console.log(`  Verify: ${join(installDir, 'hcloud.exe')} version`);

      const hcloudBin = join(installDir, 'hcloud.exe');

      // Ask user before accepting the privacy agreement — never auto-accept.
      // Under non-TTY (e.g. preflight spawns with stdin 'ignore'), rl.question()
      // never resolves — skip the prompt and let the user accept manually.
      if (process.stdin.isTTY && process.stdout.isTTY) {
        const rl = createInterface({ input: process.stdin, output: process.stdout });
        const agree = await new Promise((resolve) => {
          rl.question('\n  KooCLI requires accepting its privacy agreement. Do you accept? (y/N) ', (answer) => {
            rl.close();
            resolve(/^\s*y\s*$/i.test(answer));
          });
        });
        if (agree) {
          const r = spawnSync(hcloudBin, ['version'], {
            input: 'y\n',
            encoding: 'utf8',
            timeout: 10000,
            windowsHide: true,
          });
          if (r.status === 0) {
            console.log('  \x1b[32mPrivacy agreement accepted. KooCLI ready.\x1b[0m');
          } else {
            console.log('  \x1b[33m无法写入配置目录。请在普通终端运行: echo "y" | hcloud version\x1b[0m');
          }
        } else {
          console.log('  \x1b[33m请手动接受隐私协议：在终端运行 hcloud version 并按提示操作\x1b[0m');
        }
      } else {
        console.log('  \x1b[33m非交互会话：请稍后在终端运行 hcloud version 并按提示接受隐私协议\x1b[0m');
      }

      console.log('  Or restart terminal and: hcloud version');
    } catch (error) {
      console.log(`\n\x1b[33mAuto-install failed: ${error.message}\x1b[0m`);
      console.log(`  Manual: download ${url}, unzip to ${installDir}, add to PATH`);
      console.log(`  Guide: https://support.huaweicloud.com/qs-hcli/hcli_02_003_01.html`);
      if (detectCodeartsSandbox() === 'sandbox') {
        printSandboxWarning('沙箱模式拦截了 KooCLI 自动安装（无法创建/写入安装目录）。');
      }
    }
  } else if (os === 'linux' || os === 'darwin') {
    const label = os === 'linux' ? 'Linux' : 'macOS';
    const pkg =
      os === 'linux'
        ? arch === 'arm64'
          ? 'linux-arm64'
          : 'linux-amd64'
        : arch === 'arm64'
          ? 'mac-arm64'
          : 'mac-amd64';
    const url = `${baseUrl}/huaweicloud-cli-${pkg}.tar.gz`;
    const binDir = os === 'linux' ? join(homedir(), '.local', 'bin') : '/usr/local/bin';
    const binPath = join(binDir, 'hcloud');

    const printManual = () => {
      console.log(`\n[${label}] Manual install (pinned to KooCLI ${kooCliVersion || ''}):`);
      console.log(`  curl -LO "${url}"`);
      console.log(`  tar -zxvf huaweicloud-cli-${pkg}.tar.gz`);
      console.log(`  mv hcloud ${binDir}/`);
      console.log(`  hcloud version`);
      console.log(`\n  Or one-liner (installs LATEST, may differ from pinned ${kooCliVersion || ''}):`);
      console.log(`  curl -sSL ${latestUrl}/hcloud_install.sh -o ./hcloud_install.sh && bash ./hcloud_install.sh -y`);
      console.log(
        `  \x1b[33m⚠️  The one-liner installs the latest KooCLI. If \`hcloud version\` != ${kooCliVersion}, doctor/check_cli will warn — use the pinned download above instead.\x1b[0m`,
      );
      console.log(
        `\nFull guide: https://support.huaweicloud.com/qs-hcli/hcli_02_003_0${os === 'linux' ? '2' : '3'}.html`,
      );
    };

    if (detectCodeartsSandbox() === 'sandbox') {
      printSandboxWarning('沙箱模式拦截了 KooCLI 自动安装（无法创建/写入安装目录）。');
      printManual();
    } else {
      console.log(`[${label}] Auto-installing to ${binDir}...`);
      try {
        const tmpTar = join(tmpdir(), `huaweicloud-cli-${pkg}.tar.gz`);
        console.log(`  Downloading ${url}...`);
        const dl = spawnSync('curl', ['-fL', url, '-o', tmpTar], { stdio: 'inherit', timeout: 180000 });
        if (dl.status !== 0) throw new Error(`下载失败 (curl exit ${dl.status})`);

        console.log('  Extracting...');
        const ex = spawnSync('tar', ['-xzf', tmpTar, '-C', tmpdir()], { stdio: 'inherit', timeout: 60000 });
        if (ex.status !== 0) throw new Error(`解压失败 (tar exit ${ex.status})`);
        rmSync(tmpTar, { force: true });
        const extracted = join(tmpdir(), 'hcloud');
        if (!existsSync(extracted)) throw new Error('hcloud 二进制未生成，可能已被安全软件拦截');

        try {
          mkdirSync(binDir, { recursive: true });
        } catch {}
        console.log('  Installing...');
        let mv = spawnSync('mv', [extracted, binPath], { stdio: 'inherit', timeout: 30000 });
        if (mv.status !== 0) {
          console.log('  目标目录需要权限，尝试 sudo mv...');
          mv = spawnSync('sudo', ['mv', extracted, binPath], { stdio: 'inherit', timeout: 30000 });
          if (mv.status !== 0) throw new Error(`安装失败 (mv exit ${mv.status})`);
        }

        console.log(`\n\x1b[32mInstall complete.\x1b[0m`);
        console.log(`  Verify: ${binPath} version`);

        // Ask user before accepting the privacy agreement — never auto-accept.
        if (process.stdin.isTTY && process.stdout.isTTY) {
          const rl = createInterface({ input: process.stdin, output: process.stdout });
          const agree = await new Promise((resolve) => {
            rl.question('\n  KooCLI requires accepting its privacy agreement. Do you accept? (y/N) ', (answer) => {
              rl.close();
              resolve(/^\s*y\s*$/i.test(answer));
            });
          });
          if (agree) {
            const r = spawnSync(binPath, ['version'], {
              input: 'y\n',
              encoding: 'utf8',
              timeout: 15000,
            });
            console.log(
              r.status === 0
                ? '  \x1b[32mPrivacy agreement accepted. KooCLI ready.\x1b[0m'
                : '  \x1b[33m无法写入配置目录。请在终端运行: hcloud version 并按提示操作\x1b[0m',
            );
          } else {
            console.log('  \x1b[33m请手动接受隐私协议：在终端运行 hcloud version 并按提示操作\x1b[0m');
          }
        } else {
          console.log('  \x1b[33m非交互会话：请稍后在终端运行 hcloud version 并按提示接受隐私协议\x1b[0m');
        }
      } catch (error) {
        console.log(`\n\x1b[33mAuto-install failed: ${error.message}\x1b[0m`);
        printManual();
        if (detectCodeartsSandbox() === 'sandbox') {
          printSandboxWarning('沙箱模式拦截了 KooCLI 自动安装（无法创建/写入安装目录）。');
        }
      }
    }
  }

  console.log('\nAfter install, set HCLOUD_BIN if hcloud is not on PATH.');
  console.log('\n\x1b[1m\x1b[33m=== Configure credentials SAFELY ===\x1b[0m');
  console.log('  Unified credentials (recommended): npx huaweicloud-devkit auth init');
  console.log('  NEVER: hcloud configure set --cli-access-key=xxx  (AK/SK in shell history!)');
  console.log('\nThen run: npx huaweicloud-devkit doctor');
}

function readLineQuestion(prompt) {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    rl.question(prompt, (answer) => {
      rl.close();
      resolve(answer.trim());
    });
  });
}

async function readSecret(prompt) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error(
      `Cannot read "${prompt.trim()}" securely in a non-interactive session. Set HW_ACCESS_KEY/HW_SECRET_KEY environment variables instead, or run "npx huaweicloud-devkit auth init" in a real terminal.`,
    );
  }

  process.stdout.write(prompt);
  const wasRaw = process.stdin.isRaw;
  process.stdin.setRawMode(true);
  process.stdin.resume();

  return new Promise((resolve) => {
    let value = '';
    const onData = (chunk) => {
      for (const ch of chunk.toString('utf8')) {
        if (ch === '\r' || ch === '\n') {
          cleanup();
          resolve(value.trim());
          return;
        }
        if (ch === '\u0003') {
          cleanup();
          process.exit(130);
        }
        if (ch === '\b' || ch === '\u007f') {
          value = value.slice(0, -1);
          continue;
        }
        value += ch;
      }
    };
    const cleanup = () => {
      process.stdin.setRawMode(wasRaw);
      process.stdin.pause();
      process.stdin.off('data', onData);
      process.stdout.write('\n');
    };
    process.stdin.on('data', onData);
  });
}

function configuredProfileName() {
  const name = resolveManagedProfile();
  return name || 'default';
}

function configureHcloud(credentials) {
  const hcloudBin = findHcloudBin() || process.env.HCLOUD_BIN || 'hcloud';
  const args = [
    'configure',
    'set',
    `--cli-profile=${configuredProfileName()}`,
    `--cli-access-key=${credentials.ak}`,
    `--cli-secret-key=${credentials.sk}`,
    `--cli-region=${credentials.region || ''}`,
  ];
  const r = spawnSync(hcloudBin, args, {
    shell: false,
    windowsHide: true,
    stdio: 'pipe',
    timeout: 30000,
  });
  return {
    ok: r.status === 0,
    code: r.status,
    error: redactSecrets(
      String(r.stderr || '')
        .trim()
        .slice(0, 240),
    ),
  };
}

function resetHcloudProfile() {
  const hcloudBin = findHcloudBin() || process.env.HCLOUD_BIN || 'hcloud';
  const r = spawnSync(hcloudBin, ['configure', 'delete', `--cli-profile=${configuredProfileName()}`], {
    shell: false,
    windowsHide: true,
    stdio: 'pipe',
    timeout: 30000,
  });
  return {
    ok: r.status === 0,
    error: redactSecrets(
      String(r.stderr || '')
        .trim()
        .slice(0, 240),
    ),
  };
}

// Verify that the freshly written KooCLI profile can actually authenticate
// (#920): a stale/expired security token in the profile survives
// `configure set` (it refuses empty values) and poisons every hcloud call with
// APIGW.0301 — while the setup output still claims success. Probe with a real
// `hcloud STS GetCallerIdentity` and only report synchronized when it passes.
function verifyHcloudIdentity(region) {
  const hcloudBin = findHcloudBin() || process.env.HCLOUD_BIN || 'hcloud';
  // #922 (S2): an empty region must be omitted entirely — `--cli-region=`
  // sends a literal empty value that KooCLI rejects as an invalid region.
  const args = ['STS', 'GetCallerIdentity'];
  if (region) args.push(`--cli-region=${region}`);
  const r = spawnSync(hcloudBin, args, {
    shell: false,
    windowsHide: true,
    stdio: 'pipe',
    timeout: 30000,
  });
  const output = `${r.stdout || ''}${r.stderr || ''}`;
  return {
    ok: r.status === 0 && !/APIGW\.0301|Incorrect IAM authentication/i.test(output),
    code: r.status,
    error: redactSecrets(
      String(r.stderr || r.stdout || '')
        .trim()
        .slice(0, 240),
    ),
  };
}

function printAuthAgents(agents = {}) {
  for (const [agent, info] of Object.entries(agents)) {
    console.log(`  ${agent}: ${info.configured ? '[OK]' : '[MISSING]'}`);
  }
}

function printAuthStatus(status) {
  console.log(
    `Credentials vault: ${status.credentialsConfigured ? 'configured' : 'missing'} (${status.credentialsPath})`,
  );
  console.log(`OBS config: ${status.obsConfigured ? 'configured' : 'missing'} (${status.obsConfigPath})`);
  console.log(`KooCLI: ${status.kooCliInstalled ? 'installed' : 'missing'}`);
  console.log('Agent MCP registration:');
  printAuthAgents(status.agents);
}

async function cmdAuthInit() {
  console.log(BANNER);
  console.log('HuaweiCloud DevKit Unified Authentication Setup\n');
  console.log('\x1b[1m获取 AK/SK（如果还没有）：\x1b[0m');
  console.log('  1. 打开华为云"访问密钥"页签：');
  console.log('     https://console.huaweicloud.com/iam/?region=cn-north-4#/mine/accessKey');
  console.log('  2. 点击"新增访问密钥"，完成身份验证');
  console.log('  3. 下载凭证文件（内含 AK 和 SK）。');
  console.log('     注意：SK 只在创建密钥时显示一次，请妥善保存该文件。\n');

  try {
    const kooCli = readKooCliProfiles();
    const currentProfile = kooCli.profiles?.find((p) => p.name === kooCli.current);
    if (currentProfile?.accessKeyId) {
      console.log(
        `\x1b[33m检测到 KooCLI 已配置 profile "${currentProfile.name}"（AK 已存储）。SK 为加密存储无法导出，请直接输入或通过环境变量提供凭据。\x1b[0m\n`,
      );
    }
  } catch {}

  let ak = process.env.HW_ACCESS_KEY || '';
  let sk = process.env.HW_SECRET_KEY || '';
  let securityToken = process.env.HW_SECURITY_TOKEN || '';
  let region = process.env.HW_REGION || process.env.HUAWEICLOUD_REGION || '';

  const interactive = process.stdin.isTTY && process.stdout.isTTY;
  if (!interactive && (!ak || !sk)) {
    console.error(
      '\x1b[31mNon-interactive session detected. Provide credentials via environment variables instead:\x1b[0m',
    );
    console.error(
      '  export HW_ACCESS_KEY=<ak> HW_SECRET_KEY=<sk>   then re-run "npx huaweicloud-devkit auth init" to continue',
    );
    console.error(
      '  (Agents: prefer huaweicloud_auth_switch mode=import — reads ~/.config/huaweicloud/creds-import.json and wipes it, so the SK never enters the conversation.)',
    );
    console.error('  (Or run "npx huaweicloud-devkit auth init" in a real terminal.)');
    process.exitCode = 1;
    return;
  }

  if (!ak) ak = await readLineQuestion('Access Key ID (AK): ');
  if (!sk) sk = await readSecret('Secret Access Key (SK): ');
  if (interactive && !securityToken)
    securityToken = await readLineQuestion('Security Token (optional, press Enter to skip): ');
  if (!region) region = 'cn-north-4';

  if (!ak || !sk) {
    console.error('\nAK and SK are required.');
    process.exitCode = 1;
    return;
  }

  writeGlobalCredentials({ ak, sk, securityToken, region });

  try {
    writeObsConfig({ ak, sk, securityToken, region });
  } catch (error) {
    console.log(`OBS config sync failed: ${error.message}`);
  }

  if (findHcloudBin()) {
    // #920: `configure set` refuses empty --cli-security-token values, so a
    // stale token already in the profile survives the write. When auth init
    // runs WITHOUT a token, delete the profile first (documented manual
    // bypass) so the recreated profile cannot keep poisoning calls with
    // APIGW.0301. A missing profile ("nothing to clean") is not an error.
    if (!securityToken) resetHcloudProfile();
    const result = configureHcloud({ ak, sk, region });
    if (!result.ok) console.log(`KooCLI update failed: ${result.error || result.code}`);
    else {
      const proj = resolveAndApplyProjectId({ region });
      if (proj.ok) {
        console.log(`  Project ID auto-set: ${proj.projectId}`);
      } else {
        // #920: an unconfigured project_id is an ERROR, not a warning — most
        // hcloud calls fail with APIGW.0301 until it is set.
        console.error(
          `\x1b[31m  ERROR: Project ID not auto-set (${proj.reason}). hcloud API calls (ECS/VPC/OBS API paths, sandbox exec) will fail with APIGW.0301 Incorrect IAM authentication information until it is configured. Recover with:\x1b[0m`,
        );
        console.error(`    hcloud IAM KeystoneListProjects --cli-region=${region} --name=${region}`);
        console.error(`    hcloud configure set --cli-project-id=<project_id>`);
        console.error(`    (or re-run "npx huaweicloud-devkit auth init", which auto-sets it)`);
      }

      // #920: verify the profile can actually authenticate before claiming
      // success — a poisoned profile must never print "synchronized".
      const identity = verifyHcloudIdentity(region);
      if (identity.ok) {
        console.log('\nCredentials synchronized.');
      } else {
        console.error(
          `\x1b[31m  ERROR: credentials were written but the KooCLI profile FAILED the hcloud STS GetCallerIdentity verification (exit ${identity.code}). hcloud calls will fail with APIGW.0301 — "Credentials synchronized" is NOT confirmed. Typical cause: a stale/expired security token in the profile or wrong AK/SK. Recover with:\x1b[0m`,
        );
        console.error(`    hcloud configure delete --cli-profile=${configuredProfileName()}`);
        console.error(`    then re-run "npx huaweicloud-devkit auth init" with AK/SK only (no token)`);
        console.error(`    Last error: ${identity.error || 'unknown'}`);
        process.exitCode = 1;
      }
    }
  } else {
    console.log('KooCLI not found. Run "npx huaweicloud-devkit install-hcloud" and then "auth sync".');
  }

  if (process.exitCode !== 1) {
    console.log('\nNext steps:');
    console.log('  npx huaweicloud-devkit install --target all');
    console.log('  Restart your agent sessions.');
  }
}

async function cmdAuthReconcile() {
  console.log(BANNER);
  console.log('HuaweiCloud DevKit Credential Reconciliation\n');

  const { scanState, runHcloudConfigure, resolveManagedProfile } = await import('./auth/reconcile.mjs');
  const state = scanState();
  if (state.inconsistencies.length === 0) {
    console.log('All credential files are consistent. ✓');
    return;
  }

  const interactive = process.stdin.isTTY && process.stdout.isTTY;
  if (!interactive) {
    console.error(
      '\x1b[31mNon-interactive session. Cannot run interactive reconciliation. Use "npx huaweicloud-devkit auth sync" or run reconciliation in a real terminal.\x1b[0m',
    );
    process.exitCode = 1;
    return;
  }

  for (const inc of state.inconsistencies) {
    console.log(
      `  [${inc.store}] fingerprint ${inc.fingerprint} differs from S1 ${state.stores.s1Fingerprint}${inc.manualModified ? ' (manual modified)' : ''}`,
    );
  }
  const ask = await readLineQuestion('以 S1 为准同步到不一致文件? (y/N) ');
  if (!['y', 'Y', 'yes'].includes(ask.trim())) {
    console.log('Aborted.');
    return;
  }
  const credentials = readGlobalCredentials();
  if (!credentials?.ak || !credentials?.sk) {
    console.error('No global credentials found after confirmation; aborting.');
    process.exitCode = 1;
    return;
  }
  try {
    writeObsConfig(credentials);
  } catch (error) {
    console.log(`OBS sync failed: ${error.message}`);
  }
  const profile = resolveManagedProfile();
  let hcloudSynced = false;
  if (profile) {
    const r = runHcloudConfigure(profile, credentials.ak, credentials.sk, credentials.region);
    hcloudSynced = r.ok;
    console.log(`  KooCLI ${r.ok ? 'synced' : 'sync failed'}: profile=${profile} ${r.error || ''}`);
  }
  if (hcloudSynced) {
    writeLastSync({ kooCliProfile: profile, s1Fingerprint: fingerprint(credentials.ak, credentials.sk) });
    console.log('Done. .last_sync refreshed.');
  } else {
    console.log('Done. .last_sync was not refreshed because KooCLI sync did not complete.');
  }
}

async function cmdAuthSync() {
  const target = parseTarget();
  console.log(BANNER);
  console.log('Synchronizing Huawei Cloud authentication...\n');

  const credentials = readGlobalCredentials();
  if (!credentials?.ak || !credentials?.sk) {
    console.error('No global credentials found. Run "npx huaweicloud-devkit auth init" first.');
    process.exitCode = 1;
    return;
  }

  const result = syncAuth(target);
  if (result.ok) {
    console.log('Credentials synchronized.');
  } else {
    console.error(result.error);
  }
}

async function cmdAuthStatus() {
  const target = parseTarget();
  console.log(BANNER);
  console.log('HuaweiCloud DevKit Authentication Status\n');
  printAuthStatus(getAuthStatus(target));
}

async function cmdAuth() {
  const sub = (process.argv[3] || 'status').toLowerCase();
  if (sub === 'init' || sub === 'setup') return cmdAuthInit();
  if (sub === 'sync' || sub === 'refresh') return cmdAuthSync();
  if (sub === 'reconcile') return cmdAuthReconcile();
  return cmdAuthStatus();
}

async function cmdProxyInit() {
  console.log(BANNER);
  console.log('HuaweiCloud DevKit Proxy Configuration\n');
  console.log('Configure HTTP/HTTPS proxy for connections to Huawei Cloud services.');
  console.log('Proxy settings are saved to ~/.config/huaweicloud/proxy.json\n');

  const existing = readProxyConfig() || {};
  const interactive = process.stdin.isTTY && process.stdout.isTTY;

  if (!interactive) {
    console.error('\x1b[31mNon-interactive session. Set proxy via environment variables:\x1b[0m');
    console.error('  HTTPS_PROXY=http://proxy:port');
    console.error('  HTTP_PROXY=http://proxy:port');
    console.error('  NO_PROXY=localhost,127.0.0.1');
    console.error('\nOr run "npx huaweicloud-devkit proxy init" in a real terminal.');
    process.exitCode = 1;
    return;
  }

  const httpsProxy = await readLineQuestion(`HTTPS proxy [${existing.https_proxy || 'none'}]: `);
  const httpProxy = await readLineQuestion(`HTTP proxy [${existing.http_proxy || 'none'}]: `);
  const noProxy = await readLineQuestion(
    `NO_PROXY hosts [${existing.no_proxy || '127.0.0.1,localhost,.huawei.com'}]: `,
  );

  const config = {
    https_proxy: httpsProxy || existing.https_proxy || '',
    http_proxy: httpProxy || existing.http_proxy || '',
    no_proxy: noProxy || existing.no_proxy || '127.0.0.1,localhost,.huawei.com',
  };

  const path = writeProxyConfig(config);
  console.log(`\nProxy configuration saved to ${path}`);
  console.log('\nEffective settings:');
  console.log(`  HTTPS_PROXY: ${config.https_proxy || '(none)'}`);
  console.log(`  HTTP_PROXY:  ${config.http_proxy || '(none)'}`);
  console.log(`  NO_PROXY:    ${config.no_proxy || '(none)'}`);
  console.log('\nEnvironment variables (HTTPS_PROXY, HTTP_PROXY, NO_PROXY) override file settings.');
}

async function cmdProxyShow() {
  console.log(BANNER);
  console.log('HuaweiCloud DevKit Proxy Configuration\n');

  const config = readProxyConfig();
  const configPath = proxyConfigPath();

  console.log(`Config file: ${configPath}`);
  console.log(`File exists: ${config ? 'yes' : 'no'}\n`);

  if (config) {
    console.log('File settings:');
    console.log(`  https_proxy: ${config.https_proxy || '(empty)'}`);
    console.log(`  http_proxy:  ${config.http_proxy || '(empty)'}`);
    console.log(`  no_proxy:    ${config.no_proxy || '(empty)'}`);
  }

  console.log('\nEnvironment variables:');
  console.log(`  HTTPS_PROXY: ${process.env.HTTPS_PROXY || process.env.https_proxy || '(not set)'}`);
  console.log(`  HTTP_PROXY:  ${process.env.HTTP_PROXY || process.env.http_proxy || '(not set)'}`);
  console.log(`  NO_PROXY:    ${process.env.NO_PROXY || process.env.no_proxy || '(not set)'}`);

  const effective = getProxySettings();
  console.log('\nEffective (env > file):');
  if (effective) {
    console.log(`  https_proxy: ${effective.https_proxy || '(none)'}`);
    console.log(`  http_proxy:  ${effective.http_proxy || '(none)'}`);
    console.log(`  no_proxy:    ${effective.no_proxy || '(none)'}`);
  } else {
    console.log('  (no proxy configured)');
  }
}

async function cmdProxyClear() {
  const removed = clearProxyConfig();
  if (removed) {
    console.log('Proxy configuration removed.');
  } else {
    console.log('No proxy configuration file found.');
  }
}

async function cmdProxy() {
  const sub = (process.argv[3] || 'show').toLowerCase();
  if (sub === 'init' || sub === 'setup') return cmdProxyInit();
  if (sub === 'clear' || sub === 'remove' || sub === 'reset') return cmdProxyClear();
  return cmdProxyShow();
}

function readInstalledVersion(pluginsDir) {
  const p = join(pluginsDir, 'package.json');
  if (!existsSync(p)) return null;
  try {
    const v = JSON.parse(readFileSync(p, 'utf8')).version;
    return typeof v === 'string' && v ? v : null;
  } catch {
    return null;
  }
}

function cmdVersion() {
  console.log(`HuaweiCloud DevKit CLI: ${pkgVersion}`);

  const agents = [
    ['OpenCode', opencodePluginsDir()],
    ['Codex Desktop', codexDesktopPluginsDir()],
    ['OpenClaw', openclawPluginsDir()],
    ['CodeArts', codeartsPluginsDir()],
    ['CodeArts Work', codeartsWorkPluginsDir()],
    ['WorkBuddy', workbuddyPluginsDir()],
    ['DSH', dshPluginsDir()],
    ['OfficeAce', officeacePluginsDir()],
    ['Hermes', hermesPluginsDir()],
    ['AtomCode', atomcodePluginsDir()],
  ];
  const installed = [];
  for (const [label, dir] of agents) {
    const v = dir ? readInstalledVersion(dir) : null;
    if (!v) continue;
    installed.push([label, v]);
  }

  if (installed.length === 0) {
    console.log('');
    console.log('No Huawei Cloud DevKit plugin installed. Run `npx huaweicloud-devkit install --target <agent>`.');
    return;
  }

  console.log('\nInstalled agent plugins:');
  for (const [label, version] of installed) {
    console.log(`${label}: ${version}`);
  }
  console.log('\nRun `npx huaweicloud-devkit update --target <agent>` to refresh installed agent plugins.');
}

async function main() {
  const cmd = process.argv[2] || 'help';

  switch (cmd) {
    case 'install':
    case 'i':
      await cmdInstall();
      break;
    case 'uninstall':
    case 'remove':
      await cmdUninstall();
      break;
    case 'update':
    case 'upgrade':
      await cmdUpdate();
      break;
    case 'reinstall':
      await cmdReinstall();
      break;
    case 'status':
    case 'info':
      await cmdStatus();
      break;
    case 'doctor':
    case 'check':
      await cmdDoctor();
      break;
    case 'install-hcloud':
      await cmdInstallHcloud();
      break;
    case 'install-server':
      await installServerCli(process.argv.slice(3));
      break;
    case 'uninstall-server':
      await uninstallServerCli(process.argv.slice(3));
      break;
    case 'auth':
      await cmdAuth();
      break;
    case 'proxy':
      await cmdProxy();
      break;
    case 'version':
    case '--version':
    case '-v':
    case '-V':
      cmdVersion();
      break;
    case 'help':
    case '--help':
    case '-h':
    default:
      console.log(BANNER);
      console.log(
        'Usage: npx huaweicloud-devkit <command> [--target <opencode|codex|codearts|codearts-work|workbuddy|codebuddy|dsh|officeace|hermes|openclaw|atomcode|all>]\n',
      );
      console.log('Commands:');
      console.log('  install      Install skills, MCP server, safety policy');
      console.log('  uninstall    Remove installed files');
      console.log('  update       Update to latest version');
      console.log('  reinstall    Full clean reinstall');
      console.log('  status       Show installation status');
      console.log('  doctor       Self-check: hcloud, MCP, skills, auth');
      console.log('  install-hcloud  Show KooCLI install commands for your OS');
      console.log('  install-server  Server mode: systemd services + dedicated user + auth password (Linux root)');
      console.log('  uninstall-server  Remove server-mode services and files');
      console.log('  auth         Manage unified auth: init | sync | status | reconcile');
      console.log('  proxy        Manage proxy config: init | show | clear');
      console.log('  version      Print CLI version and installed plugin version per agent');
      console.log('  help         Show this help');
      console.log('\nOptions:');
      console.log(
        '  --target     Target agent: opencode (default), codex, codearts, codearts-work, workbuddy, codebuddy, dsh, officeace, hermes, openclaw, atomcode, all',
      );
      console.log('  --version    Print CLI version and installed plugin version per agent');
      console.log(
        '  --opencode-mcp-era v1|v2   Force OpenCode MCP config form (v1 legacy flat, v2 native mcp.servers)',
      );
      console.log('  --clean-kocli   (with: uninstall --target all) also remove KooCLI');
      console.log('  --clean-obs     (with: uninstall --target all) also remove OBS config');
      console.log('  --clean-global  (with: uninstall --target all) also remove KooCLI + OBS config');
      console.log('\ninstall-server options:');
      console.log('  --install-path <dir>   Base install path (default /opt/kunpeng)');
      console.log('  --port <n>             Business port (default 8088)');
      console.log('  --tool-port <n>        Tool port (default 7088)');
      console.log('  --user <name>          Dedicated service user (default devkit)');
      console.log('  --rotate-password      Regenerate the server auth password');
      console.log('  --remove-user          (with: uninstall-server) also delete the service user');
      console.log('\nExamples:');
      console.log('  npx huaweicloud-devkit install');
      console.log('  npx huaweicloud-devkit install --target codex');
      console.log('  npx huaweicloud-devkit install --target codearts');
      console.log('  npx huaweicloud-devkit install --target codearts-work');
      console.log('  npx huaweicloud-devkit install --target workbuddy');
      console.log('  npx huaweicloud-devkit install --target dsh');
      console.log('  npx huaweicloud-devkit install --target officeace');
      console.log('  npx huaweicloud-devkit install --target hermes');
      console.log('  npx huaweicloud-devkit install --target atomcode');
      console.log('  npx huaweicloud-devkit install --target all');
      console.log('  npx huaweicloud-devkit auth init');
      console.log('  npx huaweicloud-devkit auth sync --target all');
      console.log('  npx huaweicloud-devkit auth status --target all');
      console.log('  npx huaweicloud-devkit proxy init');
      console.log('  npx huaweicloud-devkit proxy show');
      break;
  }
}

main().catch((error) => {
  console.error(`\x1b[31mError: ${error.message}\x1b[0m`);
  process.exit(1);
});
