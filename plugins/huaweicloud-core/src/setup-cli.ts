import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { platform } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';

import { purgeBackup } from './mcp-config-backup.ts';
import { cmdAuth } from './auth/cli.ts';
import { BANNER } from './lib/banner.ts';

// Where every supported agent target lives: the pure-path family shared by
// the deploy/uninstall/status/doctor flows.
import {
  atomcodePluginsDir,
  atomcodeSkillsDir,
  codeartsPluginsDir,
  codeartsProjectSkillsDir,
  codeartsSkillsDir,
  codeartsWorkPluginsDir,
  codeartsWorkSkillsDir,
  codexDesktopPluginsDir,
  dshPluginsDir,
  dshSkillsDir,
  hermesPluginsDir,
  hermesSkillsDir,
  opencodePluginsDir,
  opencodeSkillsDir,
  openclawPluginsDir,
  openclawSkillsDir,
  workbuddyPluginsDir,
  workbuddySkillsDir,
} from './targets.ts';
import { globalCredentialsPath } from './auth/credentials.ts';
import { readProxyConfig } from './proxy/proxy-config.ts';
import { cmdProxy } from './proxy/cli.ts';
import { removeKooCli, removeObsConfig } from './sandbox/uninstall-cleanup.ts';
import { readReceipt, removeReceipt } from './dep/receipts.ts';
import { runSecretCommand } from './lib/secret-vault/cli.ts';
import { createProcessApproveIo, runApproveCommand, runPinCommand } from './approvals-cli.ts';
import { installServerCli, uninstallServerCli } from './server-install.ts';
import { readConsentEvents } from './approval-ledger.ts';
import { custodyReport } from './lib/secret-vault/custody.ts';
import { vaultList } from './lib/secret-vault/store.ts';
import { detectCodeartsSandbox } from './codearts-sandbox.ts';
import { installKooCli } from './dep/installers/hcloud.ts';
import { installerFor } from './dep/installers/table.ts';
import { uninstallDependency, uninstallPlacedDependency } from './dep/provision.ts';
import { queryDistTagsFetch, determineTarget, semverCompare } from './update-check.ts';
import { getKooCliVersion, compareVersion, kooCliDownloadBase } from './koocli-version.ts';
import { hcloudProbeNextStep, hcloudProbeRaw, probeHcloud } from './hcloud-probe.ts';
import { asRecord } from './lib/as-record.ts';
import { devkitStateBase, displayStatePath, huaweiConfigBase, probeWritableDir } from './lib/state-dir.ts';
import { DEPENDENCIES, DEPENDENCY_IDS, requiredDependencies, type DependencyId } from './lib/dependency-model.ts';
import { resolveDependencyCommand } from './lib/dep-resolve.ts';
// The installer's payload machinery: file ops, server payload placement,
// and the native core-skill disclosure seam. The table-consuming functions
// arrive aliased (-Of/-ForRow/-In) because setup-cli binds them to
// PAYLOAD_TARGETS below — the table lives here, next to its dispatch.
import {
  cleanupNativeDirs as cleanupNativeDirsOf,
  devkitOwnedSkillNames,
  errorMessage,
  mcpServerInstalled,
  nativeSkillDirs as nativeSkillDirsOf,
  nativeSyncDirs as nativeSyncDirsOf,
  pkgVersion,
  PLUGIN_ROOT,
  removeIfExists,
  removeOwnedSkillsFrom as removeOwnedSkillsFromIn,
  shippedSkillRoster,
  syncNativeSkillsForTarget as syncNativeSkillsForRow,
  tryCoreSkillNames,
} from './install-payload.ts';
// The doctor section modules: the reporter contract, the per-row payload
// triple + native-freshness bindings the PAYLOAD_TARGETS table carries, and
// the stale-copy scan.
import type { DoctorReporter } from './doctor-report.ts';
import { payloadDoctorSection, type DoctorSharedState, type PayloadDoctorBinding } from './doctor-payload.ts';
import { scanStaleNativeCopies } from './doctor-native.ts';
// The --packs install-time selection policy (DEVKIT_PACKS resolution,
// per-entry application, and the wholesale-rewrite carry value).
import { resolvePacksFlag } from './packs-policy.ts';
// The packs-cli family: the slot table, the effective pack union + its
// renderers + provisioning, the doctor pack face, and the command bodies.
import { packUnionReport, provisionPackBinaries, renderUnknownPackIds } from './packs-cli/report.ts';
import { renderPacksDoctorSection } from './packs-cli/doctor.ts';
import { cmdPacks } from './packs-cli/commands.ts';
// The MCP-config writer family (file IO around mcp-config-merge's entry
// semantics, mcp-config-backup's deltas, and packs-policy's DEVKIT_PACKS
// contract).
// The install-planning family: agent detection, --target parsing, the
// interactive prompts, and the generic-MCP-agent config path.
import { parseTarget, resolveInstallTarget } from './install-plan.ts';
import { configureGenericMCP } from './mcp-agent-config.ts';
// Interactive-terminal IO: the one-shot confirmation, line questions, and
// raw-mode secret reads.
import { confirm, markConfirmed, readLineQuestion } from './lib/cli-io.ts';
// The per-agent lifecycle modules: each owns its deploy/uninstall/status
// knowledge; the PAYLOAD_TARGETS table below binds them into one dispatch.
// The officeace path family lives in officeace-paths.ts (the shared leaf);
// the sqlite module surface in agents/officeace-sqlite.ts.
import { officeacePluginsDir, officeaceSkillsDir } from './officeace-paths.ts';
import {
  installOfficeAce,
  officeaceDoctorMcpConfigured,
  officeaceStatus,
  uninstallOfficeAce,
  updateOfficeAce,
} from './agents/officeace.ts';
import { deployHermes, hermesDoctorMcpConfigured, hermesStatus, uninstallHermes } from './agents/hermes.ts';
import { hermesDoctorSdkCheck } from './agents/hermes-sdk.ts';
import {
  codexDesktopStatus,
  codexSectionStatus,
  codexStatus,
  hasCodexCLI,
  installCodex,
  uninstallCodex,
} from './agents/codex.ts';
import { codexDesktopDoctorMcpConfigured, deployCodexDesktop, uninstallCodexDesktop } from './agents/codex-desktop.ts';
import { codexDoctorApprovalRow } from './agents/codex-config.ts';
import { deployDsh, dshStatus, uninstallDsh } from './agents/dsh.ts';
import { dshDoctorMcpConfigured, dshPayloadDoctorSection } from './agents/dsh-patch.ts';
import {
  deployOpenCode,
  opencodeDoctorAskRule,
  opencodeDoctorMcpConfigured,
  opencodeDoctorSafetyGate,
  opencodeDoctorSeam,
  opencodeStatus,
  uninstallOpenCode,
} from './agents/opencode.ts';
import { deployOpenClaw, openclawDoctorMcpConfigured, openclawStatus, uninstallOpenClaw } from './agents/openclaw.ts';
import { codeartsDoctorMcpConfigured, codeartsStatus, deployCodeArts, uninstallCodeArts } from './agents/codearts.ts';
import {
  codeartsWorkDoctorMcpConfigured,
  codeartsWorkStatus,
  deployCodeArtsWork,
  uninstallCodeArtsWork,
} from './agents/codearts-work.ts';
import {
  deployWorkBuddy,
  uninstallWorkBuddy,
  workbuddyDoctorMcpConfigured,
  workbuddyStatus,
} from './agents/workbuddy.ts';
import { atomcodeDoctorMcpConfigured, atomcodeStatus, deployAtomCode, uninstallAtomCode } from './agents/atomcode.ts';
import { paintOut, paintErr } from './lib/color.ts';

// Detect CodeArts sandbox mode (bash_mode in permission config).
// The implementation lives in ./codearts-sandbox.ts, shared with the KooCLI
// installer in ./dep/installers/hcloud.ts.

function hasCliFlag(name: string): boolean {
  return process.argv.includes(name);
}

function checkNode(): void {
  const v = process.versions.node.split('.').map(Number);
  // process.versions.node is always "major.minor.patch", so the major and
  // minor exist. 22.19 is the runtime floor the whole build chain runs on
  // (engines: >= 22.19, undici 8.12.3's requirement — the one runtime
  // dependency — which also covers the 22.18 type-stripping floor) — the
  // installer must not wave through a Node the same contract declares
  // unsupported.
  if (v[0]! < 22 || (v[0]! === 22 && v[1]! < 19)) {
    console.error(`${paintErr('31', `Node.js >= 22.19 required (current: ${process.version})`)}`);
    process.exit(1);
  }
  console.log(`  Node.js ${process.version} ${paintOut('32', `OK`)}`);
}

