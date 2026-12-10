/**
 * Structured install-status model (issue #1243).
 *
 * `status` used to re-read the text each agent status function printed and
 * infer the install state with two regexes — `/Installed/` against
 * `/Not installed|not found/i` — so a single "Not installed" line collapsed the
 * whole agent into 「部分安装」. That blurred two very different facts:
 *
 *   - a core artifact is genuinely missing            -> partial / not installed
 *   - an optional capability was deliberately skipped
 *     because the host agent is below its version floor -> still installed
 *
 * Every status line is now an entry carrying its own state, and classification
 * reads those entries instead of the rendered prose. Rendering keeps the exact
 * indentation, colours and wording of the previous text lines.
 *
 * Pure module: no fs, no process, no side effects — `setup-cli.mjs` owns the
 * environment probing and just hands over entries.
 */

export const ENTRY_STATE = Object.freeze({
  INSTALLED: 'installed',
  MISSING: 'missing',
  SKIPPED: 'skipped',
  INFO: 'info',
});

export const AGENT_STATE = Object.freeze({
  INSTALLED: 'installed',
  INSTALLED_OPTIONAL: 'installed-optional',
  PARTIAL: 'partial',
  NOT: 'not',
  UNKNOWN: 'unknown',
});

// Grouping order for the status listing: healthy first, absent last.
export const AGENT_STATE_ORDER = Object.freeze({
  installed: 0,
  'installed-optional': 1,
  partial: 2,
  unknown: 3,
  not: 4,
});

const green = (text) => `\x1b[32m${text}\x1b[0m`;
const red = (text) => `\x1b[31m${text}\x1b[0m`;
const yellow = (text) => `\x1b[33m${text}\x1b[0m`;

export const color = Object.freeze({ green, red, yellow });

/**
 * A required install artifact: `Installed`, or a genuine gap when absent.
 * `required: true` means the artifact is part of the core install contract, so
 * its absence is a real "partial install".
 */
export function artifact(label, ok, { installedText = 'Installed', missingText = 'Not installed' } = {}) {
  return {
    label,
    required: true,
    state: ok ? ENTRY_STATE.INSTALLED : ENTRY_STATE.MISSING,
    installedText,
    missingText,
  };
}

/**
 * A reported line that carries no install verdict (config presence, paths,
 * capability probes, ...). Rendered verbatim, never classified — matching the
 * old behaviour, where e.g. `MCP config: Not configured` was never counted as
 * a missing artifact.
 */
export function info(label, text) {
  return { label: label ?? null, required: false, state: ENTRY_STATE.INFO, text: String(text ?? '') };
}

/**
 * A whole-line note with no `label: value` shape (e.g. `Codex CLI not found.`).
 * `state` still takes part in classification: the old regexes counted
 * "not found" as a gap, and that verdict must not change.
 */
export function note(text, { state = ENTRY_STATE.MISSING } = {}) {
  return { label: null, required: state !== ENTRY_STATE.INFO, state, text: String(text ?? '') };
}

/**
 * An optional capability the installer deliberately skipped because the host
 * agent sits below the capability's version floor. This is not a gap: `status`
 * reports 「已安装（可选能力未启用）」instead of 「部分安装」, and `doctor`
 * reports SKIP with the reason and the upgrade path.
 */
export function skippedCapability({ label, agentLabel, minVersion, currentVersion = null, enableHint }) {
  return {
    label,
    required: false,
    state: ENTRY_STATE.SKIPPED,
    agentLabel,
    minVersion,
    currentVersion: currentVersion ?? null,
    enableHint,
  };
}

/** Why the capability was skipped — version floor wording, Chinese detail line. */
export function skipReason(entry) {
  const floor = `${entry.agentLabel} >= ${entry.minVersion}`;
  if (entry.currentVersion) {
    return `${entry.agentLabel} ${entry.currentVersion} 低于最低版本 ${entry.minVersion}，安装器已主动跳过，核心安装未受影响`;
  }
  return `无法确认 ${entry.agentLabel} 版本（最低要求 ${floor}），安装器已主动跳过，核心安装未受影响`;
}

