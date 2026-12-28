// The OfficeAce agent module, split for the complex-file bar: this file
// keeps the capabilities.json skill-entry cleanup and the
// install/update/uninstall/status lifecycle. The capabilities-dir path
// family (env/marker/skip ordering) lives in officeace-paths.ts (the shared
// leaf), the sqlite module surface + readers in agents/officeace-sqlite.ts,
// and the connector-row write/remove domain logic in
// agents/officeace-registry.ts.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

import {
  officeaceCapabilitiesDir,
  officeaceCapabilitiesDirSafe,
  officeaceCapabilitiesFile,
  officeacePluginsDir,
  officeaceSkillsDir,
  writeOfficeaceRootMarker,
} from '../officeace-paths.ts';
import { asRecord } from '../lib/as-record.ts';
import {
  copyServerPayload,
  devkitOwnedSkillNames,
  installRuntimeDeps,
  payloadStatusLines,
  removeIfExists,
  removeSkillsDirIfEmpty,
} from '../install-payload.ts';
import { officeaceSqlitePath, openOfficeaceDb } from './officeace-sqlite.ts';
import { ensureOfficeaceMcpInSqlite, removeOfficeaceMcpFromSqlite } from './officeace-registry.ts';
import { paintOut } from '../lib/color.ts';

// Doctor: the OfficeAce MCP-configured candidate — the capabilities.json
// registration face (the sqlite connector registry is the packs slot's read,
// joined through PACK_SLOTS' officeace row).
export function officeaceDoctorMcpConfigured(): string | null {
  const officeaceCfg = officeaceCapabilitiesFile();
  if (!existsSync(officeaceCfg)) return null;
  try {
    const cfg = asRecord(JSON.parse(readFileSync(officeaceCfg, 'utf8')));
    const capabilities: unknown[] = Array.isArray(cfg.capabilities) ? cfg.capabilities : [];
    if (capabilities.some((c) => asRecord(c).id === 'huaweicloud-devkit' && asRecord(c).type === 'mcp')) {
      return 'OfficeAce';
    }
  } catch {
    // corrupt capabilities file skips this candidate — the probe continues
  }
  return null;
}

// capabilities.json is written back verbatim apart from the managed entries, so
// every non-`capabilities` field stays unknown and round-trips untouched.
interface OfficeaceCapabilitiesConfig {
  capabilities?: unknown;
}

function toCapabilitiesConfig(value: unknown): OfficeaceCapabilitiesConfig {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function writeCapabilitiesJson(config: OfficeaceCapabilitiesConfig): void {
  mkdirSync(officeaceCapabilitiesDirSafe(), { recursive: true });
  writeFileSync(officeaceCapabilitiesFile(), JSON.stringify(config, null, 2));
}

function removeOfficeaceSkillCapabilities(): void {
  const capFile = officeaceCapabilitiesFile();
  if (!existsSync(capFile)) return;
  let config: OfficeaceCapabilitiesConfig;
  try {
    config = toCapabilitiesConfig(JSON.parse(readFileSync(capFile, 'utf8')));
  } catch {
    return;
  }
  if (!Array.isArray(config.capabilities)) return;
  // Ownership-precise: only skill-type entries whose id the shipped skills
  // tree still carries (huaweicloud-core is a tree dir, so it is covered).
  // A user's own custom entry sharing the huawei* prefix — or a non-skill
  // capability — must survive; same manifest discipline as the native-dir
  // purge, never a prefix glob.
  const owned = devkitOwnedSkillNames();
  const capabilities: unknown[] = config.capabilities;
  const origLen = capabilities.length;
  const filtered = capabilities.filter((c) => {
    const cap = asRecord(c);
    const capId: unknown = cap.id;
    return !(cap.type === 'skill' && typeof capId === 'string' && owned.has(capId));
  });
  if (filtered.length !== origLen) {
    config.capabilities = filtered;
    writeCapabilitiesJson(config);
    console.log(`  Skill capabilities cleaned: ${capFile}`);
  }
}

async function promptOfficeaceInstallDir(): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const ask = (q: string): Promise<string> => new Promise((resolve) => rl.question(q, resolve));
  while (true) {
    const path = (await ask('  Install directory: ')).trim();
    if (!path) {
      console.log(`  ${paintOut('33', `Path cannot be empty.`)}`);
      continue;
    }
    const capFile = join(path, '.office-claw', 'capabilities.json');
    if (existsSync(capFile)) {
      rl.close();
      return path;
    }
    console.log(`  ${paintOut('33', `capabilities.json not found at: ${capFile}`)}`);
    console.log('  Please verify the path and try again.');
  }
}

