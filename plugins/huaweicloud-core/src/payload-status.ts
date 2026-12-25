import { existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { listSkillDirs } from './lib/skill-tree.ts';
import { mcpServerInstalled } from './payload-files.ts';
import { paintOut } from './lib/color.ts';

// The status + residue family (the install-payload.ts internals split): the
// server-data skill listing the status sections report, the payload-triple
// lines, and the empty-skills-dir residue removal the uninstalls finish
// with.

// Skills status reads the server-data tree inside the plugin dir, mirroring
// where copyServerPayload places it. The listing is the shared SKILL.md-
// aware one (src/lib/skill-tree.ts) — the same membership the boot guard
// uses, so a hollow claimed dir (name present, SKILL.md missing) counts as
// missing here exactly as it does at boot.
export function serverSkillDirNames(pluginDir: string): string[] {
  return listSkillDirs(join(pluginDir, 'skills'));
}

export function serverSkillCount(pluginDir: string): number {
  return serverSkillDirNames(pluginDir).length;
}

// The payload triple every directory-based status section reports: server
// bundle, safety policy, skills tree. dshStatus and hermesStatus keep
// inline variants because their hook lines interleave with the triple.
export function statusLine(
  label: string,
  ok: boolean,
  okText: string,
  failText: string,
  failCode: '31' | '33' = '31',
): string {
  return `  ${label}: ${paintOut(ok ? '32' : failCode, ok ? okText : failText)}`;
}

export function skillsStatusLine(skillCount: number): string {
  return statusLine('Skills', skillCount > 0, `${skillCount} installed`, 'Not installed');
}

export function payloadBaseStatusLines(pluginDir: string): void {
  console.log(statusLine('MCP Server', mcpServerInstalled(pluginDir), 'Installed', 'Not installed'));
  console.log(
    statusLine('Safety Policy', existsSync(join(pluginDir, 'safety', 'policy.json')), 'Installed', 'Not installed'),
  );
}

export function payloadStatusLines(pluginDir: string): void {
  payloadBaseStatusLines(pluginDir);
  console.log(skillsStatusLine(serverSkillCount(pluginDir)));
}

// Remove the skills dir itself when the owned-skill removal emptied it (the
// dsh/officeace/hermes uninstalls) — an empty leftover dir is residue.
export function removeSkillsDirIfEmpty(skillsDir: string, removed: number): void {
  if (removed === 0) return;
  try {
    if (existsSync(skillsDir) && readdirSync(skillsDir).length === 0) {
      rmSync(skillsDir, { recursive: true, force: true });
      console.log(`  Removed empty skills directory: ${skillsDir}`);
    }
  } catch {
    // best-effort cleanup: an empty skills dir left behind is harmless
  }
}