// One deploy pipeline per directory-based target, run in both modes. Install
// and update are the same artifact flow; both get the .installed restart
// marker from copyServerPayload at payload placement (a skipDist payload
// ships no server and writes none). Update additionally prunes stale files
// and logs the same lines with an "updated" marker on the copied artifacts.

async function checkForUpdate(): Promise<void> {
  if (pkgVersion === '0.0.0') return;
  const distTags = await queryDistTagsFetch({ timeoutMs: 15000 });
  const target = determineTarget(pkgVersion, distTags ?? {});
  if (target && semverCompare(target, pkgVersion) > 0) {
    // target can only be non-null when distTags carried a candidate, so the
    // optional chain never short-circuits a reachable path.
    const tag = distTags?.next && semverCompare(target, distTags.next) === 0 ? 'next' : 'latest';
    console.log(
      `\n${paintOut('33', `ℹ️ 检测到新版本：${target}（当前 ${pkgVersion}，${tag} 频道）。建议运行 \`npx --yes --foreground-scripts huaweicloud-devkit@${tag} update\` 更新。`)}`,
    );
  }
}

// The .installed marker directory for a target. A lookup over
// PAYLOAD_TARGETS, not a second hand list: codex (CLI-managed, no plugin
// dir) and any unknown target are absent from the table, so they naturally
// return null. The single-target willPlacePayload gate consumes this. The
// .installed marker itself is written by copyServerPayload at payload
// placement (install-payload.ts owns its semantics).
function installMarkerDirForTarget(target: string): string | null {
  return PAYLOAD_TARGETS.find((t) => t.id === target)?.dir() ?? null;
}

async function cmdInstall(): Promise<void> {
  console.log(BANNER);
  resolvePacksFlag(); // fail fast on bogus --packs before any file is copied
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
  const hasExplicitTarget = Boolean(plan.explicit);
  const target: string | undefined = plan.explicit ? plan.target : undefined;
  const selected: Set<string> = new Set(plan.explicit ? [] : (plan.subset ?? []));

  if (hasExplicitTarget) {
    console.log(`Installing HuaweiCloud DevKit for ${target}...\n`);
  } else {
    console.log(`Installing HuaweiCloud DevKit to ${[...selected].join(', ')}...\n`);
  }

  checkNode();
  await checkForUpdate();
  // Reconcile the native dirs before any step runs: residue from pre-MCP
  // installs (no receipt) and retired names go; receipt-managed core copies
  // stay for their own target's sync below. Also the fail-loud gate on the
  // manifest's pack info — before any file is copied.
  const purged = cleanupNativeDirs();
  if (purged > 0)
    console.log(
      `  Cleaned ${purged} stale native skill cop${purged === 1 ? 'y' : 'ies'} (pre-MCP residue or retired names)`,
    );
  const installFailures: string[] = [];

  function shouldInstall(name: string): boolean {
    if (name === 'codex') return hasExplicitTarget && (target === 'codex' || target === 'all');
    if (hasExplicitTarget) return target === name || target === 'all';
    return selected.has(name);
  }

  async function runInstallStep(
    stepTarget: string,
    title: string,
    fn: () => boolean | void | Promise<boolean | void>,
  ): Promise<boolean> {
    console.log(title);
    try {
      const result = await fn();
      if (result === false) {
        installFailures.push(stepTarget);
        return false;
      }
      syncNativeSkillsForTarget(stepTarget);
      return true;
    } catch (error) {
      installFailures.push(stepTarget);
      console.log(`  ${paintOut('31', `${stepTarget} install failed: ${errorMessage(error)}`)}`);
      return false;
    }
  }

  if (shouldInstall('opencode')) {
    await runInstallStep('opencode', '[OpenCode]', () => deployOpenCode('install'));
  }
  if (shouldInstall('codex-desktop')) {
    await runInstallStep('codex-desktop', '\n[Codex Desktop]', () => deployCodexDesktop('install'));
  }
  if (shouldInstall('codearts')) {
    await runInstallStep('codearts', '\n[CodeArts]', () => deployCodeArts('install'));
  }
  if (shouldInstall('codearts-work')) {
    await runInstallStep('codearts-work', '\n[CodeArts Work]', () => deployCodeArtsWork('install'));
  }
  if (shouldInstall('workbuddy')) {
    await runInstallStep('workbuddy', '\n[WorkBuddy]', () => deployWorkBuddy('install'));
  }
  if (shouldInstall('dsh')) {
    await runInstallStep('dsh', '\n[DSH]', () => deployDsh('install'));
  }
  if (shouldInstall('officeace')) {
    await runInstallStep('officeace', '\n[OfficeAce]', installOfficeAce);
  }
  if (shouldInstall('hermes')) {
    await runInstallStep('hermes', '\n[Hermes Agent]', () => deployHermes('install'));
  }
  if (shouldInstall('openclaw')) {
    await runInstallStep('openclaw', '\n[OpenClaw]', () => deployOpenClaw('install'));
  }
  if (shouldInstall('atomcode')) {
    await runInstallStep('atomcode', '\n[AtomCode]', () => deployAtomCode('install'));
  }
  if (shouldInstall('codex')) {
    await runInstallStep('codex', '\n[Codex]', () => {
      if (!hasCodexCLI()) {
        if (target === 'codex') {
          console.log(`  ${paintOut('31', `Codex CLI not found.`)}`);
          if (process.platform === 'win32') {
            console.log(`  ${paintOut('33', `Tip: Codex Desktop on Windows installs codex.exe under WindowsApps,`)}`);
            console.log(`  ${paintOut('33', `     which may fail with "Access is denied". Try instead:`)}`);
            console.log(`  ${paintOut('33', `     npx huaweicloud-devkit install --target codex-desktop`)}`);
          }
          console.log(`  ${paintOut('31', `Or install Codex CLI: https://github.com/openai/codex-cli`)}`);
          return false;
        }
        console.log(`  ${paintOut('33', `Codex CLI not found. Skipping Codex.`)}`);
        if (process.platform === 'win32') {
          console.log(`  ${paintOut('33', `Tip: try --target codex-desktop for Codex Desktop on Windows`)}`);
        } else {
          console.log('  Install Codex CLI to enable: npx huaweicloud-devkit install --target codex');
        }
        return true;
      }
      return installCodex();
    });
  }

  // Successful targets get their binaries even when a sibling target failed,
  // so provisioning runs after the per-target loop but before the failure
  // exit. Non-interactive sessions stay network-free (the policy loop prints
  // the pinned manual command instead of downloading).
  if (!hasCliFlag('--skip-binaries')) {
    await provisionPackBinaries();
  }

  if (installFailures.length > 0) {
    console.log(`\n${paintOut('31', `Installation failed for: ${installFailures.join(', ')}`)}`);
    if (target === 'all') {
      console.log(
        `${paintOut('33', `Some targets may have been installed before the failure. Re-run status/doctor per target.`)}`,
      );
    }
    process.exit(1);
  }

  console.log(`\n${paintOut('32', `Installation complete!`)}`);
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
    console.log(paintOut('1;33', `\n╔══════════════════════════════════════════════════════════╗`));
    console.log(paintOut('1;33', `║  打开连接器 → 我的连接器 → huaweicloud-devkit      ║`));
    console.log(paintOut('1;33', `║  → 连接 → 回到对话 → 输入框开启连接器                  ║`));
    console.log(paintOut('1;33', `╚══════════════════════════════════════════════════════════╝`));
  } else if (target === 'workbuddy') {
    console.log(paintOut('1;33', `\n╔══════════════════════════════════════════════════════════╗`));
    console.log(paintOut('1;33', `║  MCP 工具即时生效，无需重启会话                    ║`));
    console.log(paintOut('1;33', `║  前往连接器 → 自定义连接器，确认 huaweicloud-devkit    ║`));
    console.log(paintOut('1;33', `║  已添加信任并启用                                   ║`));
    console.log(paintOut('1;33', `╚══════════════════════════════════════════════════════════╝`));
  } else if (target === 'codex-desktop') {
    console.log(paintOut('1;33', `\n╔══════════════════════════════════════════════════════╗`));
    console.log(paintOut('1;33', `║  插件已安装到 Codex Desktop，新会话中生效              ║`));
    console.log(paintOut('1;33', `║  如未自动加载，请到插件 → 个人 → 安装                 ║`));
    console.log(paintOut('1;33', `╚══════════════════════════════════════════════════════╝`));
  } else {
    console.log(paintOut('1;33', `\n╔══════════════════════════════════════════════════════╗`));
    console.log(paintOut('1;33', `║  MCP 工具在重启 ${appName} 会话后才生效${pad}║`));
    console.log(paintOut('1;33', `║  关闭当前会话 → 重新打开，直接描述华为云任务即可      ║`));
    console.log(paintOut('1;33', `║  重启前请勿执行 hcloud 命令，避免 AK/SK 泄露         ║`));
    console.log(paintOut('1;33', `╚══════════════════════════════════════════════════════╝`));
  }

  const hcloudProbe = probeHcloud();
  if (!hcloudProbe.ok) {
    if (hcloudProbe.status === 'sandbox_home_failure') {
      console.log(paintOut('33', `\nKooCLI (hcloud) detected, but cannot run in this sandbox.`));
      // #900: the table action is executable but generic; the state-correct
      // guidance (HCLOUD_BIN / real-terminal checks) rides in the raw channel.
      console.log(paintOut('33', `  ${hcloudProbeNextStep(hcloudProbe)}`));
      console.log(paintOut('33', `  ${hcloudProbeRaw(hcloudProbe)}`));
    } else {
      console.log(paintOut('33', `\nKooCLI (hcloud) is not ready.`));
      console.log(paintOut('33', `  ${hcloudProbeNextStep(hcloudProbe)}`));
      console.log(paintOut('33', `  ${hcloudProbeRaw(hcloudProbe)}`));
    }
  } else {
    console.log(`\nKooCLI (hcloud) detected.`);
  }

  console.log(`\n${paintOut('1', `下一步：`)}`);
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

async function cmdUninstall(opts: { fromReinstall?: boolean } = {}): Promise<void> {
  const target = parseTarget();
  console.log(BANNER);
  console.log(`Uninstalling HuaweiCloud DevKit${target !== 'opencode' ? ` from ${target}` : ''}...\n`);

  if (target === 'opencode' || target === 'all') {
    console.log('[OpenCode]');
    uninstallOpenCode(removeOwnedSkillsFrom);
  }
  if (target === 'codearts' || target === 'all') {
    console.log('\n[CodeArts]');
    uninstallCodeArts(removeOwnedSkillsFrom);
  }
  if (target === 'codearts-work' || target === 'all') {
    console.log('\n[CodeArts Work]');
    uninstallCodeArtsWork(removeOwnedSkillsFrom);
  }
  if (target === 'workbuddy' || target === 'all') {
    console.log('\n[WorkBuddy]');
    uninstallWorkBuddy(removeOwnedSkillsFrom);
  }
  if (target === 'dsh' || target === 'all') {
    console.log('\n[DSH]');
    uninstallDsh(removeOwnedSkillsFrom);
  }
  if (target === 'officeace' || target === 'all') {
    console.log('\n[OfficeAce]');
    uninstallOfficeAce(removeOwnedSkillsFrom);
  }
  if (target === 'hermes' || target === 'all') {
    console.log('\n[Hermes Agent]');
    uninstallHermes(removeOwnedSkillsFrom);
  }
  if (target === 'openclaw' || target === 'all') {
    console.log('\n[OpenClaw]');
    uninstallOpenClaw(removeOwnedSkillsFrom);
  }
  if (target === 'atomcode' || target === 'all') {
    console.log('\n[AtomCode]');
    uninstallAtomCode(removeOwnedSkillsFrom);
  }
  if (target === 'codex-desktop' || target === 'codex' || target === 'all') {
    console.log('\n[Codex]');
    uninstallCodexDesktop();
    if (target === 'codex' || target === 'all') {
      if (!hasCodexCLI()) {
        console.log(`  ${paintOut('33', `Codex CLI not found. Run "npm uninstall -g codex" to fully remove.`)}`);
      } else {
        uninstallCodex();
      }
    }
  }
  // A reinstall uninstalls only to reinstall: account-level state (vault,
  // MCP config backups, account-level tools) must survive it.
  if (target === 'all' && opts.fromReinstall !== true) {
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
    } catch {
      // best-effort cleanup: an empty config dir left behind is harmless
    }
    await promptGlobalCleanup();
  }

  console.log(`\n${paintOut('32', `Uninstall complete.`)}`);

  if (target !== 'all') {
    console.log(
      `\n${paintOut('33', `💡 本次仅卸载了 ${target} 的插件。如需清理全局配置（凭据库/OBS/KooCLI/open-mcp-gateway），请运行 \`npx huaweicloud-devkit uninstall --target all\`。`)}`,
    );
  }
}

function removeKooCliWithMessage(): void {
  const removed = removeKooCli();
  if (removed.length) {
    console.log(`  KooCLI removed: ${removed.join(', ')}`);
  } else {
    console.log('  KooCLI not found (nothing to remove).');
  }
  // The devkit receipt must not outlive the binary it attributes: a stale
  // receipt would make a later `dep uninstall hcloud` delete a binary the
  // user reinstalled themselves at the same path (the manual instructions
  // teach exactly that path). The clear is gated on the attributed binary
  // actually being gone: removeKooCli only touches ~/.local/bin/hcloud,
  // ~/hcloud/hcloud[.exe], and ~/.hcloud — never /usr/local/bin/hcloud, the
  // darwin install location — so on macOS the binary survives this pass and
  // burning the receipt here would permanently defeat the escape hatch the
  // uninstall refusal points at. Best-effort like every other cleanup step:
  // receipt hygiene must never abort the uninstall.
  try {
    const receipt = readReceipt('hcloud');
    if (receipt?.path && existsSync(receipt.path)) {
      console.log(
        `  ${paintOut('33', `[WARN]`)} Kept the devkit hcloud install receipt: the recorded binary (${receipt.path}) still exists and was not removed by this pass; \`dep uninstall hcloud\` can still remove it.`,
      );
    } else {
      removeReceipt('hcloud');
      console.log('  Cleared the devkit hcloud install receipt.');
    }
  } catch {
    // best-effort receipt hygiene must never abort the uninstall
  }
}