/** The parenthesised tail appended to a skipped capability's `Not installed`. */
export function skipDetailSuffix(entry) {
  return `（可选能力未启用；原因：${skipReason(entry)}；建议：${entry.enableHint}）`;
}

/** Render one entry as the exact line `status` prints (two-space indent). */
export function renderEntry(entry) {
  if (entry.label === null || entry.label === undefined) return `  ${entry.text ?? ''}`;
  const head = `  ${entry.label}: `;
  switch (entry.state) {
    case ENTRY_STATE.INSTALLED:
      return `${head}${green(entry.installedText ?? 'Installed')}`;
    case ENTRY_STATE.MISSING:
      return `${head}${red(entry.missingText ?? 'Not installed')}`;
    case ENTRY_STATE.SKIPPED:
      return `${head}${red(entry.missingText ?? 'Not installed')}${yellow(skipDetailSuffix(entry))}`;
    default:
      return `${head}${entry.text ?? ''}`;
  }
}

/** Render every entry of one agent section. */
export function renderEntries(entries) {
  return entries.map((entry) => renderEntry(entry));
}

/**
 * Classify one agent from its entries.
 *
 * Required entries decide installed / partial / not. Only once the core is
 * complete do optional capabilities refine the verdict: an optional capability
 * that is declared but missing is still a real gap (`partial`), while one the
 * installer deliberately skipped for version reasons is `installed-optional`.
 */
export function agentState(entries) {
  const required = entries.filter((entry) => entry.required);
  if (required.length === 0) return AGENT_STATE.UNKNOWN;

  const installed = required.filter((entry) => entry.state === ENTRY_STATE.INSTALLED).length;
  if (installed === 0) return AGENT_STATE.NOT;
  if (installed < required.length) return AGENT_STATE.PARTIAL;

  const optional = entries.filter((entry) => !entry.required && entry.state !== ENTRY_STATE.INFO);
  if (optional.some((entry) => entry.state === ENTRY_STATE.MISSING)) return AGENT_STATE.PARTIAL;
  if (optional.some((entry) => entry.state === ENTRY_STATE.SKIPPED)) return AGENT_STATE.INSTALLED_OPTIONAL;
  return AGENT_STATE.INSTALLED;
}

/** Stable grouping: healthy agents first, absent agents last. */
export function sortByAgentState(results) {
  const rank = (state) => (Object.hasOwn(AGENT_STATE_ORDER, state) ? AGENT_STATE_ORDER[state] : 99);
  return results
    .map((result, index) => ({ result, index }))
    .sort((a, b) => rank(a.result.state) - rank(b.result.state) || a.index - b.index)
    .map(({ result }) => result);
}

/** The one-line summary above the per-agent sections. */
export function summarizeAgents(results) {
  const namesIn = (state) => results.filter((result) => result.state === state).map((result) => result.name);
  const parts = [];
  const push = (state, label) => {
    const names = namesIn(state);
    if (names.length) parts.push(`${label}: ${names.join(', ')}`);
  };
  push(AGENT_STATE.INSTALLED, '已安装');
  push(AGENT_STATE.INSTALLED_OPTIONAL, '已安装（可选能力未启用）');
  push(AGENT_STATE.PARTIAL, '部分安装');
  push(AGENT_STATE.NOT, '未安装');
  return parts;
}

/** The `doctor` SKIP line body for a skipped optional capability. */
export function doctorSkipText(entry) {
  const current = entry.currentVersion ? `current ${entry.currentVersion}` : 'current version unknown';
  return `${entry.label} (requires ${entry.agentLabel} >= ${entry.minVersion}, ${current}) — ${entry.enableHint}`;
}
