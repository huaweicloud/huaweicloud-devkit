// The `packs` set-math write modes (enable/disable/all), extracted from
// setup-cli.ts. The status face and target selection live in
// packs-cli/commands.ts; the slot table in packs-cli/slots.ts.

import { closePackEnablement, parseDevkitPacks } from '../lib/dependency-model.ts';
import { PACK_IDS, type PackId } from '../lib/pack-types.ts';
import { parsePackIdList } from '../packs-policy.ts';
import { codexPluginProbe } from '../codex-probe.ts';
import {
  resolvePacksCommandTarget,
  warnPacksUnknownIds,
  printPacksUsage,
  renderCodexPacksWriteNote,
} from './commands.ts';
import { paintOut } from '../lib/color.ts';

export function joinPackIds(ids: Iterable<PackId>): string {
  const set = new Set(ids);
  return PACK_IDS.filter((id) => set.has(id)).join(',');
}

// The set-math branches below never collapse a seed back to unset: unset
// now resolves to the default surface (every pack minus DEFAULT_OFF_PACKS),
// so removing the key would silently flip a default-off pack's explicit
// opt-in back off. An explicit posture is always stored as an explicit list.
export function cmdPacksWrite(mode: 'enable' | 'disable' | 'all'): void {
  let ids: string[] = [];
  if (mode !== 'all') {
    const raw = process.argv[4];
    if (raw === undefined || raw === '' || raw.startsWith('--')) {
      printPacksUsage();
      process.exitCode = 1;
      return;
    }
    const parsed = parsePackIdList(raw);
    ids = parsed.ids;
    if (parsed.bogus.length > 0) {
      console.error(`Unknown pack id(s): ${parsed.bogus.join(', ')}`);
      console.error(`Valid pack ids: ${PACK_IDS.join(', ')}`);
      process.exitCode = 1;
      return;
    }
    if (mode === 'disable' && ids.includes('core')) {
      console.error(
        'core is always enabled (the pack meta, safety, and discovery surface is force-included) and cannot be disabled',
      );
      process.exitCode = 1;
      return;
    }
  }
  const slots = resolvePacksCommandTarget();
  if (!slots) return;
  let written = 0;
  let refusals = 0;
  for (const slot of slots) {
    const raw = slot.read() ?? '';
    const unset = raw.trim() === '';
    const parsed = parseDevkitPacks(raw);
    // `all` still clears a value this command cannot interpret, but it now
    // clears it INTO the explicit full list — removing the key would mean
    // the default surface (with the default-off packs), not all-on. Enable
    // and disable refuse on unknown ids, so operator-typed information is
    // never destroyed by set math the ids do not support.
    if (mode !== 'all' && parsed.unknown.length > 0) {
      warnPacksUnknownIds(slot, raw, parsed.unknown);
      refusals++;
      continue;
    }
    let next: string | null;
    if (mode === 'all') {
      next = PACK_IDS.join(',');
    } else if (mode === 'enable') {
      // Unset: the base is the default surface (every pack minus
      // DEFAULT_OFF_PACKS), so a default-off pack in `ids` opts in and
      // every default-on pack keeps its state. Set: the base is the stored
      // seed verbatim (core stays implicit — the floor always re-includes
      // it), so an operator's minimal seed does not grow a `core,` prefix.
      const base = unset ? parsed.enabled : new Set<PackId>(parsed.requested);
      const nextSet = new Set<PackId>(base);
      for (const id of ids) nextSet.add(id as PackId);
      const closed = closePackEnablement(nextSet);
      if (closed.enabled.size === base.size && base.size > 0 && [...base].every((id) => closed.enabled.has(id))) {
        console.log(`Packs (${slot.label}): ${ids.join(', ')} ${ids.length === 1 ? 'is' : 'are'} already enabled`);
        continue;
      }
      next = joinPackIds(nextSet);
    } else {
      const base = unset ? parsed.enabled : new Set<PackId>(parsed.requested);
      const nextSet = new Set<PackId>(base);
      for (const id of ids) nextSet.delete(id as PackId);
      if (nextSet.size === base.size) {
        console.log(`Packs (${slot.label}): ${ids.join(', ')} ${ids.length === 1 ? 'was' : 'were'} not enabled`);
        continue;
      }
      next = nextSet.size === 0 || (nextSet.size === 1 && nextSet.has('core')) ? 'core' : joinPackIds(nextSet);
    }
    const result = slot.write(next);
    if (result.ok) {
      if (result.changed) {
        written++;
        const from = unset ? 'not set' : `"${raw}"`;
        console.log(
          next === null
            ? `Packs (${slot.label}): DEVKIT_PACKS ${from} → all (key removed)`
            : `Packs (${slot.label}): DEVKIT_PACKS ${from} → "${next}"`,
        );
      } else {
        console.log(`Packs (${slot.label}): unchanged`);
      }
      continue;
    }
    refusals++;
    const detail = result.reason === 'parse-failed' ? `could not write DEVKIT_PACKS (${result.detail})` : result.detail;
    console.log(`  ${paintOut('33', `[WARN]`)} Packs (${slot.label}): ${detail}`);
  }
  renderCodexPacksWriteNote(codexPluginProbe());
  if (refusals > 0) process.exitCode = 1;
}