function removeObsConfigWithMessage(): void {
  const removed = removeObsConfig();
  if (removed.length) {
    console.log(`  OBS config removed: ${removed.join(', ')}`);
  } else {
    console.log('  OBS config not found (nothing to remove).');
  }
}

// The gateway's account-level cleanup. The --clean-gateway flag (or an
// interactive yes) is the user's explicit request, so no pack-requirement
// refusal applies — but the receipt gate alone still decides, so devkit
// removes only what it placed and never a user-managed gateway.
function removeGatewayWithMessage(): void {
  const resolved = resolveDependencyCommand(DEPENDENCIES['open-mcp-gateway'].resolution);
  const persistent = resolved !== null && resolved.tier !== 'fallback';
  if (!readReceipt('open-mcp-gateway') && !persistent) {
    console.log('  No devkit-managed Open MCP Gateway found (nothing to remove).');
    return;
  }
  const result = uninstallPlacedDependency('open-mcp-gateway');
  const prefix = result.ok ? '  ' : `  ${paintOut('33', `[WARN]`)} `;
  console.log(`${prefix}${result.message}`);
  for (const line of result.detail ?? []) console.log(`  ${line}`);
}

// Account-level cleanup targets, table-driven so the fourth artifact is one
// entry, not another hand-maintained copy of the selection guards. KooCLI
// and OBS remove files directly; the gateway runs the forced uninstall
// (receipt gate only) because the flag is the user's explicit answer.
interface AccountLevelArtifact {
  /** CLI flag selecting this artifact alone; --clean-global selects every entry. */
  flag: string;
  /** Interactive question, asked only when nothing was pre-selected on argv. */
  question: string;
  /** Line printed when the interactive answer is no. */
  keptLine: string;
  /** zh phrase slotted into the composed non-interactive keep message. */
  keepPhrase: string;
  /** Best-effort removal: prints its own outcome, never fails the uninstall. */
  run: () => void;
}