export async function installOfficeAce(): Promise<void> {
  if (!officeaceCapabilitiesDir()) {
    if (process.stdin.isTTY) {
      console.log(`  ${paintOut('33', `OfficeAce install directory not found automatically.`)}`);
      console.log('  Please enter the OfficeAce install directory.');
      const entered = await promptOfficeaceInstallDir();
      process.env.OFFICE_CLAW_CONFIG_ROOT = join(entered, '.office-claw');
    } else {
      console.log(
        `  ${paintOut('31', `OfficeAce install directory not found. Please set OFFICE_CLAW_CONFIG_ROOT env var and retry.`)}`,
      );
      return;
    }
  }
  const pluginDest = officeacePluginsDir();

  copyServerPayload(pluginDest);

  installRuntimeDeps(pluginDest);
  if (ensureOfficeaceMcpInSqlite() === 'owner-missing') {
    throw new Error(
      'OfficeAce MCP connector registration failed (owner_user_id unavailable). ' +
        'Open OfficeAce, add/enable any connector once, then re-run install.',
    );
  }
  // Prior versions registered native skill entries here; clean them so the
  // capabilities registry carries no pointer at the (server-data) skills.
  removeOfficeaceSkillCapabilities();
  // Persist the resolved root so a later uninstall/update (new process, no
  // OFFICE_CLAW_CONFIG_ROOT env) still targets the same directory (#559).
  const resolvedRoot = officeaceCapabilitiesDir();
  if (resolvedRoot) writeOfficeaceRootMarker(resolvedRoot);
}

export async function updateOfficeAce(): Promise<void> {
  const pluginDest = officeacePluginsDir();

  copyServerPayload(pluginDest);
  installRuntimeDeps(pluginDest);
  if (ensureOfficeaceMcpInSqlite() === 'owner-missing') {
    console.log(
      `  ${paintOut('31', `[WARN]`)} OfficeAce MCP connector registration failed (owner_user_id unavailable). ` +
        `The connector may stay disconnected until you add/enable any connector once in OfficeAce and re-run update.`,
    );
  }
  removeOfficeaceSkillCapabilities();
  const resolvedRoot = officeaceCapabilitiesDir();
  if (resolvedRoot) writeOfficeaceRootMarker(resolvedRoot);
}

export function uninstallOfficeAce(removeOwnedSkills: (dir: string) => number): void {
  const skillsDir = officeaceSkillsDir();
  const removed = removeOwnedSkills(skillsDir);
  if (removed > 0) console.log(`  Removed ${removed} skills`);
  removeSkillsDirIfEmpty(skillsDir, removed);

  if (removeIfExists(officeacePluginsDir())) {
    console.log('  Removed MCP server and safety policy');
  }
  removeOfficeaceSkillCapabilities();
  removeOfficeaceMcpFromSqlite();
}

export function officeaceStatus(): void {
  payloadStatusLines(officeacePluginsDir());
  const dbPath = officeaceSqlitePath();
  if (existsSync(dbPath)) {
    try {
      const db = openOfficeaceDb();
      const row: unknown = db
        .prepare("SELECT enabled, status FROM mcp_connectors WHERE name = 'huaweicloud-devkit'")
        .get();
      db.close();
      if (row) {
        const record = asRecord(row);
        const status: unknown = record.status;
        const statusCode = status === 'connected' ? '32' : '33';
        console.log(
          `  MCP config: ${paintOut(statusCode, String(status))} (enabled: ${record.enabled ? 'yes' : 'no'})`,
        );
      } else {
        console.log(`  MCP config: ${paintOut('31', `Not configured`)}`);
      }
    } catch {
      console.log(`  MCP config: ${paintOut('31', `Invalid`)}`);
    }
  } else {
    console.log(`  MCP config: ${paintOut('31', `Database not found`)}`);
  }
}