async function promptGlobalCleanup(): Promise<void> {
  const artifacts: AccountLevelArtifact[] = [
    {
      flag: '--clean-kocli',
      question: '  是否一并删除 KooCLI (hcloud)？(y/N) ',
      keptLine: '  KooCLI kept.',
      keepPhrase: 'KooCLI',
      run: removeKooCliWithMessage,
    },
    {
      flag: '--clean-obs',
      question: '  是否一并删除 OBS 配置 (~/.obsutilconfig)？(y/N) ',
      keptLine: '  OBS config kept.',
      keepPhrase: 'OBS 配置',
      run: removeObsConfigWithMessage,
    },
    {
      flag: '--clean-gateway',
      question: '  是否一并删除 open-mcp-gateway (huaweicloud-open-mcp)？(y/N) ',
      keptLine: '  Open MCP Gateway kept.',
      keepPhrase: 'open-mcp-gateway',
      run: removeGatewayWithMessage,
    },
  ];
  const selected = process.argv.includes('--clean-global')
    ? artifacts
    : artifacts.filter((artifact) => process.argv.includes(artifact.flag));

  // Interactive terminal: ask for every artifact, then act on the answers.
  if (selected.length === 0 && process.stdin.isTTY && process.stdout.isTTY) {
    console.log('\n  —— 全局凭据库已清除，是否一并删除账号级工具？——');
    const answers: boolean[] = [];
    for (const artifact of artifacts) {
      answers.push(/^\s*y\s*$/i.test(await readLineQuestion(artifact.question)));
    }
    for (const [index, artifact] of artifacts.entries()) {
      if (answers[index]) artifact.run();
      else console.log(artifact.keptLine);
    }
    return;
  }

  for (const artifact of selected) artifact.run();

  // No flag and non-interactive: keep them and surface the option.
  if (selected.length === 0) {
    const phrases = artifacts.map((artifact) => artifact.keepPhrase);
    const kept = `${phrases.slice(0, -1).join('、')}与 ${phrases[phrases.length - 1]}`;
    const flags = [...artifacts.map((artifact) => artifact.flag), '--clean-global'].join(' / ');
    console.log(
      `\n${paintOut('33', `已保留 ${kept}（全局凭据库已删除）。如需一并清理，请使用 ${flags} flag，或在交互终端重新执行全局卸载。`)}`,
    );
  }
}

async function cmdStatus(): Promise<void> {
  const scope = parseTarget();
  console.log(BANNER);
  console.log(`HuaweiCloud DevKit Status\n`);

  const sections: Array<{
    name: string;
    run: () => void;
    on: (_target: string) => boolean;
    // Plugin dir the agent's payload lives in; null/absent for CLI-managed
    // codex (no plugin dir to read a version from). Uses the same dir
    // resolvers as cmdVersion so status and version share one source.
    dir?: () => string;
  }> = [
    { name: 'OpenCode', run: opencodeStatus, on: (target) => target === 'opencode' || target === 'all', dir: opencodePluginsDir },
    { name: 'CodeArts', run: codeartsStatus, on: (target) => target === 'codearts' || target === 'all', dir: codeartsPluginsDir },
    {
      name: 'CodeArts Work',
      run: codeartsWorkStatus,
      on: (target) => target === 'codearts-work' || target === 'all',
      dir: codeartsWorkPluginsDir,
    },
    { name: 'WorkBuddy', run: workbuddyStatus, on: (target) => target === 'workbuddy' || target === 'all', dir: workbuddyPluginsDir },
    { name: 'DSH', run: dshStatus, on: (target) => target === 'dsh' || target === 'all', dir: dshPluginsDir },
    { name: 'OfficeAce', run: officeaceStatus, on: (target) => target === 'officeace' || target === 'all', dir: officeacePluginsDir },
    { name: 'Hermes Agent', run: hermesStatus, on: (target) => target === 'hermes' || target === 'all', dir: hermesPluginsDir },
    { name: 'OpenClaw', run: openclawStatus, on: (target) => target === 'openclaw' || target === 'all', dir: openclawPluginsDir },
    { name: 'AtomCode', run: atomcodeStatus, on: (target) => target === 'atomcode' || target === 'all', dir: atomcodePluginsDir },
    { name: 'Codex', run: codexSectionStatus, on: (target) => target === 'codex' || target === 'all' },
    {
      name: 'Codex Desktop',
      run: codexDesktopStatus,
      on: (target) => target === 'codex-desktop' || target === 'all',
      dir: codexDesktopPluginsDir,
    },
  ];

  // Capture each section's output so results can be grouped by install state
  // (installed first) instead of the fixed agent order.
  const originalLog = console.log;
  type InstallState = 'installed' | 'partial' | 'unknown' | 'not';
  const results: Array<{ name: string; lines: string[]; state: InstallState }> = [];
  for (const section of sections) {
    if (!section.on(scope)) continue;
    const lines: string[] = [];
    console.log = (...args: unknown[]) => lines.push(args.map((a) => String(a)).join(' '));
    try {
      section.run();
    } finally {
      console.log = originalLog;
    }
    const plain = lines.join('\n');
    const hasInstalled = /Installed/.test(plain);
    const hasMissing = /Not installed|not found/i.test(plain);
    const state = hasInstalled && hasMissing ? 'partial' : hasInstalled ? 'installed' : hasMissing ? 'not' : 'unknown';
    // An installed section also reports the version actually present in its
    // plugin dir (the same readInstalledVersion cmdVersion uses): an installed
    // dir with a missing/corrupt package.json is marked unknown instead of
    // being mistaken for a version or silently dropped.
    if (hasInstalled && section.dir) {
      const installedVersion = readInstalledVersion(section.dir());
      lines.push(
        installedVersion
          ? `  Version: ${installedVersion}`
          : `  Version: ${paintOut('33', 'unknown (package.json missing or unreadable)')}`,
      );
    }
    results.push({ name: section.name, lines, state });
  }

  const stateOrder: Record<InstallState, number> = { installed: 0, partial: 1, unknown: 2, not: 3 };
  results.sort((a, b) => stateOrder[a.state] - stateOrder[b.state]);

  const namesIn = (state: string): string[] => results.filter((r) => r.state === state).map((r) => r.name);
  const summaryParts: string[] = [];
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

// Every agent whose installer ships the server payload (dist + safety +
// skills + undici + .installed marker) into a plugin dir. Doctor's payload
// checks (MCP server, undici, safety policy, skills tree, restart markers),
// the .installed marker directory (installMarkerDirForTarget), update's
// willPlacePayload, the update dispatch itself (one loop for the
// single-target and all-targets modes), and the native core-skill sync all
// derive from this one table, so a target cannot appear in one check and
// miss another — the atomcode undici miss and the openclaw-wide miss were
// both this drift class. Labels follow the doctor spellings ('Hermes
// Agent', not AGENT_LABELS' 'Hermes'); hints are the per-target restart
// copy. codex is CLI-managed with no plugin dir and stays an explicit
// branch in dispatchUpdateTarget.
type PayloadTarget = {
  id: string;
  label: string;
  dir: () => string;
  update: () => Promise<void>;
  hint: string;
  // Agent-native skill dirs this target's install/update refreshes with the
  // core meta-skills (system-prompt disclosure; non-core skills stay off
  // the native surface so DEVKIT_PACKS gating holds — their disclosure is
  // the MCP catalog plus, on stdio sessions, the skillRoot location the
  // server instructions state at initialize and list_skills carries, both
  // disclosure-level). Absent = no native
  // copies: codex-desktop's plugin-dir skills/ IS server data, and
  // officeace's native surface is the capabilities.json registration
  // 4a030c0 removed.
  nativeSkills?: () => string[];
  // The row's doctor section: the payload triple (server/undici/safety/
  // skills-tree set-equality) plus the receipt-gated native-freshness
  // checks. Every row binds one — the generic payloadDoctorSection, or an
  // agent-owned override (the dsh row's package-root candidate) — so a new
  // row cannot appear without its doctor coverage.
  doctor: PayloadDoctorBinding;
};

const PAYLOAD_TARGETS: readonly PayloadTarget[] = [
  {
    id: 'opencode',
    label: 'OpenCode',
    dir: opencodePluginsDir,
    update: () => deployOpenCode('update'),
    hint: 'MCP 工具在重启 OpenCode 会话后才生效。',
    nativeSkills: () => [opencodeSkillsDir()],
    doctor: payloadDoctorSection,
  },
  {
    id: 'codex-desktop',
    label: 'Codex Desktop',
    dir: codexDesktopPluginsDir,
    update: () => deployCodexDesktop('update'),
    hint: 'MCP 工具在重启 Codex Desktop 会话后才生效。',
    doctor: payloadDoctorSection,
  },
  {
    id: 'codearts',
    label: 'CodeArts',
    dir: codeartsPluginsDir,
    update: () => deployCodeArts('update'),
    hint: 'MCP 工具在重启 CodeArts 会话后才生效。',
    // Mirrors registerCodeartsMcp: user level plus the project dir of the
    // tree the install runs in.
    nativeSkills: () => [codeartsSkillsDir(), codeartsProjectSkillsDir()],
    doctor: payloadDoctorSection,
  },
  {
    id: 'codearts-work',
    label: 'CodeArts Work',
    dir: codeartsWorkPluginsDir,
    update: () => deployCodeArtsWork('update'),
    hint: 'MCP 工具在重启 CodeArts Work 会话后才生效。',
    nativeSkills: () => [codeartsWorkSkillsDir()],
    doctor: payloadDoctorSection,
  },
  {
    id: 'workbuddy',
    label: 'WorkBuddy',
    dir: workbuddyPluginsDir,
    update: () => deployWorkBuddy('update'),
    hint: 'MCP 工具在重启 WorkBuddy 会话后才生效。',
    nativeSkills: () => [workbuddySkillsDir()],
    doctor: payloadDoctorSection,
  },
  {
    id: 'dsh',
    label: 'DSH',
    dir: dshPluginsDir,
    update: () => deployDsh('update'),
    hint: 'Restart the DSH session for changes to take effect.',
    nativeSkills: () => [dshSkillsDir()],
    // The dsh row's own binding: the generic triple plus the DSH
    // package-root skills-tree candidate (agents/dsh-patch.ts).
    doctor: dshPayloadDoctorSection,
  },
  {
    id: 'officeace',
    label: 'OfficeAce',
    dir: officeacePluginsDir,
    update: updateOfficeAce,
    hint: '打开连接器 → 我的连接器 → huaweicloud-devkit → 连接 → 回到对话 → 输入框开启连接器',
    doctor: payloadDoctorSection,
  },
  {
    id: 'hermes',
    label: 'Hermes Agent',
    dir: hermesPluginsDir,
    update: () => deployHermes('update'),
    hint: 'Restart Hermes Agent for changes to take effect.',
    nativeSkills: () => [hermesSkillsDir()],
    doctor: payloadDoctorSection,
  },
  {
    id: 'openclaw',
    label: 'OpenClaw',
    dir: openclawPluginsDir,
    update: () => deployOpenClaw('update'),
    hint: 'Restart OpenClaw for changes to take effect.',
    // ~/.agents/skills is shared with opencode's loader; Phase 0 measured
    // opencode deduplicating by name across both dirs, so the overlap
    // costs no duplicate disclosure.
    nativeSkills: () => [openclawSkillsDir()],
    doctor: payloadDoctorSection,
  },
  {
    id: 'atomcode',
    label: 'AtomCode',
    dir: atomcodePluginsDir,
    update: () => deployAtomCode('update'),
    hint: 'Restart the AtomCode session for changes to take effect.',
    nativeSkills: () => [atomcodeSkillsDir()],
    doctor: payloadDoctorSection,
  },
];

// Table bindings for the payload seam: PAYLOAD_TARGETS is the one place the
// rows exist, and install-payload.ts takes them as a parameter to stay a
// leaf module. officeace's dir joins as the foreign scan surface (scanned,
// never managed — its registration face is capabilities.json).
function nativeSkillDirs(): string[] {
  return nativeSkillDirsOf(PAYLOAD_TARGETS, [officeaceSkillsDir()]);
}

function nativeSyncDirs(): Set<string> {
  return nativeSyncDirsOf(PAYLOAD_TARGETS);
}

function syncNativeSkillsForTarget(target: string): void {
  syncNativeSkillsForRow(PAYLOAD_TARGETS, target);
}

function cleanupNativeDirs(): number {
  return cleanupNativeDirsOf(PAYLOAD_TARGETS, [officeaceSkillsDir()]);
}

function removeOwnedSkillsFrom(dir: string): number {
  return removeOwnedSkillsFromIn(dir, nativeSyncDirs(), dshSkillsDir());
}

async function cmdDoctor(): Promise<void> {
  console.log(BANNER);
  console.log('HuaweiCloud DevKit Doctor\n');

  let pass = 0,
    warn = 0,
    fail = 0;

  function check(label: string, ok: boolean, msg: string): void {
    if (ok) {
      console.log(`  ${paintOut('32', `[PASS]`)} ${label}`);
      pass++;
    } else {
      console.log(`  ${paintOut('31', `[FAIL]`)} ${label} — ${msg}`);
      fail++;
    }
  }

  // The reporter every extracted doctor section emits through — the single
  // source of the [PASS]/[WARN]/[INFO]/[SKIP] line shapes and the counters.
  const ctx: DoctorReporter = {
    check,
    pass: (line) => {
      console.log(`  ${paintOut('32', `[PASS]`)} ${line}`);
      pass++;
    },
    warn: (line) => {
      console.log(`  ${paintOut('33', `[WARN]`)} ${line}`);
      warn++;
    },
    info: (line) => {
      console.log(`  ${paintOut('36', `[INFO]`)} ${line}`);
    },
    skip: (line) => {
      console.log(`  ${paintOut('33', `[SKIP]`)} ${line}`);
    },
    raw: (line) => {
      console.log(line);
    },
    countWarn: (count) => {
      warn += count;
    },
  };

  // Node.js — the same 22.19 floor engines declares (undici 8.12.3's
  // engines, covering the build chain's 22.18 type-stripping requirement);
  // a 22.0-22.18 Node must FAIL, not PASS.
  const nodeParts = process.versions.node.split('.').map(Number);
  const nodeOk = nodeParts[0]! > 22 || (nodeParts[0]! === 22 && nodeParts[1]! >= 19);
  check('Node.js >= 22.19', nodeOk, 'Run: nvm install 22.19 && nvm use 22.19');

  // State directory — gateway pack state, approval tokens, S1 writes and
  // update state all write here. A read-only home falls back to an
  // agent-owned dir (state-dir.ts); the fallback is a warning, not a failure.
  const configBase = huaweiConfigBase();
  const stateBase = devkitStateBase();
  const stateDisplay = displayStatePath(stateBase);
  if (stateBase === configBase) {
    check(
      `State directory writable (${stateDisplay})`,
      probeWritableDir(stateBase),
      'Fix permissions, or set HUAWEICLOUD_STATE_DIR to a writable path',
    );
  } else if (probeWritableDir(stateBase)) {
    ctx.warn(
      `State directory fallback: ${stateDisplay} (${displayStatePath(configBase)} is not writable; set HUAWEICLOUD_STATE_DIR to pin it)`,
    );
  } else {
    check(`State directory writable (${stateDisplay})`, false, 'Set HUAWEICLOUD_STATE_DIR to a writable path');
  }

  // MCP server — derived from the per-row doctor bindings (one membership
  // table for every payload check in this doctor run). The bindings run the
  // pure triple probes here; their native-freshness halves run late, after
  // the skills-tree check, exactly where their warnings printed inline
  // before the extraction.
  const shared: DoctorSharedState = {
    expectedSkills: shippedSkillRoster(),
    corePack: tryCoreSkillNames(),
    owned: devkitOwnedSkillNames(),
    syncDirs: nativeSyncDirs(),
  };
  const sections = PAYLOAD_TARGETS.map((row) => row.doctor(row, shared));
  const installedPayload = PAYLOAD_TARGETS.find((_target, index) => sections[index]!.triple.server);
  const mcpOk = installedPayload !== undefined;
  const mcpTarget = installedPayload ? installedPayload.label : '';
  check('MCP server installed', mcpOk, 'Run: npx huaweicloud-devkit install');

  if (mcpOk) {
    check(`MCP server can start (${mcpTarget})`, true, '');
  }

  const undiciOk = sections.some((section) => section.triple.undici);
  check('Runtime deps (undici) installed', undiciOk, 'Run: npx huaweicloud-devkit install');

  const safetyOk = sections.some((section) => section.triple.safety);
  check('Safety policy installed', safetyOk, 'Run: npx huaweicloud-devkit install');

  // The integrity unit's layer 3: per-row comparison of the deployed
  // classifier files against the receipt the placement seam wrote. A row
  // with no payload stays silent; a payload without a receipt WARNs (a
  // pre-integrity install); drift FAILs with the reinstall remediation.
  for (const section of sections) section.integrity(ctx);

  // Secret vault — custody tier and inventory only; doctor never decrypts.
  try {
    const custody = custodyReport();
    if (custody.initialized) {
      const count = vaultList().length;
      check(`Secret vault ready (${custody.tier} custody, ${count} secret(s))`, true, '');
    } else {
      console.log(
        `  ${paintOut('33', `[SKIP]`)} Secret vault not initialized (optional; run npx huaweicloud-devkit secret set secret://<scope>/<name> --file <path>)`,
      );
    }
  } catch (error) {
    // A failing keychain tier on a machine that never initialized the vault
    // (secret-tool on PATH, no daemon) is the documented headless shape —
    // not a red failure for an unused optional feature.
    const code = (error as { code?: string }).code;
    const hasRecords = (() => {
      try {
        return vaultList().length > 0;
      } catch {
        return false;
      }
    })();
    if (code === 'VAULT_CUSTODY_READ_FAILED' && !hasRecords) {
      console.log(
        `  ${paintOut('33', `[SKIP]`)} Secret vault not initialized (keychain backend currently unreadable; nothing stored)`,
      );
    } else {
      check('Secret vault', false, error instanceof Error ? error.message : String(error));
    }
  }

  const hookConfigPath = join(PLUGIN_ROOT, 'hooks', 'hooks.json');
  const hookNodePath = join(PLUGIN_ROOT, 'hooks', 'huaweicloud-safety.mjs');
  let hookConfigUsesNode = false;
  let hookConfigUsesPython = false;
  try {
    const hookConfigText = readFileSync(hookConfigPath, 'utf8');
    hookConfigUsesNode = hookConfigText.includes('huaweicloud-safety.mjs') && /\bnode\b/.test(hookConfigText);
    hookConfigUsesPython = /\bpython3?\b/.test(hookConfigText);
  } catch {
    // unreadable hooks.json leaves both flags false — the check reports its advice
  }
  check(
    'Safety hook runtime (Node)',
    existsSync(hookNodePath) && hookConfigUsesNode && !hookConfigUsesPython,
    'hooks/hooks.json should invoke node hooks/huaweicloud-safety.mjs, not python3',
  );

  // MCP config — every agent-owned candidate in chain order; the first hit
  // wins (each candidate lives in its agent module, next to the config file
  // it reads; a corrupt or absent config skips that candidate).
  let mcpCfgTarget: string | null = null;
  for (const candidate of [
    opencodeDoctorMcpConfigured,
    codexDesktopDoctorMcpConfigured,
    codeartsDoctorMcpConfigured,
    codeartsWorkDoctorMcpConfigured,
    workbuddyDoctorMcpConfigured,
    dshDoctorMcpConfigured,
    officeaceDoctorMcpConfigured,
    hermesDoctorMcpConfigured,
    atomcodeDoctorMcpConfigured,
    openclawDoctorMcpConfigured,
  ]) {
    mcpCfgTarget = candidate();
    if (mcpCfgTarget !== null) break;
  }
  const mcpConfigured = mcpCfgTarget !== null;
  check(
    'MCP configured',
    mcpConfigured,
    mcpCfgTarget ? `Found in ${mcpCfgTarget} config` : 'Run: npx huaweicloud-devkit install',
  );

  // OpenCode-only installer seams — the skills-tree permission check (the
  // section in agents/opencode.ts owns the per-glob kept/missing
  // evaluation) and the ASK approval posture check (the same file owns the
  // client-rule/server-env pair evaluation).
  if (installedPayload?.id === 'opencode') {
    opencodeDoctorSeam(ctx);
    opencodeDoctorAskRule(ctx);
    opencodeDoctorSafetyGate(ctx);
  }

  // The codex client yield (PR-5): the per-tool approval_mode blocks the
  // devkit payload's .mcp.json carries (agents/codex-config.ts records why
  // the yield lives there, never in the user's config.toml). The row gates
  // itself on the machine's codex relationship (no payload, no plugin, no
  // desktop registration → silent), so it adds nothing to a codex-less
  // doctor run. The desktop registration bit comes from the candidate the
  // shell already probed above — passed in so the row never probes twice.
  codexDoctorApprovalRow(ctx, codexDesktopDoctorMcpConfigured() !== null);

  // Session standing consents (PR-3a's S3): the "remember for this
  // session" grants the elicitation form's tick recorded in the ask-mode
  // consent ledger. Listing only, zero rows print nothing: a clean home's
  // doctor output stays byte-identical. A row is a RECORD of a grant the
  // user ticked — the grant's operative lifetime is the devkit server
  // process (it forgets on restart, fail-closed), so the line names what
  // was consented and when, never a live permission claim.
  try {
    const standing = readConsentEvents().filter((event) => event.scope === 'session');
    if (standing.length > 0) {
      ctx.info('Session standing consents recorded in the consent ledger (each dies with the devkit server process):');
      for (const grant of standing) {
        console.log(
          `        ${grant.tool} — args hash ${grant.argsHash.slice(0, 16)}, granted ` +
            `${new Date(grant.grantedAt).toISOString()}, evidence ${grant.evidence}`,
        );
      }
    }
  } catch {
    // An unreadable ledger is not a health failure: doctor lists state, it
    // never gates on it.
  }

  // Hermes MCP Python SDK (only checked when Hermes config is found).
  hermesDoctorSdkCheck(ctx, mcpCfgTarget);

  // hcloud CLI
  const hcloudProbe = probeHcloud();
  const hcloudBin = hcloudProbe.executable;
  const hcloudOk = hcloudProbe.ok;
  check('hcloud CLI installed', hcloudProbe.installed, hcloudProbeNextStep(hcloudProbe));
  if (!hcloudProbe.installed) {
    // #900: the table action is executable but generic; the state-correct
    // guidance (background auto-install may be running — retry shortly, no
    // agent restart, install log path) rides in the raw channel.
    console.log(`        ${hcloudProbeRaw(hcloudProbe)}`);
  }
  if (hcloudProbe.status === 'sandbox_home_failure') {
    warn++;
    console.log(`  ${paintOut('33', `[WARN]`)} hcloud cannot resolve the Windows user home in this agent sandbox.`);
    console.log(`        ${hcloudProbeNextStep(hcloudProbe)}`);
    console.log(`        ${hcloudProbeRaw(hcloudProbe)}`);
  } else if (hcloudProbe.status === 'privacy_pending') {
    warn++;
    console.log(`  ${paintOut('33', `[WARN]`)} KooCLI privacy agreement is pending.`);
    console.log(`        ${hcloudProbeNextStep(hcloudProbe)}`);
    console.log(`        ${hcloudProbeRaw(hcloudProbe)}`);
  }

  const kooCliTarget = getKooCliVersion();
  if (hcloudOk && kooCliTarget) {
    const installed = hcloudProbe.installedVersion;
    if (installed && compareVersion(installed, kooCliTarget) !== 0) {
      warn++;
      console.log(
        `  ${paintOut('33', `[WARN]`)} KooCLI version mismatch: installed ${installed}, this plugin is paired with ${kooCliTarget}.`,
      );
      console.log(
        `        Reinstall the pinned version: curl -LO "${kooCliDownloadBase()}/huaweicloud-cli-linux-amd64.tar.gz" (or your platform's package), or run \`npx huaweicloud-devkit install-hcloud\`.`,
      );
    }
  }

  // CodeArts sandbox mode warning
  const sandboxMode = detectCodeartsSandbox();
  if (sandboxMode === 'sandbox') {
    console.log(`  ${paintOut('33', `[WARN]`)} 检测到码道沙箱模式 (bash_mode: sandbox)`);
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

  // Skills are server data disclosed over MCP: the health signal is the
  // tree sitting in an installed plugin dir, never agent-native dirs. The
  // tree check is decoupled from the bundled server (the Hermes clone flow
  // --skip-mcp-server ships skills without dist), and the DSH
  // npm-in-profile package root joins the candidates through the dsh row's
  // doctor binding (that layout resolves skills from the package root).
  // Set equality against the shipped manifest, not a count floor and not a
  // one-direction subset: verifySkillTree (boot) rejects missing, hollow
  // (name present, SKILL.md absent), and unclaimed entries, so doctor must
  // fail any payload the server would refuse to start — doctor's listing
  // is the same shared predicate the boot guard uses. The expected roster
  // is a file the build wrote beside the tree, so a candidate listing can
  // never trivially validate itself.
  const skillsTreeOk = shared.expectedSkills.length > 0 && sections.some((section) => section.triple.skillsTree);
  check(
    'Skills tree (server data; MCP catalog + stdio skillRoot instructions)',
    skillsTreeOk,
    'Run: npx huaweicloud-devkit install (from a git checkout: npm run build first)',
  );

  // Native disclosure: the stale-copy scan over every native dir plus the
  // per-row receipt-gated freshness checks, all through the reporter (the
  // extracted bodies live in src/doctor-native.ts and the row bindings).
  if (shared.corePack === null) {
    ctx.warn('skills tree or manifest lacks usable core-pack info — re-run: npx huaweicloud-devkit install');
  } else {
    scanStaleNativeCopies(ctx, nativeSkillDirs(), shared.corePack, shared.owned, shared.syncDirs);
    for (const section of sections) section.nativeFreshness(ctx);
  }

  // Pack status — the doctor face of the packs family
  // (packs-cli/doctor.ts), rendered from the same packUnionReport()
  // derivation provisioning, `dep status`, and `dep uninstall` use.
  renderPacksDoctorSection(ctx, packUnionReport());

  const proxyConfig = readProxyConfig();
  const proxyEnv: string | undefined =
    process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy;
  if (proxyConfig || proxyEnv) {
    const source = proxyEnv ? 'env' : 'file';
    const proxyUrl = proxyEnv || proxyConfig?.https_proxy || proxyConfig?.http_proxy;
    console.log(`  ${paintOut('36', `[INFO]`)} Proxy configured (${source}): ${proxyUrl}`);
  }

  console.log(`\nResults: ${pass} pass, ${warn} warn, ${fail} fail`);

  if (mcpConfigured && !hcloudOk) {
    console.log(
      `\n${paintOut('33', `MCP is configured but hcloud is not installed. Install hcloud then restart your session.`)}`,
    );
  }
  if (fail > 0) {
    console.log(`${paintOut('33', `Fix failures above, then restart your session.`)}`);
    // A FAIL line is the command's verdict, so CI and scripts can gate on the
    // exit code: a doctor that prints [FAIL] and exits 0 is not a check.
    process.exitCode = 1;
  }
  if (fail === 0 && mcpConfigured) {
    console.log(`\n${paintOut('32', `All checks passed.`)} You can now describe your Huawei Cloud task`);
  }

  // Detect "installed but not restarted" — every payload target's marker,
  // derived from the same table as the checks above.
  for (const target of PAYLOAD_TARGETS) {
    if (existsSync(join(target.dir(), '.installed'))) {
      console.log(paintOut('1;31', `\n╔══════════════════════════════════════════╗`));
      console.log(paintOut('1;31', `║  请重启 ${target.label}！MCP 工具尚未激活     ║`));
      console.log(paintOut('1;31', `║  关闭当前会话 → 重新打开即可             ║`));
      console.log(paintOut('1;31', `╚══════════════════════════════════════════╝`));
      break;
    }
  }
}

async function cmdUpdate(): Promise<void> {
  console.log(BANNER);
  resolvePacksFlag(); // fail fast on bogus --packs before any file is copied
  const target = parseTarget();
  checkNode();
  await checkForUpdate();
  // Reconcile the native dirs only when this run will actually place the new
  // payload somewhere. A target whose server is absent gets "Not installed"
  // below; purging its (only) skill copies first would destroy them with no
  // replacement. codex has no native skill dir, so its null marker skips the
  // cleanup harmlessly.
  const markerDir = installMarkerDirForTarget(target);
  const willPlacePayload =
    target === 'all'
      ? PAYLOAD_TARGETS.some((t) => mcpServerInstalled(t.dir()))
      : markerDir !== null && mcpServerInstalled(markerDir);
  if (willPlacePayload) {
    const purged = cleanupNativeDirs();
    if (purged > 0)
      console.log(
        `  Cleaned ${purged} stale native skill cop${purged === 1 ? 'y' : 'ies'} (pre-MCP residue or retired names)`,
      );
  }

  // Provision only when at least one target actually updated: the per-target
  // "Not installed" early-returns below must not trigger a provisioning pass
  // for a machine where nothing changed.
  const updated = await dispatchUpdateTarget(target);
  if (updated && !hasCliFlag('--skip-binaries')) {
    await provisionPackBinaries();
  }
}

// The per-target update dispatch, one loop over PAYLOAD_TARGETS for both
// the single-target and all-targets modes. codex is the one genuine
// variant — CLI-managed, no plugin dir — and keeps explicit branches:
// single-target hard-fails on a missing CLI, all-targets probes plugin
// state and silently skips. Returns true when at least one target actually
// updated (drives the post-update provisioning pass); false on the
// per-target "Not installed" early-returns.
async function dispatchUpdateTarget(target: string): Promise<boolean> {
  if (target === 'codex') {
    if (!hasCodexCLI()) {
      console.log(`  ${paintOut('31', `Codex CLI not found.`)}`);
      if (process.platform === 'win32') {
        console.log(`  ${paintOut('33', `Tip: use --target codex-desktop for Codex Desktop on Windows`)}`);
      }
      console.log(`  ${paintOut('31', `Install Codex CLI: https://github.com/openai/codex-cli`)}`);
      process.exitCode = 1;
      return false;
    }
    console.log('[Codex]');
    installCodex();
    console.log(`\n${paintOut('32', `Update complete.`)}`);
    console.log(`${paintOut('33', `Restart the Codex session for changes to take effect.`)}`);
    return true;
  }

  const all = target === 'all';
  let updatedAny = false;
  for (const row of PAYLOAD_TARGETS) {
    if (!all && row.id !== target) continue;
    if (!mcpServerInstalled(row.dir())) {
      if (!all) {
        console.log(`${paintOut('33', `Not installed. Use "install" command first.`)}`);
        return false;
      }
      continue;
    }
    // Historical label layout: in all-targets mode every label except
    // opencode's (the table's first row) prints with a leading blank line.
    console.log(`${all && row.id !== 'opencode' ? '\n' : ''}[${row.label}]`);
    await row.update();
    syncNativeSkillsForTarget(row.id);
    updatedAny = true;
    if (!all) {
      console.log(`\n${paintOut('32', `Update complete.`)}`);
      console.log(`${paintOut('33', `${row.hint}`)}`);
      return true;
    }
  }
  if (all) {
    if (codexStatus()) {
      console.log('\n[Codex]');
      installCodex();
      updatedAny = true;
    }
    if (!updatedAny) {
      console.log(`${paintOut('33', `Not installed. Use "install" command first.`)}`);
      return false;
    }
    console.log(`\n${paintOut('32', `Update complete.`)}`);
    console.log(`${paintOut('33', `MCP 工具在重启各 agent 会话后才生效。`)}`);
    return true;
  }
  return false;
}

async function cmdReinstall(): Promise<void> {
  console.log(BANNER);
  if (!(await confirm('This will remove and reinstall all HuaweiCloud DevKit files. Continue?'))) {
    console.log('Cancelled.');
    return;
  }
  markConfirmed();
  await cmdUninstall({ fromReinstall: true });
  console.log('');
  await cmdInstall();
}

async function cmdInstallHcloud(): Promise<void> {
  console.log(BANNER);
  // Thin wrapper: the platform installer lives in src/dep/installers/hcloud.ts
  // (installKooCli), shared with install-time provisioning; this command
  // owns the banner and the trailing credentials note. For a TTY user the
  // output is indistinguishable from the pre-extraction command.
  await installKooCli({ tty: process.stdin.isTTY === true && process.stdout.isTTY === true });
  console.log('\nAfter install, set HCLOUD_BIN if hcloud is not on PATH.');
  console.log(`\n${paintOut('1;33', `=== Configure credentials SAFELY ===`)}`);
  console.log('  Unified credentials (recommended): npx huaweicloud-devkit auth init');
  console.log('  NEVER: hcloud configure set --cli-access-key=xxx  (AK/SK in shell history!)');
  console.log('\nThen run: npx huaweicloud-devkit doctor');
}

function readInstalledVersion(pluginsDir: string): string | null {
  const p = join(pluginsDir, 'package.json');
  if (!existsSync(p)) return null;
  try {
    const v: unknown = asRecord(JSON.parse(readFileSync(p, 'utf8'))).version;
    return typeof v === 'string' && v ? v : null;
  } catch {
    return null;
  }
}

function cmdVersion(): void {
  console.log(`HuaweiCloud DevKit CLI: ${pkgVersion}`);

  const agents: Array<[string, string]> = [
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
  const installed: Array<[string, string]> = [];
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

// Dependency tooling: `dep status` renders the catalog rows for the current
// effective pack union; `dep install <id...>` runs the named installers
// (multi-id is the one-line heal for the no-Python-toolchain machines),
// bypassing policy; `dep uninstall <id>` is receipt-gated (see
// dep/provision.ts) and refuses while the effective pack union still
// requires the id.
function cmdDepStatus(): void {
  const report = packUnionReport();
  renderUnknownPackIds(report);
  const union = report.union;
  const deps = requiredDependencies(union);
  console.log(`Dependency status (effective packs: ${union.size})`);
  if (deps.size === 0) {
    console.log('  No pack binaries required.');
    return;
  }
  for (const id of DEPENDENCY_IDS.filter((entry) => deps.has(entry))) {
    const spec = DEPENDENCIES[id];
    if (spec.kind === 'sandbox-resident') {
      console.log(
        `  ${id.padEnd(18)} kind=sandbox-resident  (lives inside the cloud sandbox; the host never manages it)`,
      );
      continue;
    }
    const resolved = resolveDependencyCommand(spec.resolution);
    const tierText = resolved ? `tier=${resolved.tier} (${resolved.command})` : 'unresolved';
    console.log(`  ${id.padEnd(18)} kind=${spec.kind}  policy=${spec.installPolicy}  ${tierText}`);
    if (!resolved) {
      console.log(`    ${spec.installHint}`);
    }
  }
}

async function cmdDepInstall(): Promise<void> {
  // Multi-id: `dep install gaussdb-mcp supabase-mgr-mcp supabase-data-mcp`
  // is the one-line heal for the no-Python-toolchain machines the default-on
  // proxy packs land on. Each id runs its own installer sequentially; a
  // failure marks the exit code but does not stop the remaining ids.
  const ids = process.argv.slice(4);
  const valid = new Set<string>(DEPENDENCY_IDS);
  const unknown = ids.filter((id) => !valid.has(id));
  if (ids.length === 0 || unknown.length > 0) {
    const first = unknown[0] ?? ids[0] ?? '(missing)';
    console.error(`Unknown dependency id: ${first}`);
    console.error(`Valid dependency ids: ${DEPENDENCY_IDS.join(', ')}`);
    process.exitCode = 1;
    return;
  }
  for (const id of ids) {
    // The explicit install path bypasses installPolicy on purpose — the
    // command is the user's answer — including non-TTY: scripted CI installs
    // download for real (the policy loop's non-TTY refusal is provisioning
    // policy, not installer mechanics).
    const installer = installerFor(id as DependencyId);
    if (!installer) {
      console.error(`${id} ships inside the cloud sandbox; the host never installs or removes it.`);
      process.exitCode = 1;
      continue;
    }
    const tty = process.stdin.isTTY === true && process.stdout.isTTY === true;
    if (installer.kind === 'cli') {
      const ok = await installer.install({ tty });
      if (!ok) process.exitCode = 1;
      continue;
    }
    const result = await installer.install();
    if (!result.ok) process.exitCode = 1;
  }
}

function cmdDepUninstall(): void {
  const id = process.argv[4];
  if (!id || !(DEPENDENCY_IDS as readonly string[]).includes(id)) {
    console.error(`Unknown dependency id: ${id ?? '(missing)'}`);
    console.error(`Valid dependency ids: ${DEPENDENCY_IDS.join(', ')}`);
    process.exitCode = 1;
    return;
  }
  const report = packUnionReport();
  renderUnknownPackIds(report);
  const result = uninstallDependency(id as DependencyId, {
    enabledPacks: report.union,
    carriers: report.carriers,
  });
  if (result.ok) {
    console.log(result.message);
    for (const line of result.detail ?? []) console.log(line);
    return;
  }
  console.error(result.message);
  for (const line of result.detail ?? []) console.error(line);
  process.exitCode = 1;
}

async function cmdDep(): Promise<void> {
  const sub = process.argv[3];
  if (sub === 'status') {
    cmdDepStatus();
    return;
  }
  if (sub === 'install') {
    await cmdDepInstall();
    return;
  }
  if (sub === 'uninstall') {
    cmdDepUninstall();
    return;
  }
  console.error('Usage: npx huaweicloud-devkit dep <status | install <id> | uninstall <id>>');
  console.error(`Valid dependency ids: ${DEPENDENCY_IDS.join(', ')}`);
  process.exitCode = 1;
}

async function main(): Promise<void> {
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
    case 'dep':
      await cmdDep();
      break;
    case 'packs':
      cmdPacks();
      break;
    case 'auth':
      await cmdAuth();
      break;
    case 'secret':
      process.exitCode = runSecretCommand(process.argv.slice(3));
      break;
    case 'approve':
      process.exitCode = await runApproveCommand(process.argv.slice(3), createProcessApproveIo());
      break;
    case 'pin':
      process.exitCode = await runPinCommand(process.argv.slice(3), createProcessApproveIo());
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
        'Usage: npx huaweicloud-devkit <command> [--target <opencode|codex|codearts|codearts-work|workbuddy|dsh|officeace|hermes|openclaw|atomcode|all>]\n',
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
      console.log('  dep          Dependency tooling: status | install <id> | uninstall <id>');
      console.log('  packs        Post-install pack surface: status | enable <ids> | disable <ids> | all');
      console.log('  auth         Manage unified auth: init | sync | status | reconcile');
      console.log('  secret       Encrypted secret vault: set | get | list | rm | exec');
      console.log('  proxy        Manage proxy config: init | show | clear');
      console.log('  version      Print CLI version and installed plugin version per agent');
      console.log('  help         Show this help');
      console.log('\nOptions:');
      console.log(
        '  --target     Target agent: opencode (default), codex, codearts, codearts-work, workbuddy, dsh, officeace, hermes, openclaw, atomcode, all',
      );
      console.log(
        '  --packs      Install-time pack selection: <id,id,...> or "all" (writes the full explicit list). Writes DEVKIT_PACKS into the agent MCP config env; existing user values are kept',
      );
      console.log('  --skip-binaries   (with: install/update) skip provisioning host binaries for enabled packs');
      console.log('  --version    Print CLI version and installed plugin version per agent');
      console.log('  --clean-kocli    (with: uninstall --target all) also remove KooCLI');
      console.log('  --clean-obs      (with: uninstall --target all) also remove OBS config');
      console.log(
        '  --clean-gateway  (with: uninstall --target all) also remove the devkit-installed open-mcp-gateway',
      );
      console.log(
        '  --clean-global   (with: uninstall --target all) also remove KooCLI + OBS config + open-mcp-gateway',
      );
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
      console.log('  npx huaweicloud-devkit install --target opencode --packs sandbox');
      console.log('  npx huaweicloud-devkit packs status');
      console.log('  npx huaweicloud-devkit packs enable sandbox,obs');
      console.log('  npx huaweicloud-devkit dep status');
      console.log('  npx huaweicloud-devkit dep install hcloud');
      console.log('  npx huaweicloud-devkit dep uninstall hcloud');
      console.log('  npx huaweicloud-devkit auth init');
      console.log('  npx huaweicloud-devkit auth sync --target all');
      console.log('  npx huaweicloud-devkit auth status --target all');
      console.log('  npx huaweicloud-devkit proxy init');
      console.log('  npx huaweicloud-devkit proxy show');
      break;
  }
}

main().catch((error: unknown) => {
  console.error(`${paintErr('31', `Error: ${errorMessage(error)}`)}`);
  process.exit(1);
});
